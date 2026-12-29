import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Command } from "commander";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { reasonLines, signatureLine } from "../src/cli/statusWords.js";
import { writeStudioState } from "../src/studio/studioState.js";
import { initWorkspace } from "../src/workspace.js";
import * as trust from "../src/trust/trustConfig.js";
import { cliProgram } from "./helpers/cliProgram.js";
import * as log from "../src/transparency/logChain.js";

test.each([
  ["invalid gateway signature: Error: unreadable number", "AMC cannot read the signature (unreadable number)"],
  ["gateway unreadable (Error: invalid YAML)", "AMC cannot read the file (invalid YAML)"],
  ["tools schema invalid: wrong field", "The file has a form that AMC does not know (wrong field)"],
  ["file signature missing", "The file is not signed"], ["file missing", "The file is missing"],
  ["digest mismatch", "The file was changed after it was signed"], ["signature verification failed", "The signature does not check out"],
  ["another reason", "another reason"], [null, "AMC could not confirm its signature"]
])("status explains a signature check (%s)", (reason, words) => {
  expect(signatureLine("/work", { kind: "agent", path: "/work/settings", valid: false, reason }))
    .toBe("The settings of the agent (settings): not in order. " + words);
});

test("status gives each readiness reason once and keeps the complete detail", () => {
  expect(reasonLines(["ASSURANCE_READY_CHECK_FAILED", "DISK_IS_SLOW: a:b", "ASSURANCE_READY_CHECK_FAILED",
    "OPS_POLICY_UNTRUSTED: digest mismatch"])).toEqual([
    "  - AMC could not check the settings for the safety tests", "  - Disk is slow (a:b)",
    "  - The settings for storage and backups: not in order. The file was changed after it was signed"
  ]);
});

test.each([
  ["VAULT_LOCKED_FOR_BLOB_ENCRYPTION", "The signing keys are locked, so AMC cannot encrypt what it saves"],
  ["WORKSPACE_NOT_WRITABLE", "AMC cannot write in this folder"],
  ["LEDGER_DB_UNREACHABLE", "AMC cannot open its records"],
  ["DISK_SPACE_LOW", "Too little space is free on the disk"],
  ["DISK_SPACE_CHECK_FAILED", "AMC could not find out how much space is free on the disk"],
  ["TRANSPARENCY_SEAL_INVALID", "The list of everything that was signed does not check out"],
  ["MERKLE_ROOT_INVALID", "The checksum over the list of everything that was signed does not check out"],
  ["PLUGIN_INTEGRITY_BROKEN", "A plugin does not check out"],
  ["PROMPT_PACK_INVALID", "The instructions for an agent do not check out"],
  ["ASSURANCE_EVIDENCE_UNVERIFIABLE", "AMC cannot check the records of the safety tests"],
  ["ASSURANCE_INSUFFICIENT_EVIDENCE", "The last safety test has no result that counts"],
  ["ASSURANCE_THRESHOLD_BREACH", "The last safety test found more than your settings allow"],
  ["ASSURANCE_CERT_INVALID", "The certificate of the safety tests does not check out"],
  ["ASSURANCE_READY_CHECK_FAILED", "AMC could not check the settings for the safety tests"],
  ["AUDIT_READY_CHECK_FAILED", "AMC could not check the settings for audits"],
  ["VALUE_READY_CHECK_FAILED", "AMC could not check the settings for value reports"],
  ["PASSPORT_READY_CHECK_FAILED", "AMC could not check the settings for agent passports"],
  ["TRUST_CHECK_FAILED", "AMC could not check who signs"],
  ["NOTARY_UNREACHABLE", "The notary does not answer"],
  ["NOTARY_PUBKEY_UNAVAILABLE", "The notary does not show its key"],
  ["NOTARY_PUBKEY_PARSE_FAILED", "AMC cannot read the key of the notary"],
  ["NOTARY_KEY_MISMATCH", "The notary uses another key than this folder expects"],
  ["NOTARY_ATTESTATION_UNAVAILABLE", "The notary does not say how it keeps its key"],
  ["NOTARY_ATTESTATION_INVALID", "What the notary says about its key does not check out"],
  ["NOTARY_ATTESTATION_FINGERPRINT_MISMATCH", "The notary speaks about another key than this folder expects"],
  ["NOTARY_ATTESTATION_LEVEL_INSUFFICIENT", "This folder asks for a key in hardware, and the notary has none"],
  ["NOTARY_ATTESTATION_CLOCK_SKEW", "What the notary says is too old, or a clock is wrong"]
])("status explains %s", (code, words) => {
  expect(reasonLines([code!])).toEqual(["  - " + words]);
});

const cwd = process.cwd(), root = mkdtempSync(join(tmpdir(), "amc-status-")), workspace = join(root, "work");
let program: Command;
beforeAll(async () => {
  program = await cliProgram();
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
}, 120_000);
afterAll(() => { vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

async function status(folder: string): Promise<string> {
  const out: string[] = [];
  const write = vi.spyOn(process.stdout, "write").mockImplementation(chunk => { out.push(String(chunk)); return true; });
  process.chdir(folder);
  try { await program.parseAsync(["status"], { from: "user" }); }
  finally { process.chdir(cwd); write.mockRestore(); }
  return out.join("");
}

test("status identifies an unconfigured folder", async () => {
  expect(await status(root)).toContain("AMC is not set up in this folder yet.");
});

test.each([true, false])("status gives the readiness result and the notary requirement (reachable %s)", async reachable => {
  const server = createServer((req, res) => {
    if (req.url !== "/readyz") return res.writeHead(404).end();
    res.writeHead(reachable ? 200 : 503).end(JSON.stringify({ reasons: ["ASSURANCE_READY_CHECK_FAILED"] }));
  });
  await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No local port");
  const notary = vi.spyOn(trust, "checkNotaryTrust").mockResolvedValue({
    mode: "NOTARY", ok: reachable, reasons: reachable ? [] : ["NOTARY_UNREACHABLE"], signatureValid: true,
    notaryReachable: reachable, pinnedFingerprint: "pinned", currentFingerprint: reachable ? "pinned" : null,
    attestationLevel: reachable ? "SOFTWARE" : null, attestationBasis: reachable ? "configured" : null,
    requiredAttestationLevel: reachable ? "SOFTWARE" : "HARDWARE", lastAttestationTs: reachable ? 1234 : null
  });
  try {
    writeStudioState(workspace, { pid: process.pid, startedTs: Date.now(), apiPort: addr.port, host: "127.0.0.1",
      gatewayPort: 0, proxyPort: addr.port, dashboardPort: 0, currentAgent: "default", vaultUnlocked: true, untrustedConfig: !reachable, logFile: "" });
    const text = await status(workspace);
    expect(text).toContain("AMC is running.");
    expect(text).toContain("Proxy (programs reach other sites through it): http://127.0.0.1:" + addr.port);
    expect(text).toContain("Open AMC: http://127.0.0.1:" + addr.port + "/console");
    expect(text).toContain(reachable ? "Ready for work: yes" : "AMC could not check the settings for the safety tests");
    expect(text).toContain(reachable ? "Signed settings: in order" : "Signed settings: some were not in order");
    expect(text).toContain(reachable ? "The notary answers: yes" : "The notary does not answer");
    expect(text).toContain(reachable ? "accepts a key in software or in hardware" : "asks for a key in hardware");
  } finally { notary.mockRestore(); server.close(); }
});

test("status recognises stale process information without a connection error code", async () => {
  writeStudioState(workspace, { pid: 2147483647, startedTs: 10, apiPort: 0, gatewayPort: 0, proxyPort: 0, dashboardPort: 0,
    host: "127.0.0.1", currentAgent: "default", vaultUnlocked: false, untrustedConfig: false, logFile: "" });
  const text = await status(workspace);
  expect(text).toContain("The page of AMC is closed, also for programs that you connected. Open it with: amc up");
  expect(text).toContain("The chat in the terminal works without it: amc chat");
  expect(text).not.toMatch(/ECONN|ETIMEDOUT/);
});

test("status still gives backup advice when it cannot read the signing settings", async () => {
  const notary = vi.spyOn(trust, "checkNotaryTrust").mockRejectedValueOnce(new Error("settings unavailable"));
  const entry = log.appendTransparencyEntry({ workspace, agentId: "system", type: "BACKUP_CREATED",
    artifact: { kind: "policy", id: "backup-1", sha256: "b".repeat(64) } });
  const tail = vi.spyOn(log, "tailTransparencyEntries").mockReturnValueOnce([{ ...entry, ts: Date.now() - 10 * 86_400_000 }]);
  try {
    const text = await status(workspace);
    expect(text).toContain("Signing: AMC could not find out who signs for this folder (settings unavailable)");
    expect(text).toContain("Last backup: 10 days ago. Your settings ask for a new one after 7 days.");
    expect(text).toContain("The last backup is older than your settings allow. Make a new one with: amc backup create");
  } finally { notary.mockRestore(); tail.mockRestore(); }
});

test("status distinguishes an unreadable backup list from an empty one", async () => {
  const tail = vi.spyOn(log, "tailTransparencyEntries").mockImplementationOnce(() => { throw new Error("list unavailable"); });
  try {
    const text = await status(workspace);
    expect(text).toContain("Backup: AMC could not find out when the last one was made (list unavailable)");
    expect(text).not.toContain("Backup: none made yet");
  } finally { tail.mockRestore(); }
});
