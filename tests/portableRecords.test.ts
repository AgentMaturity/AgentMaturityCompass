import { createPublicKey, verify } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { registerSessionExportCommands } from "../src/cli-session-export-commands.js";
import { SessionService } from "../src/session/sessionService.js";
import { initWorkspace } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { getPublicKeyPem, getSigningPublicKeyPem } from "../src/crypto/keys.js";
import { verifyDsse, INTOTO_PAYLOAD_TYPE } from "../src/attest/dsse.js";
import { canonicalize } from "../src/utils/json.js";
import { sha256Hex } from "../src/utils/hash.js";

const cwd = process.cwd();
let workspace: string;
afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.exitCode = undefined;
  if (workspace) rmSync(workspace, { recursive: true, force: true });
});
const id = "sample-session";
function setup() {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-portable-")));
  process.chdir(workspace);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "local-test-portable-12345");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  const ledger = openLedger(workspace);
  const hashes = [];
  try {
    ledger.startSession({ sessionId: id, runtime: "any", binaryPath: "test-runtime", binarySha256: sha256Hex("runtime") });
    for (let i = 0; i < 10; i++) {
      const body = "do-not-export-body-" + i;
      const result = ledger.appendEvidenceWithReceipt({ sessionId: id, runtime: "gateway", eventType: "llm_response",
        payload: body, inline: true, meta: { agentId: "default", trustTier: "OBSERVED", policyDigest: sha256Hex("policy") },
        receipt: { kind: "llm_response", agentId: "default", providerId: "stub", model: "test-model", bodySha256: sha256Hex(body) } });
      hashes.push(sha256Hex(result.receipt));
    }
    ledger.appendEvidence({ sessionId: id, runtime: "gateway", eventType: "stdout", payload: "do-not-export-body-log", inline: true, meta: {} });
    ledger.sealSession(id);
  } finally { ledger.close(); }
  return { hashes, pin: sha256Hex(getPublicKeyPem(workspace, "monitor")) };
}

async function run(pin: string, file: string, selected = id) {
  const session = new Command("session").exitOverride();
  registerSessionExportCommands(session);
  await session.parseAsync(["export", selected, "--portable", "--out", file, "--expect-monitor", pin], { from: "user" });
}

test("a moved workspace cannot issue a portable record until its new path is anchored", async () => {
  vi.stubEnv("AMC_HOME", realpathSync(mkdtempSync(join(tmpdir(), "amc-portable-owner-"))));
  const { pin } = setup();
  process.chdir(cwd);
  const moved = workspace + "-moved";
  renameSync(workspace, moved);
  workspace = moved;
  process.chdir(workspace);
  vi.spyOn(console, "error").mockImplementation(() => {});
  await run(pin, "moved.json");
  expect(process.exitCode).toBe(1);
  expect(() => readFileSync("moved.json")).toThrow(/ENOENT/);
}, 60000);

test("session export emits one signed TRACE claim and one in-toto statement per actual receipt, deterministically", async () => {
  const { hashes, pin } = setup();
  await run(pin, "records.json");
  expect(process.exitCode ?? 0).toBe(0);
  const text = readFileSync("records.json", "utf8");
  expect(text).not.toContain("do-not-export-body");
  const pack = JSON.parse(text);
  const pem = getSigningPublicKeyPem(workspace, "artifact-seal");
  const keys = new Map([[sha256Hex(pem), pem]]);
  expect(pack.receipts).toHaveLength(10);
  for (const [i, envelope] of pack.receipts.entries()) {
    const result = verifyDsse(envelope, INTOTO_PAYLOAD_TYPE, keys);
    if (!result.ok) throw Error(result.error);
    expect(JSON.parse(result.payload.toString())).toMatchObject({ _type: "https://in-toto.io/Statement/v1",
      subject: [{ digest: { sha256: hashes[i] } }], predicate: { kind: "llm_response", monitor: pin } });
  }
  const { signature, ...record } = pack.trace;
  expect(record.model.model_id).toBe("test-model");
  expect(record.runtime.platform).toBe("software-only");
  expect(verify(null, Buffer.from(canonicalize(record)), createPublicKey(pem), Buffer.from(signature, "base64url"))).toBe(true);
  await run(pin, "again.json");
  expect(readFileSync("again.json", "utf8")).toBe(text);
}, 60000);

test("a wrong monitor, changed receipt or occupied destination is refused before writing", async () => {
  const { pin } = setup();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await run("0".repeat(64), "wrong.json");
  expect(process.exitCode).toBe(1);
  expect(() => readFileSync("wrong.json")).toThrow(/ENOENT/);
  process.exitCode = undefined;
  await run(pin, "existing.json");
  const existing = readFileSync("existing.json");
  await run(pin, "existing.json");
  expect(process.exitCode).toBe(1);
  expect(readFileSync("existing.json")).toEqual(existing);
  process.exitCode = undefined;
  const ledger = openLedger(workspace);
  try {
    // Model a corrupt on-disk copy in this disposable fixture, past the normal immutability check.
    ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
    ledger.db.prepare("UPDATE evidence_events SET meta_json=json_set(meta_json, '$.receipt', 'changed') WHERE session_id=?").run(id);
  } finally { ledger.close(); }
  await run(pin, "changed.json");
  expect(process.exitCode).toBe(1);
  expect(() => readFileSync("changed.json")).toThrow(/ENOENT/);
}, 60000);

async function prepareReview(native = false) {
  const { pin } = setup();
  let selected = id;
  if (native) {
    const service = new SessionService(workspace);
    service.open({ agentId: "default", harnessVersion: "2.4.0", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
    selected = service.sessionId;
    service.close({ reason: "completed" });
    const session = new Command("session").exitOverride();
    registerSessionExportCommands(session);
    await session.parseAsync(["export", selected, "--out", "source.json"], { from: "user" });
  }
  await run(pin, "records.json", selected);
  expect(process.exitCode ?? 0).toBe(0);
  const key = sha256Hex(getSigningPublicKeyPem(workspace, "artifact-seal"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  process.chdir(cwd);
  const source = [...(native ? ["--source-bundle", join(workspace, "source.json")] : ["--source-session", id]), "--expect-monitor", pin];

  const raw = readFileSync(join(workspace, "records.json"), "utf8");
  const saved = vi.spyOn(console, "log").mockImplementation(() => {});
  const exits = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
  async function check(file: string, ...args: string[]) {
    saved.mockClear();
    exits.mockClear();
    const cmd = new Command("session").exitOverride();
    registerSessionExportCommands(cmd);
    await cmd.parseAsync(["verify-export", join(workspace, file), "--json", ...args], { from: "user" });
    const result = JSON.parse(saved.mock.calls[0]![0]);
    expect(exits.mock.calls[0]?.[0] ?? 0).toBe(result.ok ? 0 : result.incomplete ? 3 : 1);
    return result;
  }
  return { raw, check, source, key, pin, selected, expectKey: ["--expect-artifact", key] };
}

test("an offline portable check separates signed projections from verified monitor rows", async () => {
  const { check, source, expectKey, raw } = await prepareReview();
  const unsignedCount = { ...JSON.parse(raw), eventCount: 300 };
  const review = await check("records.json", ...expectKey);
  expect(review).toMatchObject({ ok: true, receiptCount: 10, eventCount: null, sourceVerified: false,
    sessionHash: sha256Hex(id), report: { trusted: true } });
  expect(JSON.stringify(review)).not.toContain("do-not-export");
  expect(await check("records.json", ...expectKey, "--require-seal-check")).toMatchObject({ ok: false, incomplete: expect.any(String) });
  const unavailable = await check("records.json", ...expectKey, ...source);
  expect(unavailable).toMatchObject({ ok: false, code: "SOURCE_UNVERIFIED" });
  expect(unavailable.claimLabel).not.toContain("signature does not verify");
  expect(unavailable.report.integrity.errors.join(" ")).toContain("unlock");
  process.chdir(workspace);
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  const session = new Command("session").exitOverride();
  registerSessionExportCommands(session);
  await session.parseAsync(["export", id, "--out", "unsupported.json"], { from: "user" });
  expect(process.exitCode).toBe(1);
  expect(err.mock.calls[0]?.[0]).toContain("carries no session envelope");
  process.exitCode = undefined;
  const full = await check("records.json", ...expectKey, ...source);
  expect(full).toMatchObject({ ok: true, receiptCount: 10, eventCount: 11, sourceVerified: true });
  expect(full.report.issuerAdmission.signatures.map((s: { purpose: string }) => s.purpose).sort()).toEqual(["artifact-seal", "ledger-row"]);
  writeFileSync(join(workspace, "edited.json"), JSON.stringify(unsignedCount));
  expect(await check("edited.json", ...expectKey)).toMatchObject({ ok: true, eventCount: null });
  expect(await check("edited.json", ...expectKey, ...source)).toMatchObject({ ok: false, code: "SOURCE_UNVERIFIED" });
}, 60000);

test("a portable native session with no separate receipts still needs both keys for a source check", async () => {
  const { check, expectKey, source, selected, pin } = await prepareReview(true);
  const verified = await check("records.json", ...expectKey, ...source);
  expect(verified).toMatchObject({ ok: true, sourceVerified: true, receiptCount: 0, sessionHash: sha256Hex(selected) });
  expect(verified.eventCount).toBeGreaterThanOrEqual(2);
  expect(await check("records.json", ...expectKey)).toMatchObject({ ok: true, sourceVerified: false, receiptCount: 0, eventCount: null });
  const file = source[1]!;
  for (const invalid of [
    ["--source-bundle", file], ["--expect-monitor", pin], [...source, "--source-session", selected],
    ["--source-bundle", file, "--expect-monitor", sha256Hex("other")], ["--run-code", "code"],
    ["--accept-unverifiable-content"], ["--allow-unanchored"]
  ]) expect(await check("records.json", ...expectKey, ...invalid)).toMatchObject({ ok: false });
  expect(await check("records.json", ...source)).toMatchObject({ ok: false });
  expect(await check("records.json", "--expect-artifact", sha256Hex("different"))).toMatchObject({ ok: false });
  const bundle = JSON.parse(readFileSync(file, "utf8"));
  bundle.rows[0].event_hash = "0".repeat(64);
  writeFileSync(file, JSON.stringify(bundle));
  expect(await check("records.json", ...expectKey, ...source)).toMatchObject({ ok: false });
  process.chdir(workspace);
  expect(await check("records.json", ...expectKey, "--source-session", id, "--expect-monitor", pin)).toMatchObject({ ok: false });
}, 60000);

test("portable verification refuses missing, repeated, rearranged or substituted signed material", async () => {
  const { check, expectKey, raw } = await prepareReview();
  const doc = JSON.parse(raw);
  const first = doc.receipts[0];
  const path = join(workspace, "changed.json");
  writeFileSync(path, raw.replace(doc.trace.signature, Buffer.alloc(64).toString("base64url")));
  const badSignature = await check("changed.json", ...expectKey);
  expect(badSignature.code).toBe("INVALID_PORTABLE_SIGNATURE");
  expect(badSignature.claimLabel).toContain("signature does not verify");
  for (const candidate of [
    raw.replace(/"eventCount"/, '"event\\u0043ount": 999, "eventCount"'),
    raw.replace(/"eventCount": \d+/, '"eventCount": 1'),
    raw.replace(/"trace": \{/, '"trace": {"__proto__": true,'),
    raw.replace(/"log-import"/, '"redirect"'),
    raw.replace(/"undisclosed"|"test-model"/, '"other"'),
    raw.replace(doc.artifactKeyId, sha256Hex("someone else")),
    raw.replace(doc.trace.signature, "a".repeat(86)),
    raw.replace(first.signatures[0].sig, "b".repeat(86) + "=="),
    raw.replace(first.payload, doc.receipts[1].payload),
    JSON.stringify({ ...doc, extra: "ignored?" }),
    JSON.stringify({ ...doc, receipts: [] }),
    JSON.stringify({ ...doc, receipts: doc.receipts.slice(1) }),
    JSON.stringify({ ...doc, receipts: [...doc.receipts].reverse() }),
    JSON.stringify({ ...doc, receipts: [...doc.receipts, first] }),
    Buffer.concat([Buffer.from(raw), Buffer.of(255)])
  ]) {
    writeFileSync(path, candidate);
    const rejected = await check("changed.json", ...expectKey);
    expect(rejected).toMatchObject({ ok: false, report: { trusted: false } });
    expect(rejected).not.toHaveProperty("sessionHash");
  }
}, 60000);

test("portable verification distinguishes explicit distrust, bad inputs and failed signatures", async () => {
  const { raw, key, check, expectKey } = await prepareReview();
  const { testKey, trustList, listEntry, distrustEntry } = await import("./trust/trustFixtures.js");
  const { signTrustList } = await import("../src/trust/index.js");
  const root = testKey();
  const recent = new Date(Date.now() - 3600000).toISOString();
  const list = trustList([listEntry(testKey(), { purposes: ["artifact-seal"], validFrom: recent, validTo: null })], {
    issuedAt: recent, expiresAt: new Date(Date.now() + 86400000).toISOString(), distrust: [distrustEntry(key)]
  });
  const path = join(workspace, "distrust.json");
  writeFileSync(path, JSON.stringify(signTrustList(list, root.privateKeyPem)));
  const result = await check("records.json", ...expectKey, "--trust-list", path, "--trust-root", root.keyId);
  expect(result).toMatchObject({ ok: false, report: { integrity: { status: "pass" }, issuerAdmission: { status: "fail" } } });
  expect(result.claimLabel).not.toContain("signature does not verify");
  const malformed = JSON.parse(raw);
  malformed.receipts[0].signatures = [];
  const other = JSON.parse(raw);
  other.receipts[0].signatures[0].keyid = root.keyId;
  for (const changed of [malformed, other]) {
    writeFileSync(join(workspace, "unusable.json"), JSON.stringify(changed));
    const rejected = await check("unusable.json", ...expectKey);
    expect(rejected).toMatchObject({ ok: false, code: "PORTABLE_UNVERIFIED" });
    expect(rejected.claimLabel).not.toContain("signature does not verify");
  }
  const { portableFileBytes, MAX_PORTABLE_BYTES } = await import("../src/attest/portableSession.js");
  const huge = JSON.parse(raw);
  expect(portableFileBytes(huge)).toEqual(Buffer.from(raw));
  huge.receipts[0].payload = "x".repeat(MAX_PORTABLE_BYTES);
  expect(() => portableFileBytes(huge)).toThrow(/32 MiB/);
  const repeated = await check("records.json", ...expectKey, "--source-session", id, "--expect-monitor", key);
  expect(repeated).toMatchObject({ ok: false, code: "INVALID_PORTABLE_OPTIONS" });
}, 60000);
