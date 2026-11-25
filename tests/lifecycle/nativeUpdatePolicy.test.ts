import { copyFileSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { isLlmError } from "../../src/llm/llmFailure.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import YAML from "yaml";
import { approvalConsumptionPaths, approvalRequestBindingDigest, loadApprovalRequestRecord, recordApprovalDecision } from "../../src/approvals/approvalChainStore.js";
import { getSigningKey, signHexDigest } from "../../src/crypto/keys.js";
import { signDigestWithPolicy } from "../../src/crypto/signing/signer.js";
import { requestTransitionApproval, transitionAgent } from "../../src/lifecycle/governanceLifecycle.js";
import { loadEvalSuite } from "../../src/eval/suiteLoader.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { appendSealedEvalAudit } from "../../src/eval/evalAudit.js";
import { runEvalSuite } from "../../src/eval/suiteRunner.js";
import { admitNativeUpdate } from "../../src/lifecycle/admitNativeUpdate.js";
import { revokeNativeUpdateApproval } from "../../src/lifecycle/nativeUpdateApproval.js";
import { readNativeUpdateJournal, UPDATE_POLICY_STREAM, updateGrantStream } from "../../src/lifecycle/nativeUpdateJournal.js";
import { evaluateNativeUpdate, installNativeUpdatePolicy, readNativeUpdatePolicy, removeNativeUpdatePolicy, requestNativeUpdateApproval } from "../../src/lifecycle/nativeUpdatePolicy.js";
import { readNativeUpdateObservation } from "../../src/lifecycle/updatePolicyEvidence.js";
import { SessionService } from "../../src/session/sessionService.js";
import { closeSqlitePool } from "../../src/storage/sqlitePool.js";
import { manifestDigest } from "../../src/lifecycle/versionManifest.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { removeContained, writeContained } from "../../src/utils/containedFs.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { AGENT, AUDITOR, cleanupGovernanceFixtures, decideBound, governanceFixture, loginAs, OWNER } from "../governor/governanceFixture.js";
import { activate, manifest, ownerActor } from "./lifecycleFixture.js";

const POLICY = ".amc/update-policy.yaml";
const RESULT = "results.json";
const suiteId = "rollout";
const suiteSha256 = "a".repeat(64);
const base = { channel: "stable", versionPin: null, approvalRequired: true, windows: null, autoRollbackOn: [] };
const current = manifest();
const changed = manifest({ compositionDigest: "changed-composition" });

function workspace() {
  for (const key of AGENT_ENV_MARKERS) vi.stubEnv(key, undefined);
  const fixture = governanceFixture();
  const { tokenFile } = loginAs(fixture.workspace, "update-policy-owner", ["OWNER"]);
  return { ...fixture, tokenFile };
}

function v2(enforcement: "block" | "notify" | "require-suite", sha256 = suiteSha256, resultSha256 = "e".repeat(64)) {
  return Buffer.from(YAML.stringify({ schema: "amc.a4-update-policy/v2", ...base, enforcement,
    ...(enforcement === "require-suite" ? { suite: { id: suiteId, sha256, result: RESULT, resultSha256 } } : {}) }));
}

async function install(fixture: ReturnType<typeof workspace>, enforcement: Parameters<typeof v2>[0], sha256?: string, resultSha256?: string) {
  await installNativeUpdatePolicy({ workspace: fixture.workspace, sessionTokenFile: fixture.tokenFile, bytes: v2(enforcement, sha256, resultSha256) });
}

function evaluate(workspace: string, live = current) {
  return evaluateNativeUpdate({ workspace, agentId: AGENT, policy: readNativeUpdatePolicy(workspace), manifest: live });
}

async function grantVersion(fixture: ReturnType<typeof workspace>, live = current) {
  const approval = await requestNativeUpdateApproval({ workspace: fixture.workspace, sessionTokenFile: fixture.tokenFile, manifest: live });
  decideBound(fixture.workspace, approval, [OWNER, AUDITOR]);
  return approval.approvalRequestId;
}

function saveGrantLedgerSnapshot(fixture: ReturnType<typeof workspace>): () => void {
  const database = join(fixture.workspace, ".amc/evidence.sqlite");
  const pool = `ledger:${fixture.workspace}:${database}`;
  fixture.ledger.close();
  closeSqlitePool(pool);
  copyFileSync(database, `${database}.grant-fixture`);
  return () => {
    closeSqlitePool(pool);
    copyFileSync(`${database}.grant-fixture`, database);
  };
}

function suiteResult(fixture: ReturnType<typeof workspace>, evaluated = current, verdict = "pass", runId = "suite-proof-1") {
  const { workspace } = fixture;
  const sessionId = `eval-attempt-${runId}`;
  const taskId = "test-1";
  const stamp = { v: 1, casebookId: `eval-suite:${suiteId}`, caseId: taskId, caseSha256: suiteSha256, trialId: `${runId}:${taskId}:1` };
  const session = new SessionService(workspace);
  session.stampEveryRow({ agentId: AGENT, caseExecution: stamp });
  session.open({ sessionId, agentId: AGENT, harnessVersion: evaluated.harnessVersion, compositionDigest: evaluated.compositionDigest, policyDigest: "fixture" });
  const meta = { auditType: "AGENT_UPDATE_POLICY_DECISION", agentId: AGENT,
    manifest: evaluated, versionDigest: manifestDigest(evaluated), decision: "notify",
    outcome: "notify", policySha256: "c".repeat(64), lastApprovedVersionDigest: null, approvedAt: null,
    approvalId: null, suiteResultSha256: null, missing: "Fixture candidate is unapproved." };
  session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(meta), meta });
  session.close({ reason: "completed" });
  const summary = { attempts: 1, passes: verdict === "pass" ? 1 : 0, errors: 0 };
  const bytes = Buffer.from(JSON.stringify({ schema: "amc.eval-results/v1", agentId: AGENT, suiteId, suiteSha256, runId,
    taskSelection: null, graderMode: "confined-or-refused", attemptsPerTask: 1, summary,
    tasks: [{ taskId, attempts: [{ sessionId, attempt: 1, outcome: "completed", verdict }] }] }));
  writeContained(workspace, RESULT, bytes, 0o600);
  const digest = sha256Hex(bytes);
  appendSealedEvalAudit(workspace, `eval-suite-${runId}`, suiteSha256, { auditType: "EVAL_SUITE_RUN", agentId: AGENT, suiteId,
    suiteSha256, runId, resultsSha256: digest, ...summary });
  return digest;
}

afterEach(cleanupGovernanceFixtures);

describe("signed native update policy", () => {
  it("recognizes absence and refuses an unsigned policy or a symlink", () => {
    const fixture = workspace();
    expect(readNativeUpdatePolicy(fixture.workspace)).toEqual({ state: "absent" });
    writeContained(fixture.workspace, POLICY, v2("block"), 0o600);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", missing: expect.stringMatching(/signature/i) });
    const second = workspace();
    symlinkSync(join(fixture.workspace, POLICY), join(second.workspace, POLICY));
    expect(evaluate(second.workspace)).toMatchObject({ decision: "refuse", missing: expect.stringMatching(/read/i) });
  });

  it("ignores an A4 package policy until explicitly adopted by the owner", async () => {
    const fixture = workspace();
    const bytes = Buffer.from(YAML.stringify({ schema: "amc.a4-update-policy/v1", ...base, enforcement: "none",
      enforcementNote: "Recorded and signed in the package; no runner enforces it yet (P2-34)." }));
    const signature = signDigestWithPolicy({ workspace: fixture.workspace, kind: "A4_PACKAGE", digestHex: sha256Hex(bytes) });
    writeContained(fixture.workspace, POLICY, bytes, 0o600);
    writeContained(fixture.workspace, `${POLICY}.sig`, JSON.stringify(signature), 0o600);
    expect(readNativeUpdatePolicy(fixture.workspace)).toEqual({ state: "absent" });
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "allow", outcome: null });
    await expect(installNativeUpdatePolicy({ workspace: fixture.workspace, sessionTokenFile: fixture.tokenFile, bytes })).rejects.toThrow(/package signature/i);
    await installNativeUpdatePolicy({ workspace: fixture.workspace, sessionTokenFile: fixture.tokenFile, bytes, legacySignature: Buffer.from(JSON.stringify(signature)) });
    expect(readNativeUpdatePolicy(fixture.workspace)).toMatchObject({ state: "verified", outcome: "block", sequence: 1 });
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", versionDigest: manifestDigest(current) });
    writeContained(fixture.workspace, POLICY, bytes, 0o600);
    writeContained(fixture.workspace, `${POLICY}.sig`, JSON.stringify(signature), 0o600);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", missing: expect.stringMatching(/installed/i) });
  });

  it("records a notify outcome and refuses edited bytes", async () => {
    const fixture = workspace();
    await install(fixture, "notify");
    expect(evaluate(fixture.workspace)).toMatchObject({ outcome: "notify", decision: "notify", versionDigest: manifestDigest(current) });
    writeContained(fixture.workspace, POLICY, v2("block"), 0o600);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", missing: expect.stringMatching(/signature/i) });
  });

  it("needs a current human approval for exactly this version under block", async () => {
    const fixture = workspace();
    await install(fixture, "block");
    const raised = await requestNativeUpdateApproval({ workspace: fixture.workspace, sessionTokenFile: fixture.tokenFile, manifest: current });
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", missing: "A person must approve this exact agent version." });
    decideBound(fixture.workspace, raised, [OWNER, AUDITOR]);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "allow", approvalId: raised.approvalRequestId,
      lastApprovedVersionDigest: manifestDigest(current), approvedAt: expect.any(Number), missing: null });
    expect(evaluate(fixture.workspace, changed)).toMatchObject({ decision: "refuse", lastApprovedVersionDigest: manifestDigest(current),
      versionDigest: manifestDigest(changed), approvalId: null });
    const newer = await requestNativeUpdateApproval({ workspace: fixture.workspace, sessionTokenFile: fixture.tokenFile, manifest: changed });
    decideBound(fixture.workspace, newer, [OWNER, AUDITOR]);
    expect(evaluate(fixture.workspace, changed)).toMatchObject({ decision: "allow", approvalId: newer.approvalRequestId });
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", lastApprovedVersionDigest: manifestDigest(changed) });
    const request = loadApprovalRequestRecord({ workspace: fixture.workspace, agentId: AGENT, approvalRequestId: newer.approvalRequestId });
    vi.spyOn(Date, "now").mockReturnValue(request.expiresTs + 90 * 24 * 60 * 60 * 1000);
    expect(evaluate(fixture.workspace, changed)).toMatchObject({ decision: "allow", approvalId: newer.approvalRequestId });
    const paths = approvalConsumptionPaths({ workspace: fixture.workspace, agentId: AGENT, approvalRequestId: newer.approvalRequestId });
    const requestPath = join(paths.requests, `${newer.approvalRequestId}.json`);
    removeContained(fixture.workspace, requestPath.slice(fixture.workspace.length + 1));
    removeContained(fixture.workspace, `${requestPath.slice(fixture.workspace.length + 1)}.sig`);
    expect(evaluate(fixture.workspace, changed)).toMatchObject({ decision: "allow", approvalId: newer.approvalRequestId });
    const ledger = openLedger(fixture.workspace);
    try {
      const controlIds = ledger.db.prepare("SELECT id FROM evidence_events WHERE session_id LIKE 'native-update-%'").pluck().all() as string[];
      expect(controlIds).toHaveLength(3);
      ledger.markEventsArchived(controlIds, "seg_fixture", "a".repeat(64));
    } finally { ledger.close(); }
    expect(evaluate(fixture.workspace, changed)).toMatchObject({ decision: "allow", approvalId: newer.approvalRequestId });
  });

  it("allows the same reviewer to retry after a failed grant publication", async () => {
    const fixture = workspace();
    await install(fixture, "block");
    const raised = await requestNativeUpdateApproval({ workspace: fixture.workspace, sessionTokenFile: fixture.tokenFile, manifest: current });
    decideBound(fixture.workspace, raised, [OWNER]);
    fixture.ledger.db.exec(`CREATE TRIGGER fixture_fail_version_grant BEFORE INSERT ON sessions
      WHEN NEW.session_id LIKE 'native-update-grant-%' BEGIN SELECT RAISE(ABORT, 'fixture publication failure'); END`);
    try {
      expect(() => decideBound(fixture.workspace, raised, [AUDITOR])).toThrow("fixture publication failure");
      expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", approvalId: null });
    } finally {
      fixture.ledger.db.exec("DROP TRIGGER fixture_fail_version_grant");
    }
    decideBound(fixture.workspace, raised, [AUDITOR]);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "allow", approvalId: raised.approvalRequestId });
  });

  it("refuses a grant rollback when the signed revocation is missing", async () => {
    const fixture = workspace(), root = fixture.workspace;
    const owner = { workspace: root, agentId: AGENT, sessionTokenFile: fixture.tokenFile };
    const home = process.env.AMC_HOME;
    await install(fixture, "block");
    const priorId = await grantVersion(fixture);
    const restore = saveGrantLedgerSnapshot(fixture);
    expect(revokeNativeUpdateApproval(owner)).toEqual({ revoked: true });
    expect(evaluate(root)).toMatchObject({ decision: "refuse", approvalId: null });
    restore();
    expect(evaluate(root)).toMatchObject({ decision: "refuse", missing: expect.stringMatching(/rollback.*grant.*revoke/i) });

    vi.stubEnv("AMC_HOME", join(root, "..", "fresh-grant-home"));
    try {
      expect(evaluate(root)).toMatchObject({ decision: "allow", approvalId: priorId });
    } finally {
      vi.stubEnv("AMC_HOME", home);
    }
    const regrant = await grantVersion(fixture);
    expect(readNativeUpdateJournal(root, updateGrantStream(AGENT))).toMatchObject({ sequence: 3 });
    expect(evaluate(root)).toMatchObject({ decision: "allow", approvalId: regrant });
  });

  it("refuses an older valid grant under notify when a newer grant is missing", async () => {
    const fixture = workspace(), root = fixture.workspace;
    await install(fixture, "notify");
    const previous = await grantVersion(fixture);
    const restore = saveGrantLedgerSnapshot(fixture);
    const newer = await grantVersion(fixture, changed);
    expect(evaluate(root, changed)).toMatchObject({ decision: "allow", approvalId: newer });
    expect(evaluate(root)).toMatchObject({ decision: "notify", approvalId: null });
    restore();
    expect(evaluate(root)).toMatchObject({ decision: "refuse", approvalId: null, missing: expect.stringMatching(/rollback/i) });
    expect(previous).not.toBe(newer);
  });

  it("lets an owner revoke a grant with a missing signed journal head", async () => {
    const fixture = workspace(), root = fixture.workspace;
    const owner = { workspace: root, agentId: AGENT, sessionTokenFile: fixture.tokenFile };
    await install(fixture, "notify");
    const restore = saveGrantLedgerSnapshot(fixture);
    await grantVersion(fixture);
    restore();
    expect(evaluate(root)).toMatchObject({ decision: "refuse", missing: expect.stringMatching(/rollback/i) });
    expect(revokeNativeUpdateApproval(owner)).toEqual({ revoked: true });
    expect(readNativeUpdateJournal(root, updateGrantStream(AGENT))).toMatchObject({ sequence: 2, meta: { change: "revoke", grant: null } });
    expect(revokeNativeUpdateApproval(owner)).toEqual({ revoked: false });
    expect(evaluate(root)).toMatchObject({ decision: "notify", approvalId: null });
  });

  it("refuses admission under a grant for the previous installation of the same bytes", async () => {
    const fixture = workspace(), root = fixture.workspace;
    await install(fixture, "block");
    const approvalId = await grantVersion(fixture);
    const record = vi.fn();
    const admit = () => admitNativeUpdate({ workspace: root, agentId: AGENT, manifest: () => current, nowTs: Date.now(), record });
    expect(admit).not.toThrow();
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ meta: expect.objectContaining({ decision: "allow", approvalId }) }));
    await install(fixture, "block");
    expect(admit).toThrow(/A person must approve this exact agent version/);
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ meta: expect.objectContaining({ decision: "refuse", approvalId: null }) }));
  });

  it("refuses a valid earlier signed pair and deletion after installation", async () => {
    const fixture = workspace();
    await install(fixture, "notify");
    const bytes = readFileSync(join(fixture.workspace, POLICY));
    const sig = readFileSync(join(fixture.workspace, `${POLICY}.sig`));
    await install(fixture, "block");
    writeContained(fixture.workspace, POLICY, bytes, 0o600);
    writeContained(fixture.workspace, `${POLICY}.sig`, sig, 0o600);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", missing: expect.stringMatching(/install/i) });
    removeContained(fixture.workspace, POLICY);
    removeContained(fixture.workspace, `${POLICY}.sig`);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", missing: expect.stringMatching(/missing/i) });
  });

  it("keeps an installed policy enforced when its files and ledger disappear together", async () => {
    const fixture = workspace();
    const root = fixture.workspace;
    const owner = { workspace: root, sessionTokenFile: fixture.tokenFile };
    const home = process.env.AMC_HOME;
    const admit = () => admitNativeUpdate({ workspace: root, agentId: AGENT, manifest: () => current, nowTs: Date.now(), record: vi.fn() });
    expect(readNativeUpdatePolicy(root)).toEqual({ state: "absent" });
    expect(admit).not.toThrow();

    await install(fixture, "block");
    const approval = await requestNativeUpdateApproval({ ...owner, manifest: current });
    decideBound(root, approval, [OWNER, AUDITOR]);
    expect(evaluate(root)).toMatchObject({ decision: "allow", approvalId: approval.approvalRequestId });

    const database = join(root, ".amc/evidence.sqlite");
    fixture.ledger.close();
    closeSqlitePool(`ledger:${root}:${database}`);
    const paths = [join(root, POLICY), join(root, `${POLICY}.sig`), database];
    for (const path of paths) renameSync(path, `${path}.restorable`);
    try {
      expect(readNativeUpdatePolicy(root)).toMatchObject({ state: "invalid" });
      expect(admit).toThrow(/policy.*missing.*(?:restore.*remove|remove.*restore)/i);
      vi.stubEnv("AMC_HOME", join(root, "..", "fresh-amc-home"));
      expect(readNativeUpdatePolicy(root)).toEqual({ state: "absent" });
      expect(admit).not.toThrow();
    } finally {
      vi.stubEnv("AMC_HOME", home);
      for (const path of paths) renameSync(`${path}.restorable`, path);
    }

    expect(evaluate(root)).toMatchObject({ decision: "allow", approvalId: approval.approvalRequestId });
    expect(admit).not.toThrow();
    expect(removeNativeUpdatePolicy(owner)).toEqual({ removed: true });
    expect(readNativeUpdatePolicy(root)).toEqual({ state: "absent" });
    expect(admit).not.toThrow();
  });

  it("refuses a complete older policy snapshot on this machine and uses its signed ledger on a fresh machine", async () => {
    const fixture = workspace();
    const root = fixture.workspace;
    const home = process.env.AMC_HOME;
    const database = join(root, ".amc/evidence.sqlite");
    const pool = `ledger:${root}:${database}`;
    const paths = [join(root, POLICY), join(root, `${POLICY}.sig`), database];
    await install(fixture, "notify");
    fixture.ledger.close();
    closeSqlitePool(pool);
    for (const path of paths) copyFileSync(path, `${path}.earlier`);

    await install(fixture, "block");
    closeSqlitePool(pool);
    for (const path of paths) {
      renameSync(path, `${path}.current`);
      renameSync(`${path}.earlier`, path);
    }
    try {
      expect(evaluate(root)).toMatchObject({ decision: "refuse", missing: expect.stringMatching(/missing|older|rollback/i) });
      vi.stubEnv("AMC_HOME", join(root, "..", "fresh-amc-home"));
      expect(evaluate(root)).toMatchObject({ decision: "notify", outcome: "notify" });
    } finally {
      vi.stubEnv("AMC_HOME", home);
      for (const path of paths) renameSync(`${path}.current`, path);
    }
    expect(readNativeUpdatePolicy(root)).toMatchObject({ state: "verified", sequence: 2, outcome: "block" });
  });

  it("records a signed owner removal after the policy and ledger disappear", async () => {
    const fixture = workspace();
    const root = fixture.workspace;
    const owner = { workspace: root, sessionTokenFile: fixture.tokenFile };
    const database = join(root, ".amc/evidence.sqlite");
    const pool = `ledger:${root}:${database}`;
    const paths = [join(root, POLICY), join(root, `${POLICY}.sig`), database];
    await install(fixture, "notify");
    fixture.ledger.close();
    closeSqlitePool(pool);
    for (const path of paths) renameSync(path, `${path}.restorable`);

    vi.stubEnv("CODEX_SANDBOX", "1");
    expect(() => removeNativeUpdatePolicy(owner)).toThrow(/person/i);
    vi.stubEnv("CODEX_SANDBOX", undefined);
    expect(readNativeUpdatePolicy(root)).toMatchObject({ state: "invalid" });

    expect(removeNativeUpdatePolicy(owner)).toEqual({ removed: true });
    expect(readNativeUpdateJournal(root, UPDATE_POLICY_STREAM)).toMatchObject({ sequence: 2, meta: { change: "remove" } });
    expect(readNativeUpdatePolicy(root)).toEqual({ state: "absent" });

    closeSqlitePool(pool);
    renameSync(database, `${database}.after-removal`);
    expect(readNativeUpdatePolicy(root)).toEqual({ state: "absent" });
    for (const path of paths) renameSync(`${path}.restorable`, path);
    expect(readNativeUpdatePolicy(root)).toMatchObject({ state: "invalid" });
  });

  it("requires an AMC home outside the workspace for policy changes", async () => {
    const fixture = workspace();
    const root = fixture.workspace;
    const home = process.env.AMC_HOME;
    await install(fixture, "notify");
    vi.stubEnv("AMC_HOME", join(root, "agent-writable-amc-home"));
    try {
      await expect(install(fixture, "block")).rejects.toThrow(/AMC_HOME outside the workspace/i);
      expect(() => removeNativeUpdatePolicy({ workspace: root, sessionTokenFile: fixture.tokenFile })).toThrow(/AMC_HOME outside the workspace/i);
    } finally {
      vi.stubEnv("AMC_HOME", home);
    }
    expect(readNativeUpdatePolicy(root)).toMatchObject({ state: "verified", sequence: 1, outcome: "notify" });
  });

  it("changes the policy epoch, revokes a grant, and removes policy only through signed owner actions", async () => {
    const fixture = workspace();
    await install(fixture, "block");
    const earlier = await requestNativeUpdateApproval({ workspace: fixture.workspace, manifest: current, sessionTokenFile: fixture.tokenFile });
    await install(fixture, "block");
    decideBound(fixture.workspace, earlier, [OWNER, AUDITOR]);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", approvalId: null });
    const approval = await requestNativeUpdateApproval({ workspace: fixture.workspace, manifest: current, sessionTokenFile: fixture.tokenFile });
    decideBound(fixture.workspace, approval, [OWNER, AUDITOR]);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "allow", approvalId: approval.approvalRequestId });

    const owner = { workspace: fixture.workspace, sessionTokenFile: fixture.tokenFile };
    vi.stubEnv("CODEX_SANDBOX", "1");
    await expect(install(fixture, "notify")).rejects.toThrow(/person/i);
    expect(() => revokeNativeUpdateApproval({ ...owner, agentId: AGENT })).toThrow(/person/i);
    expect(() => removeNativeUpdatePolicy(owner)).toThrow(/person/i);
    expect(readNativeUpdatePolicy(fixture.workspace)).toMatchObject({ state: "verified", sequence: 2, outcome: "block" });
    vi.stubEnv("CODEX_SANDBOX", undefined);

    expect(revokeNativeUpdateApproval({ ...owner, agentId: AGENT })).toEqual({ revoked: true });
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", approvalId: null });
    expect(removeNativeUpdatePolicy(owner)).toEqual({ removed: true });
    expect(readNativeUpdatePolicy(fixture.workspace)).toEqual({ state: "absent" });
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "allow", outcome: null });
  });

  it.each(["metadata", "seal locator"])("fails closed if the newest policy anchor loses its %s", async (part) => {
    const fixture = workspace();
    await install(fixture, "notify");
    await install(fixture, "block");
    removeContained(fixture.workspace, POLICY);
    removeContained(fixture.workspace, `${POLICY}.sig`);
    const ledger = openLedger(fixture.workspace);
    try {
      ledger.db.exec(part === "metadata" ? "DROP TRIGGER protect_evidence_immutable" : "DROP TRIGGER no_delete_sessions");
      const latest = ledger.db.prepare("SELECT MAX(session_id) FROM sessions WHERE session_id LIKE 'native-update-policy-%'").pluck().get() as string;
      const statement = part === "metadata" ? "UPDATE evidence_events SET meta_json = '{}' WHERE session_id = ?"
        : "DELETE FROM sessions WHERE session_id = ?";
      expect(ledger.db.prepare(statement).run(latest).changes).toBe(1);
    } finally { ledger.close(); }
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", missing: expect.stringMatching(/installation record/i) });
  });

  it.each(["initiator", "wrong intent hash", "unauthenticated"])("refuses to publish a grant after a decision with %s", async (guard) => {
    const fixture = workspace();
    await install(fixture, "block");
    const { workspace: root, tokenFile: sessionTokenFile } = fixture;
    const raised = await requestNativeUpdateApproval({ workspace: root, sessionTokenFile, manifest: current });
    const lookup = { workspace: root, agentId: AGENT, approvalRequestId: raised.approvalRequestId };
    const request = loadApprovalRequestRecord(lookup);
    // Model a valid signed request whose configured approval class does not itself reject its initiator.
    if (guard !== "unauthenticated") {
      if (guard === "initiator") request.requireDistinctUsers = false;
      if (guard === "wrong intent hash") request.boundHashes.intentHash = "f".repeat(64);
      const bytes = Buffer.from(JSON.stringify(request));
      const digestSha256 = sha256Hex(bytes);
      const signature = signHexDigest(digestSha256, getSigningKey(root, "artifact-seal"));
      const dir = approvalConsumptionPaths(lookup).requests.slice(root.length + 1);
      const path = `${dir}/${request.approvalRequestId}.json`;
      writeContained(root, path, bytes, 0o600);
      writeContained(root, `${path}.sig`, JSON.stringify({ digestSha256, signature, signedTs: Date.now(), signer: "auditor" }), 0o600);
    }
    const writeDecision = (userId: string, role: typeof OWNER.role | typeof AUDITOR.role, authentication: "self-asserted" | "authenticated") =>
      recordApprovalDecision({ ...lookup, userId, username: userId, roles: [role], authentication,
        decision: "APPROVE_EXECUTE", reason: "signed fixture", expectedRequestDigestSha256: approvalRequestBindingDigest(request) });
    writeDecision(OWNER.id, OWNER.role, "authenticated");
    writeDecision(guard === "initiator" ? request.initiator! : AUDITOR.id, AUDITOR.role,
      guard === "unauthenticated" ? "self-asserted" : "authenticated");
    expect(evaluate(root)).toMatchObject({ decision: "refuse", approvalId: null });
  });

  it("requires a fresh grant when the earlier lifecycle approval predates installation", async () => {
    const fixture = workspace();
    await activate(fixture.workspace, ownerActor(fixture.workspace), current);
    await install(fixture, "block");
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", approvalId: null });
    const raised = await requestNativeUpdateApproval({ workspace: fixture.workspace, sessionTokenFile: fixture.tokenFile, manifest: current });
    decideBound(fixture.workspace, raised, [OWNER, AUDITOR]);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "allow", approvalId: raised.approvalRequestId });
    expect(evaluate(fixture.workspace, changed)).toMatchObject({ decision: "refuse", lastApprovedVersionDigest: manifestDigest(current) });
  });

  it("keeps legacy decisions in a workspace without policy and requires a person when policy is present", async () => {
    const fixture = workspace(), root = fixture.workspace, actor = ownerActor(root);
    transitionAgent({ workspace: root, agentId: AGENT, to: "proposed", actor });
    const { approval } = await requestTransitionApproval({ workspace: root, agentId: AGENT, to: "approved", actor, manifest: current });
    vi.stubEnv("CODEX_SANDBOX", "1");
    expect(() => decideBound(root, approval, [OWNER])).not.toThrow();
    vi.stubEnv("CODEX_SANDBOX", undefined);
    await install(fixture, "block");
    vi.stubEnv("CODEX_SANDBOX", "1");
    expect(() => decideBound(root, approval, [AUDITOR])).toThrow(/person/i);
    removeContained(root, POLICY);
    expect(() => decideBound(root, approval, [AUDITOR])).toThrow(/person/i); // a sidecar alone is an invalid policy
    removeContained(root, `${POLICY}.sig`);
    expect(() => decideBound(root, approval, [AUDITOR])).toThrow(/person/i); // the installation record still applies
    symlinkSync(join(root, "missing-policy"), join(root, POLICY));
    expect(() => decideBound(root, approval, [AUDITOR])).toThrow(/person/i); // an unreadable policy is still configured
  });

  it("stops an agent-marked process from writing a reserved version approval even without policy", async () => {
    const fixture = workspace();
    const raised = await requestNativeUpdateApproval({ workspace: fixture.workspace, sessionTokenFile: fixture.tokenFile, manifest: current });
    vi.stubEnv("CODEX_SANDBOX", "1");
    expect(() => recordApprovalDecision({ workspace: fixture.workspace, approvalRequestId: raised.approvalRequestId,
      agentId: AGENT, userId: OWNER.id, username: OWNER.id, roles: [OWNER.role], decision: "APPROVE_EXECUTE",
      reason: "fixture", expectedRequestDigestSha256: raised.requestBindingDigest, authentication: "authenticated"
    })).toThrow(/person/i);
    await expect(requestNativeUpdateApproval({ workspace: fixture.workspace, sessionTokenFile: fixture.tokenFile, manifest: current })).rejects.toThrow(/person/i);
  });

  it("only admits a complete passing suite result with exact sealed attempt identities", async () => {
    const fixture = workspace();
    await install(fixture, "require-suite");
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", missing: expect.stringMatching(/suite/i) });
    const suiteResultSha256 = suiteResult(fixture);
    await install(fixture, "require-suite", suiteSha256, suiteResultSha256);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "allow", suiteResultSha256, missing: null });
    appendSealedEvalAudit(fixture.workspace, "unrelated-eval-run", suiteSha256,
      { auditType: "EVAL_SUITE_RUN", agentId: "another-agent" });
    const ledger = openLedger(fixture.workspace);
    try {
      ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
      ledger.db.prepare("UPDATE evidence_events SET ts = ts + 1 WHERE session_id = ?").run("unrelated-eval-run");
    }
    finally { ledger.close(); }
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "allow", suiteResultSha256, missing: null });
    expect(evaluate(fixture.workspace, changed)).toMatchObject({ decision: "refuse", suiteResultSha256: null });
    // A new session cannot start on the damaged history (generic SQLite start authenticates it since 71d038e00); undo the
    // damage before recording a second run.
    let refusal: unknown;
    try { suiteResult(fixture, current, "pass", "other-passing-run"); } catch (error) { refusal = error; }
    expect(isLlmError(refusal) && refusal.code).toBe("AMC_EVIDENCE_INTEGRITY");
    expect((refusal as Error).message).toContain("existing history failed authentication");
    const damaged = openLedger(fixture.workspace);
    let damagedIds: string[];
    try { damagedIds = (damaged.db.prepare("SELECT id FROM evidence_events WHERE session_id = ? ORDER BY rowid").all("unrelated-eval-run") as Array<{ id: string }>).map(row => row.id); }
    finally { damaged.close(); }
    expect((refusal as Error).message).toContain(`First failure: Event ${damagedIds[0]} `);
    const repair = openLedger(fixture.workspace);
    try { repair.db.prepare("UPDATE evidence_events SET ts = ts - 1 WHERE session_id = ?").run("unrelated-eval-run"); }
    finally { repair.close(); }
    suiteResult(fixture, current, "pass", "other-passing-run");
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", suiteResultSha256: null });
    writeContained(fixture.workspace, RESULT, Buffer.from("{}"), 0o600);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", suiteResultSha256: null });
  });

  it("accepts an actual eval suite run for the same fixed composition", async () => {
    const fixture = workspace();
    const { workspace: root } = fixture;
    const suite = { version: 1, suiteId, defaults: { tools: "none" }, tasks: [{ id: "echo", systemPrompt: "Evaluate the local echo.",
      prompt: "The answer is 42.", graders: [{ type: "contains", expected: "42" }] }] };
    writeContained(root, "suite.yaml", YAML.stringify(suite), 0o600);
    const loaded = loadEvalSuite(join(root, "suite.yaml"));
    const options = { workspace: root, agentId: AGENT, loaded, attempts: 1, provider: { providerId: "stub" } };
    await install(fixture, "notify");
    const first = await runEvalSuite(options);
    expect(first.results.summary).toMatchObject({ attempts: 1, passes: 1 });
    writeContained(root, RESULT, first.json, 0o600);
    await install(fixture, "require-suite", loaded.suiteSha256, first.resultsSha256);
    const observed = await readNativeUpdateObservation(root, AGENT);
    expect(observed?.manifest.agentId).toBe(AGENT);
    expect(evaluate(root, observed!.manifest)).toMatchObject({ decision: "allow", suiteResultSha256: first.resultsSha256 });
    const second = await runEvalSuite(options);
    expect(second.results.summary).toMatchObject({ attempts: 1, passes: 1 });
  }, 60_000);

  it("refuses a recorded suite failure", async () => {
    const fixture = workspace();
    const failed = suiteResult(fixture, current, "fail");
    await install(fixture, "require-suite", suiteSha256, failed);
    expect(evaluate(fixture.workspace)).toMatchObject({ decision: "refuse", suiteResultSha256: null });
  });
});
