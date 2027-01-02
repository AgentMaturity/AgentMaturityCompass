import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { listApprovalDecisions } from "../../src/approvals/approvalChainStore.js";
import type { ApprovalRequestRecord } from "../../src/approvals/approvalSchemas.js";
import { revokeUser } from "../../src/auth/authApi.js";
import { approvalSignatureLines, registerEsignCommands } from "../../src/esign/esignCli.js";
import { appendEsignatureRow, listEsignatureIds, readEsignatureRow } from "../../src/esign/esignLedger.js";
import { buildEsignManifest, esignPacketManifest, esignVerifyCheck } from "../../src/esign/esignManifest.js";
import { approvalDecisionRecord, manifestationLine, signingStatement } from "../../src/esign/esignRecord.js";
import { makeEsignature } from "../../src/esign/esignSign.js";
import type { ManagedState } from "../../src/managed/managedPolicy.js";
import { sha256Hex } from "../../src/utils/hash.js";
import inquirer from "inquirer";
import { UNANSWERED, unanswered } from "../helpers/terminalAnswers.js";
import { APPROVER_PASSWORD, bindingOf, createRequest, makeFixture, policyYaml, scriptedIo, type EsignFixture } from "./esignHarness.js";

const operator = vi.hoisted(() => ({ ok: true }));
vi.mock("../../src/vault/operatorContext.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/vault/operatorContext.js")>(),
  interactiveOperator: () => operator.ok ? { ok: true } : { ok: false, reason: "no-tty" }
}));
const managed = vi.hoisted(() => ({ state: null as unknown }));
vi.mock("../../src/managed/managedPolicy.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/managed/managedPolicy.js")>();
  return { ...original, loadManagedState: () => (managed.state ?? original.loadManagedState()) as ManagedState };
});

let fx: EsignFixture;
let printed: string[];
beforeEach(() => {
  operator.ok = true;
  managed.state = null;
  fx = makeFixture({ approverFullName: "Ada Approver" });
  printed = [];
  vi.spyOn(process, "cwd").mockReturnValue(fx.workspace);
  for (const method of ["log", "error"] as const) vi.spyOn(console, method).mockImplementation((text: string) => { printed.push(String(text)); });
});
afterEach(() => { process.exitCode = undefined; fx.cleanup(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function amc(...args: string[]): Promise<{ exitCode: number; text: string }> {
  printed.length = 0;
  process.exitCode = undefined;
  const program = new Command().exitOverride();
  registerEsignCommands(program);
  await program.parseAsync(["node", "amc", "esign", ...args]);
  return { exitCode: Number(process.exitCode ?? 0), text: printed.join("\n") };
}

async function signedApproval(): Promise<ApprovalRequestRecord> {
  const request = createRequest(fx, { requiredApprovals: 2 });
  const esign = await makeEsignature({ workspace: fx.workspace, sessionTokenFile: fx.approver.tokenFile, meaning: "approval",
    record: approvalDecisionRecord(request, "APPROVE_EXECUTE", "Reviewed"), request, requirement: request.esignRequirement ?? null, selector: null,
    io: scriptedIo([APPROVER_PASSWORD]) });
  decideApprovalForIntent({ workspace: fx.workspace, agentId: "default", approvalId: request.approvalRequestId, decision: "APPROVED", mode: "EXECUTE",
    reason: "Reviewed", username: "approver", userId: fx.approver.userId, userRoles: ["APPROVER"], reviewerAuthentication: "authenticated",
    expectedRequestDigestSha256: bindingOf(request), esign });
  return request;
}

describe("amc esign policy", () => {
  test("show, install and remove; an invalid policy exits 1", async () => {
    expect((await amc("policy", "show")).text).toContain("No esign policy is installed");
    const file = join(fx.root, "policy.yaml");
    writeFileSync(file, policyYaml([{ select: "approval:class:WRITE_HIGH", meanings: ["approval"], roles: ["APPROVER"] }]));
    createRequest(fx, { intentId: "pending-before" });
    const installed = await amc("policy", "install", "--file", file, "--session-token-file", fx.owner.tokenFile);
    expect(installed.text).toContain("Installed esign policy sequence 1");
    expect(installed.text).toContain("1 pending request(s) were created without one");
    const shown = await amc("policy", "show");
    expect(shown.text).toContain("approval:class:WRITE_HIGH: decisions APPROVE_EXECUTE; meanings approval; roles APPROVER");
    expect(shown.text).toContain("user name at sign-in and password re-entry at every signing");
    expect(JSON.parse((await amc("policy", "show", "--json")).text)).toMatchObject({ ok: true, state: "verified", sequence: 1 });
    const policyFile = join(fx.workspace, ".amc", "esign-policy.yaml");
    writeFileSync(policyFile, `${readFileSync(policyFile, "utf8")}# edited\n`);
    const invalid = await amc("policy", "show");
    expect(invalid.exitCode).toBe(1);
    expect(invalid.text).toContain("The esign policy is invalid");
    expect((await amc("policy", "remove", "--session-token-file", fx.owner.tokenFile)).text).toContain("Removed the esign policy");
    expect((await amc("policy", "remove", "--session-token-file", fx.owner.tokenFile)).text).toContain("No esign policy was installed.");
    expect((await amc("policy", "install", "--file", file, "--session-token-file", fx.approver.tokenFile)).exitCode).toBe(1);
  });
});

describe("amc esign verify and manifest", () => {
  test("verifies an approval, a file and everything; prints manifestation lines and orphans; writes the manifest", async () => {
    const request = await signedApproval();
    const one = await amc("verify", "--agent", "default", "--approval", request.approvalRequestId);
    expect(one.exitCode).toBe(0);
    expect(one.text).toContain("Electronic signatures verified.");
    expect(one.text).toContain("Signed by Ada Approver (approver)");
    expect((await amc("verify", "--approval", request.approvalRequestId)).text).toContain("--approval needs --agent.");
    expect((await amc("verify")).exitCode).toBe(1);
    expect((await amc("verify", "--all", "--since", "yesterday-ish")).text).toContain("--since takes");
    const orphanRequest = createRequest(fx, { intentId: "orphan" });
    await makeEsignature({ workspace: fx.workspace, sessionTokenFile: fx.approver.tokenFile, meaning: "review",
      record: approvalDecisionRecord(orphanRequest, "APPROVE_EXECUTE", "Reviewed"), request: orphanRequest, requirement: null, selector: null,
      io: scriptedIo([APPROVER_PASSWORD]) });
    const all = await amc("verify", "--all", "--since", "0");
    expect(all.exitCode).toBe(0);
    expect(all.text).toContain("it counts toward nothing");
    const file = join(fx.root, "export.txt");
    writeFileSync(file, "exported\n");
    expect((await amc("verify", "--file", file)).text).toContain("record-digest");
    const out = join(fx.root, "manifest.json");
    expect((await amc("manifest", "--out", out, "--agent", "default")).text).toContain("status verified");
    const manifest = JSON.parse(readFileSync(out, "utf8")) as { schema: string; orphans: unknown[]; records: unknown[] };
    expect(manifest.schema).toBe("amc.esign-manifest/v1");
    expect(manifest.orphans).toHaveLength(1);
    expect((await amc("manifest", "--out", out)).exitCode).toBe(1);
    expect(esignVerifyCheck(fx.workspace)).toMatchObject({ id: "esign-signatures", status: "PASS",
      details: expect.arrayContaining([expect.stringMatching(/^orphan signature esig_/)]) });
    expect(esignPacketManifest(fx.workspace, "default")?.records.length).toBe(manifest.records.length);
    revokeUser({ workspace: fx.workspace, username: "approver" });
    const decisions = listApprovalDecisions({ workspace: fx.workspace, agentId: "default", approvalRequestId: request.approvalRequestId });
    expect(approvalSignatureLines(fx.workspace, decisions)[0]).toContain("(account revoked since)");
    expect(approvalSignatureLines(fx.workspace, [])).toEqual([]);
  });

  test("an edited signature row fails the amc verify row and names the reason", async () => {
    const request = await signedApproval();
    const { openLedger } = await import("../../src/ledger/ledger.js");
    const ledger = openLedger(fx.workspace);
    const triggers = ledger.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'evidence_events'").pluck().all() as string[];
    for (const name of triggers) ledger.db.exec(`DROP TRIGGER "${name}"`);
    ledger.db.prepare("UPDATE evidence_events SET meta_json = replace(meta_json, 'Ada Approver', 'Eve Approver') WHERE session_id LIKE 'esignature-%'").run();
    ledger.close();
    const row = esignVerifyCheck(fx.workspace);
    expect(row?.status).toBe("FAIL");
    const [signatureId] = listEsignatureIds(fx.workspace);
    expect(row?.details).toContain(`unreadable-signature ${signatureId}: invalid`);
    expect((await amc("verify", "--all")).exitCode).toBe(1);
    expect((await amc("verify", "--agent", "default", "--approval", request.approvalRequestId)).text).toContain("invalid: ledger-row-missing-or-unverified");
  });

  test("a refused floor fails the amc verify row; no esign in use adds no row", () => {
    expect(esignVerifyCheck(fx.workspace)).toBeNull();
    expect(esignPacketManifest(fx.workspace)).toBeNull();
    managed.state = { state: "refused", reason: "bad signature" };
    expect(esignVerifyCheck(fx.workspace)).toMatchObject({ status: "FAIL" });
    expect(() => esignPacketManifest(fx.workspace)).toThrow("The electronic signature manifest could not be built");
  });

  test("a required signature that is missing gives exit 3 and a WARN row", async () => {
    managed.state = { state: "active", policy: { floor: { esign: { requireSelectors: ["record-digest"] } } } };
    const file = join(fx.root, "unsigned.txt");
    writeFileSync(file, "unsigned\n");
    const missing = await amc("verify", "--file", file, "--json");
    expect(missing.exitCode).toBe(3);
    expect(JSON.parse(missing.text)).toMatchObject({ status: "esign-required-missing", ok: false });
    expect((await amc("verify", "--file", file)).text).toContain("missing signature: unsigned.txt");
    expect(buildEsignManifest(fx.workspace, { agentId: "default", since: 0 }).status).toBe("verified");
    const policyFile = join(fx.workspace, ".amc", "esign-policy.yaml");
    writeFileSync(policyFile, policyYaml([]));
    writeFileSync(`${policyFile}.sig`, "{}");
    expect(esignVerifyCheck(fx.workspace)).toMatchObject({ status: "FAIL", details: [expect.stringContaining("policy invalid")] });
  });

  test("esign sign without a terminal refuses and signs nothing", async () => {
    const file = join(fx.root, "to-sign.txt");
    writeFileSync(file, "content\n");
    const signed = await amc("sign", "--file", file, "--meaning", "review", "--session-token-file", fx.approver.tokenFile, "--json");
    expect(signed.exitCode).toBe(1);
    expect(JSON.parse(signed.text)).toMatchObject({ ok: false, error: "Signing reads the password only from a terminal." });
    expect((await amc("sign", "--meaning", "review", "--session-token-file", fx.approver.tokenFile)).text).toContain("Name exactly one of");
    vi.spyOn(process, "stdin", "get").mockReturnValue({ isTTY: true } as typeof process.stdin);
    vi.spyOn(inquirer, "createPromptModule").mockReturnValue((() => Promise.reject(unanswered())) as unknown as ReturnType<typeof inquirer.createPromptModule>);
    expect(await amc("sign", "--file", file, "--meaning", "review", "--session-token-file", fx.approver.tokenFile)).toEqual({ exitCode: 1, text: UNANSWERED });
    expect(listEsignatureIds(fx.workspace)).toEqual([]);
  });
});

describe("records and ledger", () => {
  test("manifestation lines name attested time, renames and the record kind; statements name packages and files", async () => {
    const request = createRequest(fx);
    const esign = await makeEsignature({ workspace: fx.workspace, sessionTokenFile: fx.approver.tokenFile, meaning: "approval",
      record: approvalDecisionRecord(request, "APPROVE_EXECUTE", "Reviewed"), request, requirement: null, selector: null, io: scriptedIo([APPROVER_PASSWORD]) });
    const record = esign.record;
    expect(manifestationLine(record, { tsa: "CN=Test TSA", genTime: "2026-01-01T00:00:00Z" })).toContain("attested by CN=Test TSA");
    expect(manifestationLine(record, null, { username: "ada2", revoked: false })).toContain("(now: ada2)");
    expect(manifestationLine({ ...record, record: { kind: "record-digest", fileName: "a.txt", sizeBytes: 1, sha256: "a".repeat(64), label: "x" } }, null))
      .toContain("file a.txt");
    const pkg = { kind: "validation-package" as const, agentId: "default", type: "annex-iv", packageDigestSha256: "b".repeat(64),
      binderSha256: "c".repeat(64), workspaceSignerId: "d".repeat(64) };
    expect(manifestationLine({ ...record, record: pkg }, null)).toContain(`validation package ${"b".repeat(16)}`);
    const meaning = { id: "review", label: "Review" };
    expect(signingStatement({ record: pkg, meaning, printedName: "Ada", username: "ada", request: null })).toContain("package digest: bbbb");
    expect(signingStatement({ record: { kind: "record-digest", fileName: "a.txt", sizeBytes: 1, sha256: "a".repeat(64), label: "note" }, meaning,
      printedName: "Ada", username: "ada", request: null })).toContain("label: note");
    expect(approvalDecisionRecord({ ...request, toolName: "amc.vault.dsar.erase" }, "DENY", "anything"))
      .toMatchObject({ reasonSha256: sha256Hex("Erasure review denied.") });
  });

  test("AMC_NO_SIGN refuses any ledger write; a workspace without a ledger lists no signatures", async () => {
    const request = createRequest(fx);
    const esign = await makeEsignature({ workspace: fx.workspace, sessionTokenFile: fx.approver.tokenFile, meaning: "approval",
      record: approvalDecisionRecord(request, "APPROVE_EXECUTE", "Reviewed"), request, requirement: null, selector: null, io: scriptedIo([APPROVER_PASSWORD]) });
    vi.stubEnv("AMC_NO_SIGN", "1");
    const { time } = readEsignatureRow(fx.workspace, esign.record.signatureId);
    expect(() => appendEsignatureRow(fx.workspace, esign.record, time)).toThrow("unset AMC_NO_SIGN");
    rmSync(join(fx.workspace, ".amc", "evidence.sqlite"), { force: true });
    expect(listEsignatureIds(join(fx.root, "nowhere"))).toEqual([]);
  });
});
