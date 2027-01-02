import { generateKeyPairSync, sign } from "node:crypto";
import { projectedSpanAvailability, resolveProjectedSpan, type ProjectionSource } from "../src/watch/traceProjection.js";
import { initLegalHoldRegistry, issueScopedLegalHold, releaseScopedLegalHold } from "../src/residency/legalHoldRegistry.js";
import { registerTenant } from "../src/compliance/dataResidency.js";
import { runRetentionAsync } from "../src/ops/retention/retentionEngine.js";
import { listRetentionSegments } from "../src/ops/retention/retentionArchive.js";
import { initOpsPolicy } from "../src/ops/policy.js";
import { registerRemoteCaseEndpoint, previewRemoteCase, remoteCaseStatus, runRemoteCase } from "../src/eval/remoteReviewedCase.js";
import { reserveRemoteCase } from "../src/eval/remoteCaseAdmission.js";
import { signedControlCheckpointPath, signedControlPendingPath } from "../src/lifecycle/signedControlJournalRecords.js";
import { changeProjectTraceGrant } from "../src/watch/projectTraceGrants.js";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { cleanupGovernanceFixtures, governanceFixture, loginAs } from "./governor/governanceFixture.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";
import { FixedCredentials, LOOP_MODEL, LOOP_PROVIDER, silentTransport, textStep } from "./helpers/agentLoopHarness.js";
import { ensureLeaseRevocationStore } from "../src/leases/leaseCli.js";
import { handleOtlpHttp } from "../src/watch/otlpReceiver.js";
import { runFirstTraceProbe } from "../src/watch/otlpSetup.js";
import { changeTraceCase, createTraceCase, publishTraceCase } from "../src/casebooks/traceCaseReview.js";
import { freezeReviewedDataset } from "../src/casebooks/reviewedDatasetCasebook.js";
import { initCasebookAsync, verifyCasebook } from "../src/casebooks/casebookStore.js";
import { runCasebook } from "../src/casebooks/casebookRunner.js";
import { editDataset } from "../src/eval/datasetRevisions.js";
import { sha256Hex } from "../src/utils/hash.js";
import { getPrivateKeyPem, getSigningPublicKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { canonicalize } from "../src/utils/json.js";
import { prepareTrainingSelection, previewTrainingSelection } from "../src/eval/trainingSelection.js";
import { createDecisionPacket, verifyDecisionPacket } from "../src/experiments/decisionPacket.js";
import { createExperiment, setExperimentBaseline, setExperimentCandidate } from "../src/experiments/experimentRunner.js";
import { runExecutedExperimentAsync } from "../src/experiments/executedExperiment.js";
import { nativeTrialRunner } from "../src/experiments/nativeTrialRunner.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { ANTHROPIC_CAPABILITIES } from "../src/llm/adapter/providerCapabilities.js";

afterEach(cleanupGovernanceFixtures);
test("a signed local review freezes, survives a dataset edit and judges only the held-out native answer", async () => {
  const { workspace, ledger } = governanceFixture();
  pinWorkspaceMonitor(workspace);
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  const agent = "default", project = "support", name = "support";
  const sources: ProjectionSource[] = [];
  const author = loginAs(workspace, "curator", ["OPERATOR"]);
  const scopeOwner = loginAs(workspace, "trace-scope-owner", ["OWNER"]);
  await changeProjectTraceGrant(workspace, {action:"issue", projectId:project, agentId:agent, subjectUserId:author.userId,
    expiresMs: Date.now()+300000}, () => scopeOwner.userId);
  const left = loginAs(workspace, "annotator-a", ["APPROVER"]);
  const right = loginAs(workspace, "annotator-b", ["APPROVER"]);
  let revision = editDataset(workspace, name, "new", "create", () => {}).revision;
  const reference = "precisely fourteen days";
  ensureLeaseRevocationStore(workspace);
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    void handleOtlpHttp({ workspace, req, res, url, pathname: url.pathname });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    vi.stubEnv("AMC_STUDIO_PORT", String((server.address() as { port: number }).port));
    for (let i = 0; i < 6; i++) {
      const probe = await runFirstTraceProbe({ workspace, project, agent }, {});
      sources.push({ projectId: project, agentId: agent, eventId: probe.receipt.receiptId, leaseId: probe.receipt.leaseId });
      const { id, rubricSha256 } = await createTraceCase(workspace, author.tokenFile, { dataset: name, expectedHead: revision,
        prompt: "What is the policy window for service " + i + "?", reviewers: [left.userId, right.userId],
        source: sources[i]! });
      for (const [n, human] of [left, right].entries()) {
        await changeTraceCase(workspace, human.tokenFile, id, n, rubricSha256, { action: "label", label: { kind: "reference", value: reference } });
      }
      revision = (await publishTraceCase(workspace, author.tokenFile, id)).revision;
    }
  } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  const args = { workspace, name, agent, revision, sessionTokenFile: author.tokenFile };
  const frozen = await freezeReviewedDataset(args);
  expect(frozen.cases).toBe(6);
  expect((await freezeReviewedDataset(args)).status).toBe("already-frozen");
  await expect(initCasebookAsync(workspace, agent, frozen.casebookId)).rejects.toThrow(/immutable/);
  const changed = editDataset(workspace, name, "existing", "replace", ds => { ds.cases[0]!.expected = "unreviewed edit"; });
  await expect(freezeReviewedDataset({ ...args, revision: changed.revision })).rejects.toThrow(/differs from its signed review/);
  expect(verifyCasebook(workspace, frozen.casebookId, agent).valid).toBe(true);
  const observations = runCasebook({ workspace, agentId: agent, casebookId: frozen.casebookId, mode: "supervise" });
  expect(observations.results.every(row => row.status === "unavailable")).toBe(true);

  const { experimentId } = createExperiment({ workspace, agentId: agent, name: "reviewed", casebookId: frozen.casebookId });
  const baseline = join(workspace, "baseline.txt"), candidate = join(workspace, "candidate.txt");
  writeFileSync(baseline, "Short answer."); writeFileSync(candidate, "Give the corrected policy window.");
  setExperimentBaseline({ workspace, agentId: agent, experimentId, config: { path: baseline } });
  const digest = sha256Hex(readFileSync(candidate));
  writeFileSync(candidate + ".sig", JSON.stringify({ digestSha256: digest, signature: signHexDigest(digest, getPrivateKeyPem(workspace, "auditor")), signedTs: Date.now(), signer: "auditor" }));
  setExperimentCandidate({ workspace, agentId: agent, experimentId, candidateFile: candidate });
  const registry = new AdapterRegistry();
  const requests: string[] = [];
  let answer = "";
  registry.register({ providerId: LOOP_PROVIDER, baseUrl: "https://fixture.invalid", credentialRef: null, models: [LOOP_MODEL],
    adapter: { id: "reviewed-fixture", version: 1, encoderId: "anthropic-messages", encoderVersion: 1, capabilities: ANTHROPIC_CAPABILITIES,
      envelope(input) {
        const body = typeof input.body === "string" ? input.body : Buffer.from(input.body).toString("utf8");
        requests.push(body); answer = body.includes("corrected policy") ? reference : "thirty days";
        return { url: input.baseUrl + "/v1/messages", method: "POST", headers: { ...input.extraHeaders }, body: input.body };
      }, async *decode() { yield* textStep(answer); } } });
  const runTrial = nativeTrialRunner({ workspace, agentId: agent, harnessVersion: "fixture", maxSteps: 2,
    route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 256 } },
    makeLlm: session => new LlmRuntime({ session, registry, credentials: new FixedCredentials(), transport: silentTransport }) });
  const { report } = await runExecutedExperimentAsync({ workspace, agentId: agent, experimentId, mode: "supervise",
    trials: { runTrial, executorIdentity: "native:test-adapter" } });
  expect(requests).toHaveLength(6);
  for (const body of requests) {
    expect(body).not.toContain(reference);
    expect(body).not.toContain(sha256Hex(reference));
    expect(body).not.toContain("fs.read");
  }
  expect(report.counts?.pairedCases).toBe(3);
  expect(report.cases.filter(row => row.paired)).toHaveLength(3);
  for (const row of report.cases.filter(r => r.paired)) expect(row).toMatchObject({baselineStatus: "failed", candidateStatus: "passed"});
  const trustedKey = getSigningPublicKeyPem(workspace, "artifact-seal");
  const policyPath = join(workspace, "reviewed-gate.json"), packetInput = {workspace, agentId: agent, experimentId, policyPath};
  const policy = { minUpliftSuccessRate: 0.5, minUpliftValuePoints: 50, valueUnit: "points", denyIfRegression: true, minPairedCases: 3 };
  writeFileSync(policyPath, JSON.stringify(policy));
  const passed = await createDecisionPacket(packetInput);
  const rightsFile = join(workspace, "training-rights.json"), owner = loginAs(workspace, "dataset-use-owner", ["OWNER"]);
  const held = new Set(report.execution!.caseIds), denied = report.cases.find(row => !held.has(row.caseId))!.caseId;
  writeFileSync(rightsFile, JSON.stringify({purpose:"local-training-preparation",project,rows:report.cases.map(row =>
    ({id:row.caseId,allowed:row.caseId !== denied,basis:"Synthetic fixture reuse",expiresMs:Date.now()+86400000}))}));
  const training = {workspace, token:owner.tokenFile, project, agent, experiment:experimentId, policy:policyPath, rightsFile};
  const preview = previewTrainingSelection(training);
  expect(preview.manifest.excluded).toMatchObject({holdout:3,ineligible:1});
  expect(preview.manifest.examples).toHaveLength(2);
  expect(JSON.stringify(preview)).not.toContain(reference);
  await expect(prepareTrainingSelection(training,"0".repeat(64))).rejects.toThrow(/preview/);
  const prepared = await prepareTrainingSelection(training,preview.digest);
  expect(prepared.payload.examples.every(e => !held.has(e.id) && e.id !== denied && e.expected === reference)).toBe(true);

  const outbound: string[] = [];
  const issuer = generateKeyPairSync("ed25519");
  const attest = (value: unknown) => sign(null, Buffer.from(canonicalize(value)), issuer.privateKey).toString("base64");
  const remote = createServer(async (req,res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    outbound.push(body);
    if (req.url?.startsWith("/paid")) {
      const cap = JSON.parse(body).amcSpend;
      if (cap?.schema !== "amc.remote-spend-request/v1" || cap.currency !== "USD" ||
          cap.requestId !== req.headers["idempotency-key"] || cap.maxChargeUsdMicros !== 5) {
        res.writeHead(422); res.end(); return;
      }
      const receipt = { schema: "amc.remote-spend-receipt/v1", currency: "USD", requestId: cap.requestId,
        contractSha256: cap.contractSha256, maxChargeUsdMicros: cap.maxChargeUsdMicros,
        chargedUsdMicros: req.url === "/paid-over" ? 6 : 2, providerRunSha256: sha256Hex("paid-run"),
        outputSha256: sha256Hex(reference) };
      res.end(JSON.stringify({ answer: reference, runId: "paid-run", amcSpendReceipt: {
        ...receipt, signature: req.url === "/paid-invalid" ? attest({}) : attest(receipt) } }));
      return;
    }
    if (req.url === "/late") await new Promise(resolve => setTimeout(resolve, 180));
    if (req.url === "/denied") { res.writeHead(403); res.end(); return; }
    res.end(req.url === "/malformed" ? "{" : JSON.stringify({answer: reference, runId: "local-run"}));
  });
  await new Promise<void>(done => remote.listen(0,"127.0.0.1",done));
  try {
    vi.stubEnv("AMC_REMOTE_RUN_FIXTURE","local-only");
    for (const [path, expected] of [["interrupted","unresolved"],["ok","completed"],["denied","provider-refused"],["malformed","unresolved"],["late","unresolved"]] as const) {
      const {revision:profile} = await registerRemoteCaseEndpoint(workspace,owner.tokenFile,{
        schema:"amc.remote-case-endpoint/v1", project, agent,
        endpoint:"http://127.0.0.1:"+(remote.address() as {port:number}).port+"/"+path,
        inputField:"question", outputField:"answer",runIdField:"runId", timeoutMs:path === "late" ? 50 : 5000,
        dataUseBasis:"Approved synthetic test case",credentialEnv:"AMC_REMOTE_RUN_FIXTURE"
      });
      const selection = {profile,dataset:name,revision,exampleId:report.cases[0]!.caseId,runKey:"test"};
      const {digest:confirm} = previewRemoteCase(workspace,owner.tokenFile,selection);
      await expect(runRemoteCase(workspace,owner.tokenFile,selection,"0".repeat(64))).rejects.toThrow(/preview/);
      const count = outbound.length;
      if (path === "interrupted") {
        const requestId = sha256Hex(canonicalize(selection));
        expect(await reserveRemoteCase(workspace, profile, requestId, 1, () => {})).toBe(true);
        const kind = "remote-case-admissions";
        const checkpoint = signedControlCheckpointPath(workspace, kind, 1);
        const pending = signedControlPendingPath(workspace, kind);
        // Both restart entry points must recover a signed entry left just before its final checkpoint.
        renameSync(checkpoint, pending);
        expect(remoteCaseStatus(workspace, owner.tokenFile, selection)).toMatchObject({state: "unresolved", requestId});
        renameSync(checkpoint, pending);
        expect(await runRemoteCase(workspace, owner.tokenFile, selection, confirm)).toMatchObject({state: "unresolved", requestId});
        const second = {...selection, runKey: "another"};
        await expect(runRemoteCase(workspace, owner.tokenFile, second, previewRemoteCase(workspace, owner.tokenFile, second).digest))
          .rejects.toThrow(/budget is exhausted/);
        expect(outbound).toHaveLength(count);
        continue;
      }
      const [first,duplicate] = await Promise.all([1,2].map(() => runRemoteCase(workspace,owner.tokenFile,selection,confirm)));
      expect(first).toMatchObject({state:expected});
      if (path === "ok") expect(first).toMatchObject({exactReferenceMatch:true,providerRunDigest:sha256Hex("local-run")});
      expect(duplicate).toEqual(first);
      expect(remoteCaseStatus(workspace,owner.tokenFile,selection)).not.toHaveProperty("providerRunId");
      if(path==="ok") expect(remoteCaseStatus(workspace,owner.tokenFile,selection,true)).toMatchObject({providerRunId:"local-run",state:"completed"});
      expect(outbound.slice(count)).toHaveLength(1);
      expect(Object.keys(JSON.parse(outbound[count]!))).toEqual(["question"]);
      expect(outbound[count]).not.toContain(reference);
      vi.stubEnv("AMC_REMOTE_RUN_FIXTURE","");
      expect(await runRemoteCase(workspace,owner.tokenFile,selection,confirm)).toEqual(first);
      vi.stubEnv("AMC_REMOTE_RUN_FIXTURE","local-only");
      const separate = {...selection,runKey:"second"};
      const budgetPreview = previewRemoteCase(workspace,owner.tokenFile,separate);
      await expect(runRemoteCase(workspace,owner.tokenFile,separate,budgetPreview.digest)).rejects.toThrow(/budget is exhausted/);
      expect(outbound).toHaveLength(count+1);
    }
    for (const path of ["paid", "paid-over", "paid-invalid"]) {
      const endpoint = "http://127.0.0.1:" + (remote.address() as {port: number}).port + "/" + path;
      const contract = { schema: "amc.remote-spend-contract/v1", endpoint, account: "loopback-account",
        enforcement: "reject-before-charge-above-cap", currency: "USD", maxPerRequestUsdMicros: 10,
        validFromMs: Date.now() - 10000, expiresMs: Date.now() + 180000 };
      const spend = { contract, signature: attest(contract), perRequestUsdMicros: 5, totalUsdMicros: 9,
        providerPublicKeySpkiBase64: issuer.publicKey.export({type:"spki", format:"der"}).toString("base64") };
      const raw = { schema: "amc.remote-case-endpoint/v1", project, agent, endpoint, inputField: "question",
        outputField: "answer", runIdField: "runId", timeoutMs: 5000, requestBudget: 4,
        dataUseBasis: "Approved synthetic capped case", spend };
      await expect(registerRemoteCaseEndpoint(workspace,owner.tokenFile,{...raw,endpoint:endpoint + "/mismatch"})).rejects.toThrow(/contract/);
      await expect(registerRemoteCaseEndpoint(workspace,owner.tokenFile,{...raw,spend:{...spend,signature:attest({})}})).rejects.toThrow(/contract/);
      await expect(registerRemoteCaseEndpoint(workspace,owner.tokenFile,{...raw,inputField:"amcSpend"})).rejects.toThrow(/reserved/);
      const {revision:profile} = await registerRemoteCaseEndpoint(workspace,owner.tokenFile,raw);
      const selection = {profile, dataset:name, revision, exampleId: report.cases[0]!.caseId, runKey:"paid"};
      const estimate = previewRemoteCase(workspace,owner.tokenFile,selection);
      expect(estimate.summary.spend).toMatchObject({perRequestUsdMicros:5,totalUsdMicros:9,maxReservedRequests:1});
      const count = outbound.length;
      const receipt = await runRemoteCase(workspace,owner.tokenFile,selection,estimate.digest);
      if (path === "paid") {
        expect(receipt).toMatchObject({ state:"completed", spendReceipt:{chargedUsdMicros:2,maxChargeUsdMicros:5} });
        expect(remoteCaseStatus(workspace,owner.tokenFile,selection)).toMatchObject({spendReceipt:{chargedUsdMicros:2}});
      } else {
        expect(receipt).toMatchObject({state:"unresolved"});
        expect(remoteCaseStatus(workspace,owner.tokenFile,selection,true)).not.toHaveProperty("providerRunId");
      }
      expect(await runRemoteCase(workspace,owner.tokenFile,selection,estimate.digest)).toEqual(receipt);
      const next = {...selection,runKey:"second-paid"};
      await expect(runRemoteCase(workspace,owner.tokenFile,next,previewRemoteCase(workspace,owner.tokenFile,next).digest)).rejects.toThrow(/budget is exhausted/);
      expect(outbound).toHaveLength(count + 1);
      expect(outbound[count]).not.toContain(reference);
      const expired = {...selection,runKey:"expired"};
      const clock = vi.spyOn(Date,"now").mockReturnValue(contract.expiresMs);
      try {
        await expect(runRemoteCase(workspace,owner.tokenFile,expired,previewRemoteCase(workspace,owner.tokenFile,expired).digest)).rejects.toThrow(/expired/);
      } finally { clock.mockRestore(); }
    }
  } finally { remote.closeAllConnections(); await new Promise<void>(done => remote.close(() => done())); }
  writeFileSync(policyPath, JSON.stringify({...policy, minUpliftValuePoints: 101}));
  const refused = await createDecisionPacket(packetInput);
  writeFileSync(policyPath, JSON.stringify({...policy, minPairedCases: 4}));
  const inconclusive = await createDecisionPacket(packetInput);
  expect(verifyDecisionPacket(passed, trustedKey).decision).toBe("promote-candidate");
  expect(verifyDecisionPacket(refused, trustedKey).decision).toBe("keep-baseline");
  editDataset(workspace, name, "existing", "remove", ds => { ds.cases = []; });
  writeFileSync(candidate, "A changed live configuration."); writeFileSync(policyPath, "{}");
  // The decision above came from these six signed sources; age the same workspace through real retention.
  const heldSource = sources[0]!, released = sources[1]!;
  const original = resolveProjectedSpan(workspace, heldSource)!;
  expect(projectedSpanAvailability(workspace, heldSource)).toMatchObject({ state: "available", eventHash: original.eventHash });
  registerTenant({ tenantId: "retention-tenant", workspaceId: "review-fixture", region: "eu-west-1" }, workspace);
  initLegalHoldRegistry(workspace);
  const hold = issueScopedLegalHold({ workspace, scope: { tenantId: "retention-tenant", workspaceIds: ["review-fixture"],
    sessionIds: [original.sessionId], dataKinds: ["evidence-payloads"] }, issuedBy: "fixture-owner", reason: "Preserve one reviewed observation" });
  initOpsPolicy(workspace);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 21 * 86400000);
  try {
    const archived = await runRetentionAsync({ workspace, dryRun: false });
    expect(archived.prunedEventCount).toBeGreaterThan(0);
    const archiveRecord = projectedSpanAvailability(workspace, heldSource);
    expect(archiveRecord).toMatchObject({ state: "archived", eventHash: original.eventHash, payloadSha256: original.payloadSha256,
      archiveManifestSha256: archived.manifestSha256 });
    expect(resolveProjectedSpan(workspace, heldSource)).toEqual(original); // the hold kept its content
    expect(resolveProjectedSpan(workspace, released)).toBeNull();
    expect(projectedSpanAvailability(workspace, released)).toMatchObject({ state: "live-payload-pruned" });
    for (const wrong of [{ ...heldSource, projectId: "other" }, { ...heldSource, leaseId: released.leaseId }]) {
      expect(projectedSpanAvailability(workspace, wrong)).toBeNull();
    }
    expect(releaseScopedLegalHold(workspace, hold.holdId)).toBe(true);
    await runRetentionAsync({ workspace, dryRun: false });
    expect(projectedSpanAvailability(workspace, heldSource)).toEqual({ ...archiveRecord, state: "live-payload-pruned" });
    expect(verifyDecisionPacket(passed, trustedKey).decision).toBe("promote-candidate");
    expect(verifyDecisionPacket(refused, trustedKey).decision).toBe("keep-baseline");
    const cliAvailability = spawnSync(process.execPath, ["--import", createRequire(import.meta.url).resolve("tsx/esm"),
      fileURLToPath(new URL("../src/amc.ts", import.meta.url)), "trace", "span", "--availability", "--agent", agent,
      "--project", project, "--lease", heldSource.leaseId, "--event", heldSource.eventId],
    { cwd: workspace, encoding: "utf8", timeout: 30000 });
    expect(cliAvailability.status, cliAvailability.stderr).toBe(0);
    expect(JSON.parse(cliAvailability.stdout)).toEqual({ ...archiveRecord, state: "live-payload-pruned" });
    const sig = listRetentionSegments(workspace).find(item => item.manifest?.segmentId === archived.segmentId)!.sigPath;
    const signature = readFileSync(sig);
    try {
      writeFileSync(sig, "{}");
      expect(projectedSpanAvailability(workspace, heldSource)).toBeNull();
    } finally { writeFileSync(sig, signature); }
    // Model a damaged restore with an invalid later chain row in the disposable fixture.
    const last = ledger.db.prepare("SELECT * FROM evidence_events ORDER BY rowid DESC LIMIT 1").get() as Record<string, unknown>;
    const columns = Object.keys(last);
    ledger.db.prepare(`INSERT INTO evidence_events (${columns.join(",")}) VALUES (${columns.map(k => "@" + k).join(",")})`)
      .run({ ...last, id: "damaged-restore-fixture", prev_event_hash: last.event_hash, writer_sig: "invalid-fixture" });
    expect(projectedSpanAvailability(workspace, heldSource)).toBeNull();
    expect(verifyDecisionPacket(passed, trustedKey).verified).toBe(true);
  } finally { clock.mockRestore(); }
  const isolated = mkdtempSync(join(tmpdir(), "amc-offline-review-"));
  try {
    const key = join(isolated, "admitted.pem");
    writeFileSync(key, trustedKey);
    const cli = fileURLToPath(new URL("../src/amc.ts", import.meta.url));
    const loader = createRequire(import.meta.url).resolve("tsx/esm");
    const verify = (packet: unknown, ci = false) => {
      const file = join(isolated, "decision.json");
      writeFileSync(file, canonicalize(packet));
      return spawnSync(process.execPath, ["--import", loader, cli, "experiment", "packet", "verify", file, "--key", key, ...(ci ? ["--ci"] : [])], {
        cwd: isolated, encoding: "utf8", timeout: 30000, env: { PATH: process.env.PATH, AMC_NO_AUTO_REBUILD: "1", NO_COLOR: "1" }
      });
    };
    for (const [packet, decision] of [[passed, "promote-candidate"], [refused, "keep-baseline"]] as const) {
      const checked = verify(packet);
      expect(checked.status, checked.stderr).toBe(0);
      expect(JSON.parse(checked.stdout)).toMatchObject({verified: true, decision});
    }
    expect(verify({...passed, payload: {...passed.payload, decision: "keep-baseline"}}).status).toBe(1);
    for (const [packet, status, code] of [[passed,"pass",0],[refused,"fail",1],[inconclusive,"inconclusive",2],
      [{...passed, payload:{...passed.payload, decision:"abstain"}},"verification-error",3]] as const) {
      const result = verify(packet, true);
      expect(result.status, result.stderr).toBe(code);
      expect(JSON.parse(result.stdout)).toMatchObject({status, verified:code !== 3});
    }
    const destination=process.env.AMC_SYNTHETIC_PACKET_DIR;
    if (destination) {
      mkdirSync(destination,{mode:0o700});
      for (const [name,bytes] of [["pass.json",canonicalize(passed)],["refused.json",canonicalize(refused)],["fixture-public.pem",trustedKey]]) {
        writeFileSync(join(destination,name!),bytes!,{mode:0o600,flag:"wx"});
      }
    }
  } finally { rmSync(isolated, {recursive: true, force: true}); }
}, 150_000);
