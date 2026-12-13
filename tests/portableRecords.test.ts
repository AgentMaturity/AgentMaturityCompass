import { createPublicKey, verify } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { registerSessionExportCommands } from "../src/cli-session-export-commands.js";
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
    ledger.sealSession(id);
  } finally { ledger.close(); }
  return { hashes, pin: sha256Hex(getPublicKeyPem(workspace, "monitor")) };
}

async function run(pin: string, file: string) {
  const session = new Command("session").exitOverride();
  registerSessionExportCommands(session);
  await session.parseAsync(["export", id, "--portable", "--out", file, "--expect-monitor", pin], { from: "user" });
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
