import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { renderVerifyReport, verifyAgentRun, verifyAgentRuns } from "../../src/agent/runReport.js";
import { runAgentLoopVerification } from "../../src/cli/agentLoopVerification.js";
import { getPublicKeyPem } from "../../src/crypto/keys.js";
import { closeLedgerDataKeys } from "../../src/ledger/encryption/dataKeys.js";
import { encryptExistingLedger } from "../../src/ledger/encryption/encryptMigration.js";
import { ANTHROPIC_MESSAGES_ENCODER_ID } from "../../src/llm/request/anthropicMessagesEncoder.js";
import { prepareRequest } from "../../src/llm/request/prepareRequest.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../../src/ops/policy.js";
import { jsonlEventsPath } from "../../src/persistence/jsonl/jsonlEventLog.js";
import { SessionService } from "../../src/session/sessionService.js";
import { nativeEvidenceVerdict } from "../../src/studio/nativeTaskVerdict.js";
import type { EvidenceEvent } from "../../src/types.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { pinnedTrust } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  closeLedgerDataKeys();
  for (const root of roots.splice(0)) {
    lockVault(join(root, "workspace"));
    rmSync(root, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

const UNREAD = " has protected metadata that could not be authenticated";
const unread = (id: string): string => `Session ${id}${UNREAD}`;
const closed = (id: string): string => `${unread(id)}, because AMC could not reach its key`;
/** What a report says besides the sessions it could not read. */
const others = (errors: readonly string[]): string[] => errors.filter(error => !error.includes(UNREAD));
const LOCKED = [expect.stringMatching(/^Session compaction not checked: .*the vault .* is locked/)];
const REFUSED = { verification: "failed", scope: null, error: "Cold native verification refused this evidence. Inspect the ledger before making claims." };

function workspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-protected-run-")));
  roots.push(root);
  mkdirSync(join(root, "home"), { mode: 0o700 });
  const passphrase = randomUUID();
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase);
  vi.stubEnv("AMC_NO_SIGN", "0");
  const ws = join(root, "workspace");
  initWorkspace({ workspacePath: ws, agentId: "default", trustBoundaryMode: "isolated" });
  const publicKeyPem = getPublicKeyPem(ws, "monitor");
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", sha256Hex(Buffer.from(publicKeyPem, "utf8")));
  return { ws, passphrase, trust: pinnedTrust([{ publicKeyPem, purposes: ["ledger-row"] }]) };
}

async function protectDetails(ws: string): Promise<void> {
  const config = loadOpsPolicy(ws);
  Object.assign(config.opsPolicy.encryption, { protectedLedger: true, ledgerEncryptionEnabled: false, blobEncryptionEnabled: false });
  config.opsPolicy.backups.requireEncryptedBackups = false;
  writeFileSync(opsPolicyPath(ws), YAML.stringify(config));
  signOpsPolicy(ws);
  await encryptExistingLedger(ws);
}

/** A finished, sealed session that sent one request. */
function finishedRun(ws: string): string {
  const service = new SessionService(ws);
  service.open({ agentId: "default", harnessVersion: "fixture", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
  const systemPromptEventId = service.recordSystemPrompt("Answer plainly.").eventId;
  service.startTurn({ trigger: "user" });
  service.recordUserMessage("Count the pears.");
  service.startStep();
  prepareRequest(service, { model: "claude-opus-4-8", providerId: "anthropic", encoderId: ANTHROPIC_MESSAGES_ENCODER_ID, encoderVersion: 1,
    params: { max_tokens: 1024 }, systemPromptEventId, tools: null });
  service.endStep({ stopReason: "complete", usage: null });
  service.endTurn({ reason: "complete" });
  service.sealTurn();
  service.close({ reason: "completed" });
  return service.sessionId;
}

function loseKey(ws: string, passphrase = ""): void {
  closeLedgerDataKeys(ws);
  lockVault(ws);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase);
}

test("a run whose protected details cannot be opened gets a report that says so, and it never passes", async () => {
  const { ws, passphrase, trust } = workspace();
  await protectDetails(ws);
  const sessionId = finishedRun(ws);
  expect(await verifyAgentRun(ws, sessionId, trust)).toMatchObject({ ok: true, integrityOk: true, requests: [{ status: "reconstructed" }] });

  loseKey(ws);
  const report = await verifyAgentRun(ws, sessionId, trust);
  expect(report).toMatchObject({ sessionId, ok: false, prefixVerified: false, integrityOk: false, ledgerOk: false });
  expect(report.sessionChainErrors.filter(error => error.startsWith(unread(sessionId)))).toEqual([closed(sessionId)]);
  // Nothing else is wrong with this run, so the report names no other fault. It does say why the details stayed closed.
  expect(others(report.sessionChainErrors)).toEqual(LOCKED);
  expect(report.requests).toEqual([{ headerEventId: expect.any(String), status: "unreconstructable", detail: expect.stringContaining("could not be authenticated") }]);
  const shown = renderVerifyReport(report);
  expect(shown).toContain(`session ${sessionId}: NOT VERIFIED\n`);
  expect(shown).toContain(`  ! ${closed(sessionId)}\n`);
  expect(shown).not.toMatch(/no managed floor recorded|no harness record/);
  // Details that stayed closed are no fault of the evidence, so Studio calls its check unfinished and does not refuse the evidence.
  expect(nativeEvidenceVerdict(report)).toEqual({ verification: "failed", scope: null,
    error: "Cold native verification did not complete. No verified result is claimed." });

  vi.spyOn(process, "cwd").mockReturnValue(ws);
  const said: string[] = [];
  const io = { log: (line: string) => said.push(line), error: (line: string) => said.push(line), fail: vi.fn() };
  await runAgentLoopVerification(sessionId, {}, io);
  expect(io.fail).toHaveBeenCalledOnce();
  expect(said.join("\n")).toContain(closed(sessionId));
  expect(said.join("\n")).toContain("The words of these chats are locked.");

  vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase);
  expect(await verifyAgentRun(ws, sessionId, trust)).toMatchObject({ ok: true, sessionChainErrors: [] });
}, LOADED_MS);

test("several runs checked together each get their own report when their details cannot be opened", async () => {
  const { ws, trust } = workspace();
  await protectDetails(ws);
  const ids = [finishedRun(ws), finishedRun(ws)];
  loseKey(ws, "not the passphrase of this vault");
  const verified = vi.fn();
  const reports = await verifyAgentRuns(ws, ids, trust, verified);
  expect(reports.map(report => ({ id: report.sessionId, ok: report.ok }))).toEqual(ids.map(id => ({ id, ok: false })));
  for (const report of reports) {
    expect(report.sessionChainErrors).toEqual(expect.arrayContaining(ids.map(closed)));
    expect(others(report.sessionChainErrors)).toEqual(LOCKED);
  }
  expect(verified).not.toHaveBeenCalled();
}, LOADED_MS);

test("one row whose details cannot be opened is enough: the run gets a report, and it does not pass", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  const { ws, trust } = workspace();
  const sessionId = finishedRun(ws), other = finishedRun(ws);
  expect(await verifyAgentRun(ws, sessionId, trust)).toMatchObject({ ok: true, requests: [{ status: "reconstructed" }] });
  const log = jsonlEventsPath(ws);
  const rows = readFileSync(log, "utf8").trimEnd().split("\n").map(line => JSON.parse(line) as EvidenceEvent);
  const last = rows.filter(row => row.session_id === sessionId).at(-1)!;
  last.meta_json = JSON.stringify({ ...JSON.parse(last.meta_json) as object, __amcProtectedMetaV1: "changed" });
  writeFileSync(log, `${rows.map(row => JSON.stringify(row)).join("\n")}\n`);
  const report = await verifyAgentRun(ws, sessionId, trust);
  expect(report).toMatchObject({ ok: false, integrityOk: false, sessionChainErrors: [unread(sessionId)], requests: [{ status: "unreconstructable" }] });
  expect(nativeEvidenceVerdict(report)).toEqual(REFUSED);
  // Another run in the same store fails with the ledger, and its own request can still be rebuilt.
  expect(await verifyAgentRun(ws, other, trust)).toMatchObject({ ok: false, ledgerOk: false, sessionChainErrors: [], requests: [{ status: "reconstructed" }] });
}, LOADED_MS);

test("Studio refuses evidence with changed details, while the vault is open and while it is locked", async () => {
  const { ws, trust } = workspace();
  await protectDetails(ws);
  const sessionId = finishedRun(ws);
  const db = new Database(join(ws, ".amc", "evidence.sqlite"));
  try {
    for (const trigger of ["no_update_evidence", "protect_evidence_immutable"]) db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
    expect(db.prepare(`UPDATE evidence_events SET meta_json = json_set(meta_json, '$.__amcProtectedMetaV1', 'changed')
      WHERE rowid = (SELECT MIN(rowid) FROM evidence_events WHERE session_id = ?)`).run(sessionId).changes).toBe(1);
  } finally { db.close(); }
  const open = await verifyAgentRun(ws, sessionId, trust);
  expect(open.sessionChainErrors).toContain(unread(sessionId));
  expect(nativeEvidenceVerdict(open)).toEqual(REFUSED);

  // The other sessions stay closed now. What is known about this one counts.
  loseKey(ws);
  const locked = await verifyAgentRun(ws, sessionId, trust);
  expect(locked.sessionChainErrors).toContain(unread(sessionId));
  expect(locked.sessionChainErrors.some(error => error.endsWith("because AMC could not reach its key"))).toBe(true);
  expect(nativeEvidenceVerdict(locked)).toEqual(REFUSED);
}, LOADED_MS);
