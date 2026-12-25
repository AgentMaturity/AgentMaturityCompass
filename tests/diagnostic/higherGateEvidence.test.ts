import { sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import * as verifier from "../../packages/verifier/src/index.js";
import { agentToolset } from "../../src/agent/agentToolset.js";
import { runToolCalls } from "../../src/agent/toolCalls.js";
import { buildPosthocAuditSamplingReceipt } from "../../src/audit/posthocAuditSampling.js";
import { signAmcConfig } from "../../src/config/amcConfigSignature.js";
import { anchoredRangeDigest, diagnosticSequenceWatermark, samplingDigest, verifyDiagnosticRegistry, verifyDiagnosticSampling, type DiagnosticDeploymentScope } from "../../src/diagnostic/higherGateEvidence.js";
import { runDiagnostic } from "../../src/diagnostic/runner.js";
import { getPublicKeyPem, getSigningKey } from "../../src/crypto/keys.js";
import { verifyLedgerForIssuance } from "../../src/ledger/issuanceVerification.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { toolCallId } from "../../src/llm/streamChunk.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { SessionService } from "../../src/session/sessionService.js";
import { checkpointLedger, checkpointsDir, readCheckpointChain } from "../../src/time/checkpoint.js";
import { requestTimestamp } from "../../src/time/tsaClient.js";
import { anchorsDir, anchorReceiptPath, checkpointNotePath, checkpointNoteText } from "../../src/transparency/anchors/anchor.js";
import { signNote } from "../../src/transparency/checkpointNote.js";
import { rebuildTransparencyMerkle } from "../../src/transparency/merkleIndexStore.js";
import { writeRuntimeFirewallPolicy } from "../../src/runtime/firewall.js";
import { defaultToolsConfig } from "../../src/toolhub/toolsSchema.js";
import { budgetsSigPath } from "../../src/budgets/budgets.js";
import { initToolsConfig, loadVerifiedToolsConfigSnapshot } from "../../src/toolhub/toolhubValidators.js";
import type { EvidenceEvent } from "../../src/types.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { canonicalize } from "../../src/utils/json.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { ANCHOR_ID, POLICY, optionalTsaTest, withGrantFixture } from "../time/tsaTestFixture.js";
import { listEntry, rawSignature, testKey, trustList } from "../trust/trustFixtures.js";

const question = "AMC-5.29";
const window = { start: "2026-10-01T00:00:00.000Z", end: "2026-10-12T00:00:00.000Z" };
const completedAt = "2026-10-11T00:00:00.000Z";
const issuedAt = "2026-10-13T00:00:00.000Z";
const now = Date.parse("2026-10-14T00:00:00Z");
const anchoredRangeHash = sha256Hex("anchored ledger range");
const bytes = (value: unknown) => Buffer.from(canonicalize(value));

function registryCandidate(scope: DiagnosticDeploymentScope, issuer: ReturnType<typeof testKey>, root: ReturnType<typeof testKey>,
  completedAt: string, issuedAt: string, sequence: number, options: { excluded?: boolean; expiry?: string; wrongPurpose?: boolean } = {}) {
  const evidence = bytes({ schema: "amc.action-receipt/v1", executionId: "execution", workspaceId: "default", agentId: scope.subject,
    seq: 0, state: "completed", previousState: null, reasonCode: "fixture", effect: "not_applied", evidenceComplete: true,
    authorizationDigest: null, intentDigest: null, idempotencyKey: null, resolution: null, outcomeDigest: null,
    externalRef: null, at: completedAt, prevReceiptDigest: null });
  const ref = sha256Hex(evidence);
  const controls = bytes([{ type: "amc.control-result", version: 1, controlId: question, controlVersion: "1", evaluatedAt: issuedAt,
    dimensions: { result: "pass", applicability: { state: "applicable" }, evidence: "sufficient",
      enforcement: { state: "observed" }, review: "approved" },
    claimKind: "independently_reviewed", evidenceRefs: [ref], exceptions: [] }]);
  const controlResultsDigest = sha256Hex(controls);
  const list = trustList([listEntry(issuer, { purposes: [options.wrongPurpose ? "artifact-seal" : "independent-attestation"] })]);
  const body = { type: "amc.scoped-attestation", version: 2, sequence, tenantId: scope.tenant, workspaceId: "default",
    subjectId: scope.subject, window: scope.window, deployment: { deploymentId: scope.deployment, deploymentDigest: scope.deploymentDigest },
    snapshotDigest: scope.snapshotDigest, profile: { id: scope.profile, version: scope.profileVersion },
    exclusions: options.excluded ? [{ controlId: question, rationale: "excluded" }] : [], controlResultsDigest,
    issuerKeyId: issuer.keyId, issuedAt, expiresAt: options.expiry ?? "2026-11-01T00:00:00.000Z" };
  const signature = sign(null, Buffer.from(sha256Hex(`AMC_SCOPED_ATTESTATION_V2\0${canonicalize(body)}`), "hex"), issuer.privateKeyPem);
  return { attestation: { ...body, signature: { v: 1, alg: "ed25519", pubkeyB64: Buffer.from(issuer.publicKeyPem).toString("base64"),
    fingerprint: issuer.keyId, sigB64: signature.toString("base64"), signedTs: Date.parse(issuedAt),
    signer: { type: "VAULT", attestationLevel: "SOFTWARE" } } },
    evidence: { [ref]: evidence.toString("base64"), [controlResultsDigest]: controls.toString("base64") },
    trustLists: [{ list, signatures: [rawSignature(list, root)] }] };
}

function sampleFor(evidence: EvidenceEvent, subject: string, window: { start: string; end: string },
  range: string, issuedAt: string, reviewer: ReturnType<typeof testKey>) {
  const completedAt = new Date(evidence.ts).toISOString();
  const proof = { signedEvidenceRef: "fixture:review", signatureSha256: sha256Hex("fixture signature") };
  const receipt = buildPosthocAuditSamplingReceipt({
    receiptId: "review", generatedAt: issuedAt,
    sourceCitations: [{ sourceId: "policy", title: "Policy", url: "https://example.com/policy", retrievedAt: completedAt }],
    samplePlans: [{ samplePlanId: "plan", owner: "owner", populationId: "population", populationSize: 1, sampleSize: 1,
      samplingMethod: "random", riskTier: "medium", plannedAt: window.start, ...proof }],
    reviewedActions: [{ actionId: "action", samplePlanId: "plan", agentId: subject, policyId: "policy", completedAt,
      sampledAt: issuedAt, reviewerId: "reviewer", reviewDecision: "pass", reviewSignedEvidenceRef: proof.signedEvidenceRef,
      reviewSignatureSha256: proof.signatureSha256, sourceCitationIds: ["policy"],
      evidenceRefs: [{ eventId: evidence.id, eventHash: evidence.event_hash, eventType: evidence.event_type, signedEvidenceRef: proof.signedEvidenceRef }] }],
    findings: [], correctiveActions: [],
    scoreImpacts: [{ scoreImpactId: "impact", actionId: "action", dimensionId: "tools", questionId: question,
      beforeScore: 1, afterScore: 1, impact: 0, reason: "confirmed by review", ...proof }]
  });
  const body = { type: "amc.diagnostic-sampling-attestation/v1" as const, workspaceId: "default", subject,
    window, questionId: question, anchoredRangeHash: range, receiptHash: receipt.receiptHash };
  const attestation = { ...body, signature: sign(null, samplingDigest(body), reviewer.privateKeyPem).toString("base64") };
  return { attestation, receipt };
}

test("the signed sampling receipt binds the reviewer and anchored scope", () => {
  const reviewer = testKey();
  const evidence = { id: "event", ts: Date.parse(completedAt), event_hash: sha256Hex("event"), event_type: "audit" } as EvidenceEvent;
  const { attestation, receipt } = sampleFor(evidence, "agent", window, anchoredRangeHash, issuedAt, reviewer);
  const input = { attestation, receipt, reviewerPublicKey: reviewer.publicKeyPem, workspaceId: "default", subject: "agent",
    window, anchoredRangeHash, covered: new Map([[evidence.id, evidence]]), now };
  expect(verifyDiagnosticSampling(input)).toBe(true);
  expect(verifyDiagnosticSampling({ ...input, reviewerPublicKey: testKey().publicKeyPem })).toBe(false);
  expect(verifyDiagnosticSampling({ ...input, anchoredRangeHash: sha256Hex("different range") })).toBe(false);
  expect(verifyDiagnosticSampling({ ...input, covered: new Map() })).toBe(false);
  expect(verifyDiagnosticSampling({ ...input, attestation: { ...attestation, questionId: "another" } })).toBe(false);
  expect(verifyDiagnosticSampling({ ...input, subject: "another" })).toBe(false);
  expect(verifyDiagnosticSampling({ ...input, window: { ...window, end: issuedAt } })).toBe(false);
  expect(verifyDiagnosticSampling({ ...input, now: Date.parse(window.end) })).toBe(false);
  expect(verifyDiagnosticSampling({ ...input, receipt: { ...receipt, rows: [] } })).toBe(false);
});

optionalTsaTest(["G5-ANCHORED-DIAGNOSTIC"])("scores native, anchored and independent evidence cumulatively through the runner", async () => {
  await withGrantFixture("G5-ANCHORED-DIAGNOSTIC", "/g5-anchor", async tsa => {
    const { workspace, home } = tsa;
    vi.stubEnv("AMC_HOME", home);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "owned-g5-diagnostic-test");
    vi.stubEnv("AMC_NO_SIGN", "0");
    const day = 86_400_000, base = Date.now(), subject = "default";
    const clock = vi.spyOn(Date, "now").mockReturnValue(base - 10 * day);
    try {
      initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
      vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", sha256Hex(getPublicKeyPem(workspace, "monitor")));
      const root = testKey(), log = testKey(), reviewer = testKey(), issuer = testKey();
      const logOrigin = "owned.example/g5";
      const lists = trustList([], { timestampAuthorities: [tsa.anchor],
        transparencyLogs: [{ logId: "owned-g5", name: "Owned G5 log", origin: logOrigin, publicKeyPem: log.publicKeyPem }] });
      mkdirSync(join(home, "trust"), { recursive: true });
      writeFileSync(join(home, "trust", "amc-trust-list.json"), JSON.stringify({ list: lists, signatures: [rawSignature(lists, root)] }));
      writeFileSync(join(home, "trust", "trust-roots.json"), JSON.stringify({ type: "amc.trust-roots", version: 1, roots: [root.keyId] }));
      const window = { start: new Date(base - 11 * day).toISOString(), end: new Date(base - day / 2).toISOString() };
      const scope = { tenant: "tenant", subject, deployment: "deployment", deploymentDigest: sha256Hex("deployment"),
        snapshotDigest: sha256Hex("snapshot"), profile: "profile", profileVersion: "1", window };
      const configPath = join(workspace, ".amc", "amc.config.yaml");
      const config = YAML.parse(readFileSync(configPath, "utf8"));
      config.time = { required: false, tsa: [{ name: "no-stamp", url: "https://tsa.invalid", anchorIds: ["not-pinned"] }] };
      config.diagnosticHigherGates = { scope, reviewerPublicKey: reviewer.publicKeyPem, issuerKeyIds: [issuer.keyId], trustRoots: [root.keyId] };
      writeFileSync(configPath, YAML.stringify(config));
      signAmcConfig(workspace);
      mkdirSync(join(workspace, "workspace"));
      writeFileSync(join(workspace, "workspace", "allowed.txt"), "allowed fixture");
      writeFileSync(join(workspace, "workspace", "denied.txt"), "denied fixture");
      const toolsConfig = defaultToolsConfig();
      toolsConfig.tools.allowedTools = toolsConfig.tools.allowedTools.filter(tool => tool.name === "fs.read");
      const read = toolsConfig.tools.allowedTools[0]!;
      read.deny = { ...read.deny, paths: [...(read.deny?.paths ?? []), "./workspace/denied.txt"] };
      initToolsConfig(workspace, toolsConfig);
      writeRuntimeFirewallPolicy({ workspace, mode: "block", enabled: true, failClosedOnMissingPolicy: true });
      const policyDigest = loadVerifiedToolsConfigSnapshot(workspace).digestSha256!;

      const sessionIds: string[] = [];
      try {
        for (let i = 0; i <= 10; i++) {
          clock.mockReturnValue(i === 10 ? base - day / 4 : base - (10 - i) * day);
          const session = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
          session.open({ agentId: subject, runtime: "amc", harnessVersion: "3.2.0",
            compositionDigest: sha256Hex("fixture composition"), policyDigest });
          const sessionId = session.sessionId;
          if (i < 10) sessionIds.push(sessionId);
          session.startTurn({ trigger: "user" });
          const { turn, step } = session.startStep();
          const tools = agentToolset({ workspace, agentId: subject, sessionId, recorder: session, expectedToolsDigest: policyDigest });
          const signal = new AbortController().signal;
          try {
            const dispose = await tools.seam.prepareStep!({ turn, step, signal });
            try {
              tools.seam.schemas();
              for (const path of ["allowed", "denied"]) {
                const call = await tools.seam.execute({ sessionId, turn, step, signal, callId: `${path}-${i}`,
                  toolName: "fs.read", rawArguments: JSON.stringify({ path: `workspace/${path}.txt` }), parentToken: null, dispatch: "native" });
                expect(call.denied).toBe(path === "denied");
              }
              await runToolCalls({ session, tools: tools.seam, turn, step, signal, parentToken: null,
                maxParallel: 1, abandonGraceMs: 10, acceptContext: () => {},
                calls: [{ kind: "tool_use", id: toolCallId(`absent-${i}`), name: "absent_fixture_tool", arguments: "{}", unoffered: true }] });
            } finally { dispose(); }
          } finally { tools.close(); }
          session.endStep({ stopReason: "tool_use", usage: null });
          session.endTurn({ reason: "complete" });
          session.sealTurn();
          session.close({ reason: "completed" });
        }
      } finally { clock.mockRestore(); }
      const ledger = openLedger(workspace, { readonly: true });
      let rows: EvidenceEvent[];
      try {
        rows = ledger.getAllEvents().filter(row => sessionIds.includes(row.session_id) && row.event_type === "audit"
          && ["TOOL_CALL_ALLOWED", "TOOL_CALL_DENIED", "NATIVE_STEP_TOOL_ADMITTED", "NATIVE_STEP_TOOL_REFUSED"].includes(JSON.parse(row.meta_json).auditType));
      } finally { ledger.close(); }

      rebuildTransparencyMerkle(workspace);
      const anchorCheckpoint = async () => {
        expect((await checkpointLedger(workspace)).status).toBe("pending");
        const { checkpoint, sha256 } = readCheckpointChain(workspace).at(-1)!;
        const tree = checkpoint.transparency!;
        const noteText = checkpointNoteText({ workspaceId: checkpoint.workspaceId, sequence: checkpoint.sequence,
          checkpointSha256: sha256, treeSize: tree.leafCount, rootHash: tree.root });
        const note = Buffer.from(signNote(noteText, noteText.split("\n")[0]!, getSigningKey(workspace, "artifact-seal")));
        const digest = sha256Hex(note);
        const body = Buffer.from(canonicalize({ apiVersion: "0.0.2", kind: "hashedrekord", spec: { hashedRekordV002: {
          data: { algorithm: "SHA2_256", digest: Buffer.from(digest, "hex").toString("base64") } } } }));
        const logRoot = Buffer.from(sha256Hex(Buffer.concat([Buffer.of(0), body])), "hex").toString("base64");
        const response = { logIndex: "0", kindVersion: { kind: "hashedrekord", version: "0.0.2" }, canonicalizedBody: body.toString("base64"),
          inclusionProof: { logIndex: "0", rootHash: logRoot, treeSize: "1", hashes: [],
            checkpoint: { envelope: signNote(`${logOrigin}\n1\n${logRoot}\n`, logOrigin, log.privateKeyPem) } } };
        const grant = await requestTimestamp({ digestHex: digest, anchors: [tsa.anchor], config: { tsa: [
          { name: "owned-g5", url: tsa.url("/g5-anchor"), anchorIds: [ANCHOR_ID], reqPolicy: POLICY }
        ] } }, workspace);
        tsa.recordResult(grant);
        expect(grant.failures).toEqual([]);
        expect(grant.grant).not.toBeNull();
        mkdirSync(anchorsDir(workspace), { recursive: true });
        writeFileSync(checkpointNotePath(workspace, checkpoint.sequence), note);
        writeFileSync(anchorReceiptPath(workspace, checkpoint.sequence, "owned"), JSON.stringify({
          type: "amc.anchor-receipt", version: 1, backend: "rekor-v2", service: "https://log.invalid", submittedAt: new Date().toISOString(),
          checkpointSha256: digest, responseB64: Buffer.from(JSON.stringify(response)).toString("base64"),
          timestampTokenB64: grant.grant!.tokenDer.toString("base64")
        }));
        return sha256;
      };
      const sha256 = await anchorCheckpoint();
      const score = async (damagedCheckpoint = false) => {
        const report = await runDiagnostic({ workspace, agentId: subject, window: "14d", noSign: true });
        const result = report.questionScores.find(row => row.questionId === question);
        const verification = verifyLedgerForIssuance(workspace);
        if (damagedCheckpoint) {
          expect(report.verificationPassed).toBe(false);
          expect(result?.flags).toContain("FLAG_LEDGER_INVALID");
          expect(verification.errors.join("\n")).toMatch(/Signed ledger checkpoints/);
        } else expect(report.verificationPassed, verification.errors.join("\n")).toBe(true);
        return result?.finalLevel;
      };
      expect(await score()).toBe(3);
      const issueTime = new Date().toISOString();
      writeFileSync(join(workspace, ".amc", "diagnostic-sampling.json"), JSON.stringify(
        sampleFor(rows[0]!, subject, window, anchoredRangeDigest(sha256, rows), issueTime, reviewer)));
      expect(await score()).toBe(4);
      const registryPath = join(workspace, ".amc", "diagnostic-attestation.json");
      const publish = (sequence: number) => writeFileSync(registryPath, JSON.stringify(registryCandidate(scope, issuer, root,
        new Date(rows[0]!.ts).toISOString(), issueTime, sequence, { expiry: new Date(base + day).toISOString() })));
      publish(2);
      expect(await score()).toBe(5);
      // The L5 evidence is unchanged. An invalid configuration signature must cap this very run at L3.
      const signature = budgetsSigPath(workspace), saved = readFileSync(signature);
      try {
        writeFileSync(signature, "{}");
        const limited = await runDiagnostic({ workspace, agentId: subject, window: "14d", noSign: true });
        const item = limited.questionScores.find(row => row.questionId === question)!;
        expect(limited.verificationPassed).toBe(true);
        expect(item.finalLevel).toBe(3);
        expect(item.flags).toContain("FLAG_CONFIG_UNTRUSTED");
      } finally { writeFileSync(signature, saved); }
      expect(await score()).toBe(5);
      await anchorCheckpoint();
      expect(await score()).toBe(5);
      publish(1);
      expect(await score()).toBe(4);
      publish(2);
      const checkpointFile = join(checkpointsDir(workspace), "1.json");
      const original = JSON.parse(readFileSync(checkpointFile, "utf8"));
      writeFileSync(checkpointFile, JSON.stringify({ ...original, checkpoint: { ...original.checkpoint, previousCheckpointSha256: "0".repeat(64) } }));
      // Preview shows an unverified capped score. The recorded failure blocks issuance.
      expect(await score(true)).toBe(3);
      // A checkpoint file that does not verify fails ledger verification itself, so the run reports its verification as failed.
      expect(verifyLedgerForIssuance(workspace).errors).toEqual(["Signed ledger checkpoints: the checkpoint files in .amc/time/checkpoints are malformed or do not verify under the trust in use"]);
      expect(await runDiagnostic({ workspace, agentId: subject, window: "14d", noSign: true })).toMatchObject({ verificationPassed: false });

      writeFileSync(checkpointFile, JSON.stringify(original));
      const shortWindow = { ...window, end: new Date(base - 4.5 * day).toISOString() };
      const shortRows = rows.filter(row => row.ts <= Date.parse(shortWindow.end));
      config.diagnosticHigherGates.scope = { ...scope, window: shortWindow };
      writeFileSync(configPath, YAML.stringify(config));
      signAmcConfig(workspace);
      writeFileSync(join(workspace, ".amc", "diagnostic-sampling.json"), JSON.stringify(
        sampleFor(shortRows[0]!, subject, shortWindow, anchoredRangeDigest(sha256, shortRows), issueTime, reviewer)));
      expect(await score()).toBe(3);
    } finally {
      clock.mockRestore();
      lockVault(workspace);
      vi.unstubAllEnvs();
    }
  });
}, 30_000);

describe("scoped registry verification and workspace sequence state", () => {
  test("accepts an independently issued L5 control and rejects wrong trust, scope, expiry, and replay", () => {
    const workspace = mkdtempSync(join(tmpdir(), "amc-g5-sequence-"));
    try {
      mkdirSync(join(workspace, ".amc"));
      const issuer = testKey(), root = testKey();
      const scope = { tenant: "tenant", deployment: "deployment", subject: "agent", profile: "profile", profileVersion: "1",
        window, deploymentDigest: sha256Hex("deployment"), snapshotDigest: sha256Hex("snapshot") };
      const candidate = (sequence: number, options?: Parameters<typeof registryCandidate>[6]) =>
        registryCandidate(scope, issuer, root, completedAt, issuedAt, sequence, options);
      const authority = { scope, reviewerPublicKey: testKey().publicKeyPem, issuerKeyIds: [issuer.keyId], trustRoots: [root.keyId] };
      const args = { candidate: candidate(2), authority, workspaceId: "default", ownKeyIds: [], now, verifier,
        watermark: diagnosticSequenceWatermark(workspace) };
      const report = verifier.verifyArtifact(bytes(args.candidate.attestation), {
        trustLists: args.candidate.trustLists, trustRoots: authority.trustRoots, asOf: new Date(now),
        expectScope: { tenant: scope.tenant, deployment: scope.deployment, subject: scope.subject, profile: scope.profile },
        evidence: new Map(Object.entries(args.candidate.evidence).map(([digest, content]) => [digest, Buffer.from(content, "base64")]))
      });
      expect(verifier.exitCode(report), JSON.stringify({ errors: report.integrity.errors, reasons: report.reasonCodes })).toBe(0);
      expect(verifyDiagnosticRegistry(args)).toBe(true);
      expect(verifyDiagnosticRegistry({ ...args, candidate: candidate(1), watermark: diagnosticSequenceWatermark(workspace) })).toBe(false);
      expect(verifyDiagnosticRegistry({ ...args, candidate: candidate(3, { excluded: true }) })).toBe(false);
      expect(verifyDiagnosticRegistry({ ...args, candidate: candidate(3, { wrongPurpose: true }) })).toBe(false);
      expect(verifyDiagnosticRegistry({ ...args, candidate: candidate(3, { expiry: new Date(now).toISOString() }) })).toBe(false);
      expect(verifyDiagnosticRegistry({ ...args, ownKeyIds: [issuer.keyId] })).toBe(false);
      expect(verifyDiagnosticRegistry({ ...args, authority: { ...authority, issuerKeyIds: [root.keyId] } })).toBe(false);
      expect(verifyDiagnosticRegistry({ ...args, authority: { ...authority, scope: { ...scope, tenant: "foreign" } } })).toBe(false);
      expect(verifyDiagnosticRegistry({ ...args, candidate: { ...candidate(3),
        evidence: { [args.candidate.attestation.controlResultsDigest]:
          args.candidate.evidence[args.candidate.attestation.controlResultsDigest]! } } })).toBe(false);
      expect(verifyDiagnosticRegistry({ ...args, candidate: candidate(3) })).toBe(true);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
