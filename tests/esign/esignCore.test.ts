import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { listApprovalDecisions } from "../../src/approvals/approvalChainStore.js";
import { registerApprovalCliCommands } from "../../src/approvals/approvalCliCommands.js";
import type { ApprovalRequestRecord } from "../../src/approvals/approvalSchemas.js";
import { revokeUser } from "../../src/auth/authApi.js";
import { approvalEsignFields, assertSignableApproval } from "../../src/esign/esignApproval.js";
import { esignRequirementFor } from "../../src/esign/esignEnforce.js";
import { listEsignatureIds } from "../../src/esign/esignLedger.js";
import { readEsignPolicy } from "../../src/esign/esignPolicy.js";
import { removeEsignPolicy } from "../../src/esign/esignPolicyAdmin.js";
import { esignProblem } from "../../src/esign/esignQuorum.js";
import { approvalDecisionRecord, signingStatement } from "../../src/esign/esignRecord.js";
import type { EsignAttachment } from "../../src/esign/esignSchemas.js";
import { draftEsignature, makeEsignature } from "../../src/esign/esignSign.js";
import { checkAllSignatures, checkApprovalSignatures, checkFileSignatures, checkPackageSignatures, esignInUse, esignReport } from "../../src/esign/esignVerify.js";
import { buildValidationPackage, readValidationFile, verifyValidationPackage } from "../../src/audit/validationPackage.js";
import { workspaceSelfTrust } from "../../src/trust/trustContext.js";
import { workspaceEsignReport } from "../../src/esign/esignManifest.js";
import { openLedger } from "../../src/ledger/ledger.js";
import type { ManagedState } from "../../src/managed/managedPolicy.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { APPROVER_PASSWORD, bindingOf, createRequest, installPolicy, makeFixture, scriptedIo, SECOND_PASSWORD, type EsignFixture } from "./esignHarness.js";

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
beforeEach(() => { operator.ok = true; managed.state = null; fx = makeFixture({ approverFullName: "Ada Approver" }); });
afterEach(() => { fx.cleanup(); vi.unstubAllEnvs(); });

const REASON = "Reviewed";
const decisions = (request: ApprovalRequestRecord) => listApprovalDecisions({ workspace: fx.workspace, agentId: "default",
  approvalRequestId: request.approvalRequestId, includeUncounted: true });

async function sign(request: ApprovalRequestRecord, who: "approver" | "second" = "approver", opts: { meaning?: string; reason?: string } = {}) {
  const user = fx[who];
  return makeEsignature({ workspace: fx.workspace, sessionTokenFile: user.tokenFile, meaning: opts.meaning ?? "approval",
    record: approvalDecisionRecord(request, "APPROVE_EXECUTE", opts.reason ?? REASON), request,
    requirement: request.esignRequirement ?? null, selector: null, io: scriptedIo([who === "approver" ? APPROVER_PASSWORD : SECOND_PASSWORD]) });
}

function approve(request: ApprovalRequestRecord, esign?: EsignAttachment, who: "approver" | "second" = "approver",
  extra: { reason?: string; reviewerAuthentication?: "authenticated" | "terminal" } = {}) {
  const user = fx[who];
  return decideApprovalForIntent({ workspace: fx.workspace, agentId: "default", approvalId: request.approvalRequestId, decision: "APPROVED",
    mode: "EXECUTE", reason: extra.reason ?? REASON, username: user.username, userId: user.userId, userRoles: ["APPROVER"],
    reviewerAuthentication: extra.reviewerAuthentication ?? "authenticated",
    ...(extra.reviewerAuthentication === "terminal" ? {} : { expectedRequestDigestSha256: bindingOf(request) }),
    ...(esign === undefined ? {} : { esign }) });
}

/** Every file under a folder, so a test can show a secret never reached the disk. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}
const onDisk = (secret: string) => filesUnder(fx.root).filter(path => readFileSync(path).includes(secret));

describe("signing and verifying an approval", () => {
  test("a required approval signed at the terminal is recorded, counts, verifies and prints the full name", async () => {
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH", meanings: ["approval"] }]);
    const request = createRequest(fx, { initiator: fx.owner.userId });
    expect(request.esignRequirement).toMatchObject({ selector: "approval:class:WRITE_HIGH", decisions: ["APPROVE_EXECUTE"],
      meanings: [{ id: "approval", label: "Approval" }], floor: false });
    const esign = await sign(request);
    expect(esign.record.signer.printedName).toBe("Ada Approver");
    expect(esign.record.reauth.operator).toMatchObject({ tty: true });
    const out = approve(request, esign);
    expect(out.approval.receivedApprovals).toBe(1);
    const report = esignReport([checkApprovalSignatures(fx.workspace, "default", request.approvalRequestId)]);
    expect(report.exitCode).toBe(0);
    expect(report.records[0]!.signatures[0]!.manifestation).toContain("Signed by Ada Approver (approver)");
    expect(onDisk(APPROVER_PASSWORD)).toEqual([]);
  });

  test("the printed name is the user name when no full name is set", async () => {
    const request = createRequest(fx);
    const esign = await sign(request, "second");
    expect(esign.record.signer.printedName).toBe("second");
  });

  test("an approval needing a signature without one is refused and nothing is written; a DENY is still written", async () => {
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH" }]);
    const request = createRequest(fx);
    expect(() => approve(request)).toThrow(/^ESIGN_REQUIRED: .*never offered inside native chat/);
    expect(decisions(request)).toEqual([]);
    decideApprovalForIntent({ workspace: fx.workspace, agentId: "default", approvalId: request.approvalRequestId, decision: "DENIED",
      mode: "SIMULATE", reason: "No", username: "approver", userId: fx.approver.userId, userRoles: ["APPROVER"], reviewerAuthentication: "authenticated" });
    expect(decisions(request).map(row => row.decision)).toEqual(["DENY"]);
  });

  test("no signing inside native chat: a terminal approval of a request needing a signature is refused", async () => {
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH" }]);
    const request = createRequest(fx, { requiredApprovals: 1 });
    expect(() => approve(request, undefined, "approver", { reviewerAuthentication: "terminal" })).toThrow(/ESIGN_REQUIRED|cannot be approved from the terminal/);
    expect(decisions(request)).toEqual([]);
  });

  test("a request needing no signature and carrying none behaves as before", () => {
    const request = createRequest(fx);
    expect(request).not.toHaveProperty("esignRequirement");
    expect(approve(request).approval.receivedApprovals).toBe(1);
    expect(decisions(request)[0]).not.toHaveProperty("esign");
    expect(esignInUse(fx.workspace)).toBe(false);
  });
});

describe("policy", () => {
  test("an invalid policy blocks new requests and approvals, never a denial", async () => {
    const before = createRequest(fx, { intentId: "before" });
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH" }]);
    const policyFile = join(fx.workspace, ".amc", "esign-policy.yaml");
    writeFileSync(policyFile, `${readFileSync(policyFile, "utf8")}# edited\n`);
    expect(readEsignPolicy(fx.workspace).state).toBe("invalid");
    expect(() => createRequest(fx, { intentId: "after" })).toThrow(/^ESIGN_REQUIRED: no approval request was created/);
    expect(() => approve(before)).toThrow(/^ESIGN_REQUIRED: no decision was recorded/);
    expect(decisions(before)).toEqual([]);
    decideApprovalForIntent({ workspace: fx.workspace, agentId: "default", approvalId: before.approvalRequestId, decision: "DENIED",
      mode: "SIMULATE", reason: "No", username: "approver", userId: fx.approver.userId, userRoles: ["APPROVER"], reviewerAuthentication: "authenticated" });
    expect(decisions(before).map(row => row.decision)).toEqual(["DENY"]);
    expect(workspaceEsignReport(fx.workspace).exitCode).toBe(1);
  });

  test("a deleted policy file is a rollback, not an absent policy", async () => {
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH" }]);
    const { rmSync } = await import("node:fs");
    rmSync(join(fx.workspace, ".amc", "esign-policy.yaml"));
    rmSync(join(fx.workspace, ".amc", "esign-policy.yaml.sig"));
    const state = readEsignPolicy(fx.workspace);
    expect(state.state).toBe("invalid");
    expect(state.state === "invalid" ? state.missing : "").toContain("ROLLBACK_DETECTED");
  });

  test("the requirement is fixed when the request is created", async () => {
    const unrequired = createRequest(fx, { intentId: "unrequired" });
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH" }]);
    const required = createRequest(fx, { intentId: "required" });
    expect(removeEsignPolicy({ workspace: fx.workspace, sessionTokenFile: fx.owner.tokenFile })).toEqual({ removed: true });
    expect(readEsignPolicy(fx.workspace).state).toBe("absent");
    expect(approve(unrequired).approval.receivedApprovals).toBe(1);
    expect(() => approve(required)).toThrow(/^ESIGN_REQUIRED/);
  });

  test("an organisation meaning defined in the policy can be signed with its label", async () => {
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH", meanings: ["org:qa-release"] }], [{ id: "org:qa-release", label: "QA release" }]);
    const request = createRequest(fx);
    expect(request.esignRequirement?.meanings).toEqual([{ id: "org:qa-release", label: "QA release" }]);
    const esign = await sign(request, "approver", { meaning: "org:qa-release" });
    expect(esign.record.meaning).toEqual({ id: "org:qa-release", label: "QA release" });
    await expect(installPolicy(fx, [], [{ id: "org:a", label: "A" }, { id: "org:a", label: "B" }])).rejects.toThrow("must be unique");
  });

  test("an AGENT role and an undefined organisation meaning refuse the whole policy", async () => {
    await expect(installPolicy(fx, [{ select: "approval:class:WRITE_HIGH", roles: ["AGENT"] }])).rejects.toThrow("AGENT can never sign");
    await expect(installPolicy(fx, [{ select: "approval:class:WRITE_HIGH", meanings: ["org:qa"] }])).rejects.toThrow("org:qa is not defined");
    expect(readEsignPolicy(fx.workspace).state).toBe("absent");
  });

  test("a rule naming no role the request allows refuses the request", async () => {
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH", roles: ["AUDITOR"] }]);
    expect(() => createRequest(fx, { rolesAllowed: ["APPROVER"] })).toThrow(/names no role this request allows/);
  });

  test("a refused organisation floor throws through esignInUse and refuses requests and approvals", () => {
    const request = createRequest(fx);
    managed.state = { state: "refused", reason: "bad signature" };
    expect(() => esignInUse(fx.workspace)).toThrow(/^ESIGN_REQUIRED: managed-floor/);
    expect(() => esignRequirementFor(fx.workspace, { toolName: "fs.write", actionClass: "WRITE_HIGH", rolesAllowed: ["APPROVER"] })).toThrow(/managed-floor/);
    expect(() => approve(request)).toThrow(/^ESIGN_REQUIRED: no decision was recorded: managed-floor/);
    expect(decisions(request)).toEqual([]);
  });

  test("a floor selector requires a signature with no workspace policy", () => {
    managed.state = { state: "active", policy: { floor: { esign: { requireSelectors: ["approval:class:WRITE_HIGH"] } } } };
    expect(esignRequirementFor(fx.workspace, { toolName: "fs.write", actionClass: "WRITE_HIGH", rolesAllowed: ["APPROVER", "AGENT"] }))
      .toEqual({ esignRequirement: expect.objectContaining({ floor: true, roles: ["APPROVER"], policy: null }) });
  });
});

describe("password re-entry", () => {
  test("three wrong passwords write three failure rows, no signature, and never the password", async () => {
    const request = createRequest(fx);
    const io = scriptedIo(["wrong-one-secret", "wrong-two-secret", "wrong-3-secret"]);
    await expect(makeEsignature({ workspace: fx.workspace, sessionTokenFile: fx.approver.tokenFile, meaning: "approval",
      record: approvalDecisionRecord(request, "APPROVE_EXECUTE", REASON), request, requirement: null, selector: null, io }))
      .rejects.toThrow("three times");
    expect(listEsignatureIds(fx.workspace)).toEqual([]);
    const ledger = openLedger(fx.workspace, { readonly: true });
    const rows = ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE meta_json LIKE '%ESIGN_REAUTH_FAILED%'").pluck().all() as string[];
    ledger.close();
    expect(rows.map(row => JSON.parse(row) as { reason: string; attempt: number }).map(row => [row.reason, row.attempt]))
      .toEqual([["invalid-credentials", 1], ["invalid-credentials", 2], ["invalid-credentials", 3]]);
    for (const secret of ["wrong-one-secret", "wrong-two-secret", "wrong-3-secret"]) expect(onDisk(secret)).toEqual([]);
    expect(io.shown.filter(text => text === "The password was not accepted. Try again.")).toHaveLength(2);
  });

  test("the password is read only from a terminal: no TTY, an agent session and AMC_NO_SIGN refuse before any prompt", async () => {
    const request = createRequest(fx);
    const input = { workspace: fx.workspace, sessionTokenFile: fx.approver.tokenFile, meaning: "approval",
      record: approvalDecisionRecord(request, "APPROVE_EXECUTE", REASON), request, requirement: null, selector: null };
    // The default prompt: vitest's stdin is not a terminal, so a piped password can never be read.
    await expect(makeEsignature(input)).rejects.toThrow("Signing reads the password only from a terminal.");
    operator.ok = false;
    const io = scriptedIo([APPROVER_PASSWORD]);
    await expect(makeEsignature({ ...input, io })).rejects.toThrow(/needs a person at their own interactive terminal/);
    operator.ok = true;
    vi.stubEnv("AMC_NO_SIGN", "1");
    await expect(makeEsignature({ ...input, io })).rejects.toThrow(/unset AMC_NO_SIGN/);
    expect(io.shown).toEqual([]);
    expect(listEsignatureIds(fx.workspace)).toEqual([]);
  });

  test("no command option or environment variable carries a password", () => {
    const program = new Command();
    registerApprovalCliCommands(program);
    const all = (command: Command): Command[] => [command, ...command.commands.flatMap(all)];
    // Signing commands only: `approvals login` is the sign-in (identification), not the re-entry at signing (D2).
    const signing = all(program).filter(command => ["approve", "deny", "sign"].includes(command.name()));
    expect(signing.map(command => command.name()).sort()).toEqual(["approve", "deny", "sign"]);
    const flags = signing.flatMap(command => command.options.map(option => option.long ?? ""));
    expect(flags).toContain("--sign");
    expect(flags.filter(flag => /pass/i.test(flag))).toEqual([]);
    const sources = ["esignSign.ts", "esignApproval.ts", "esignCli.ts"].map(name => readFileSync(join("src", "esign", name), "utf8"));
    for (const source of sources) expect(source).not.toMatch(/process\.env\.[A-Z_]*PASS/);
  });

  test("a user revoked while signing cannot have the decision recorded", async () => {
    const request = createRequest(fx);
    const esign = await sign(request);
    revokeUser({ workspace: fx.workspace, username: "approver" });
    expect(() => approve(request, esign)).toThrow(/^ESIGN_REQUIRED: .*no longer an active user/);
    expect(decisions(request)).toEqual([]);
  });

  test("a user renamed after sign-in is refused at the draft step", () => {
    const request = createRequest(fx);
    expect(() => draftEsignature({ workspace: fx.workspace, principal: { userId: fx.approver.userId, username: "old-name", roles: ["APPROVER"] },
      meaning: "approval", record: approvalDecisionRecord(request, "APPROVE_EXECUTE", REASON), request, requirement: null, selector: null }))
      .toThrow("renamed since sign-in");
    expect(() => draftEsignature({ workspace: fx.workspace, principal: { userId: fx.approver.userId, username: "approver", roles: ["AGENT"] },
      meaning: "approval", record: approvalDecisionRecord(request, "APPROVE_EXECUTE", REASON), request, requirement: null, selector: null }))
      .toThrow("An agent account can never sign");
  });
});

describe("binding, replay and orphans", () => {
  test("a signature is bound to its record: any changed field is refused", async () => {
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH", meanings: ["approval"], roles: ["APPROVER"] }]);
    const request = createRequest(fx);
    const esign = await sign(request);
    const view = { approvalRequestId: request.approvalRequestId, agentId: "default", userId: fx.approver.userId, roles: ["APPROVER" as const],
      decision: "APPROVE_EXECUTE" as const, reason: REASON, requestDigestSha256: bindingOf(request), authentication: "authenticated" as const };
    const requirement = request.esignRequirement!;
    expect(esignProblem(requirement, request, view, esign)).toBeNull();
    expect(esignProblem(requirement, request, view, undefined)).toBe("missing");
    expect(esignProblem(requirement, request, view, { ...esign, chain: { eventId: 1 } })).toBe("malformed");
    expect(esignProblem(requirement, request, { ...view, reason: "Other" }, esign)).toBe("decision");
    expect(esignProblem(requirement, request, { ...view, decision: "APPROVE_SIMULATE" }, esign)).toBe("decision");
    expect(esignProblem(requirement, request, { ...view, userId: fx.second.userId }, esign)).toBe("signer");
    expect(esignProblem(requirement, request, { ...view, authentication: "self-asserted" }, esign)).toBe("authentication");
    expect(esignProblem(requirement, request, { ...view, requestDigestSha256: "0".repeat(64) }, esign)).toBe("binding");
    expect(esignProblem(requirement, request, { ...view, roles: ["OWNER"] }, esign)).toBe("role");
    const record = esign.record;
    expect(esignProblem(requirement, request, view, { ...esign, record: { ...record, record: { ...record.record, reasonSha256: sha256Hex("x") } } }))
      .toBe("record-digest");
    expect(esignProblem({ ...requirement, meanings: [{ id: "review", label: "Review" }] }, request, view, esign)).toBe("meaning");
    expect(esignProblem({ ...requirement, policy: null }, request, view, esign)).toBe("policy");
  });

  test("a signature replayed onto another request is refused and nothing is written", async () => {
    const first = createRequest(fx, { intentId: "first" });
    const other = createRequest(fx, { intentId: "other" });
    const esign = await sign(first);
    expect(() => approve(other, esign)).toThrow(/^ESIGN_REQUIRED: the electronic signature does not match this decision \(binding\)/);
    expect(() => approve(first, esign, "second")).toThrow(/\(signer\)/);
    expect(decisions(other)).toEqual([]);
    expect(decisions(first)).toEqual([]);
  });

  test("a signature row with no decision is an orphan: reported, never counted", async () => {
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH" }]);
    const request = createRequest(fx);
    const orphan = await sign(request);
    expect(decisions(request)).toEqual([]);
    const all = checkAllSignatures(fx.workspace, { requests: [request] });
    expect(all.orphans.map(row => [row.signatureId, row.status])).toEqual([[orphan.record.signatureId, "orphan"]]);
    const report = workspaceEsignReport(fx.workspace);
    expect(report.status).toBe("verified");
    expect(report.orphans).toHaveLength(1);
    expect(checkApprovalSignatures(fx.workspace, "default", request.approvalRequestId).signatures).toEqual([]);
  });

  test("an edited ledger row or a changed statement makes verify fail (exit 1)", async () => {
    const request = createRequest(fx);
    const esign = await sign(request);
    approve(request, esign);
    expect(esignReport([checkApprovalSignatures(fx.workspace, "default", request.approvalRequestId)]).exitCode).toBe(0);
    const ledger = openLedger(fx.workspace);
    ledger.db.exec("DROP TRIGGER IF EXISTS evidence_events_no_update");
    const triggers = ledger.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'evidence_events'").pluck().all() as string[];
    for (const name of triggers) ledger.db.exec(`DROP TRIGGER "${name}"`);
    ledger.db.prepare("UPDATE evidence_events SET meta_json = replace(meta_json, 'Ada Approver', 'Eve Approver') WHERE session_id = ?")
      .run(`esignature-${esign.record.signatureId}`);
    ledger.close();
    const check = checkApprovalSignatures(fx.workspace, "default", request.approvalRequestId);
    expect(check.signatures[0]!.reasons).toContain("ledger-row-missing-or-unverified");
    expect(esignReport([check]).exitCode).toBe(1);
    const statement = signingStatement({ record: esign.record.record, meaning: esign.record.meaning, printedName: "Someone Else",
      username: "approver", request });
    expect(sha256Hex(statement)).not.toBe(esign.record.statementSha256);
  });

  test("a required approval recorded without a signature is reported missing (exit 3)", async () => {
    const request = createRequest(fx);
    approve(request);
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH" }]);
    const required = createRequest(fx, { intentId: "required", requiredApprovals: 2 });
    const esign = await sign(required);
    approve(required, esign);
    const report = esignReport([checkApprovalSignatures(fx.workspace, "default", required.approvalRequestId),
      { ...checkApprovalSignatures(fx.workspace, "default", request.approvalRequestId), status: "missing" }]);
    expect(report.exitCode).toBe(3);
    expect(report.status).toBe("esign-required-missing");
  });

  test("the initiator and a repeat approver are refused before any password is asked", async () => {
    const request = createRequest(fx, { initiator: fx.approver.userId });
    const io = scriptedIo([APPROVER_PASSWORD]);
    await expect(approvalEsignFields({ workspace: fx.workspace, agentId: "default", approvalId: request.approvalRequestId, sign: "approval",
      sessionTokenFile: fx.approver.tokenFile, decision: "APPROVE_EXECUTE", reason: REASON,
      reviewer: { userId: fx.approver.userId, username: "approver", authentication: "authenticated", boundDigest: bindingOf(request) } }))
      .rejects.toThrow("The initiator cannot approve their own request");
    expect(io.shown).toEqual([]);
    const twice = createRequest(fx, { intentId: "twice", requiredApprovals: 2 });
    approve(twice, await sign(twice));
    expect(() => assertSignableApproval(fx.workspace, twice, "APPROVE_EXECUTE", { userId: fx.approver.userId, username: "approver" }))
      .toThrow("already approved");
    expect(listEsignatureIds(fx.workspace)).toHaveLength(1);
    expect(await approvalEsignFields({ workspace: fx.workspace, agentId: "default", approvalId: twice.approvalRequestId, decision: "DENY",
      reason: REASON, reviewer: { userId: fx.approver.userId, username: "approver", authentication: "authenticated" } })).toEqual({});
    await expect(approvalEsignFields({ workspace: fx.workspace, agentId: "default", approvalId: twice.approvalRequestId, sign: "approval",
      decision: "APPROVE_EXECUTE", reason: REASON, reviewer: { userId: fx.second.userId, username: "second", authentication: "authenticated" } }))
      .rejects.toThrow("--sign needs --session-token-file and --expect-request-digest");
  });
});

describe("files", () => {
  test("a signed file verifies; a changed file has no valid signature and is missing when required", async () => {
    const file = join(fx.root, "report.txt");
    writeFileSync(file, "validated content\n");
    const bytes = readFileSync(file);
    const signed = await makeEsignature({ workspace: fx.workspace, sessionTokenFile: fx.approver.tokenFile, meaning: "review",
      record: { kind: "record-digest", fileName: "report.txt", sizeBytes: bytes.length, sha256: sha256Hex(bytes), label: "" },
      request: null, requirement: null, selector: "record-digest", io: scriptedIo([APPROVER_PASSWORD]) });
    expect(esignReport([checkFileSignatures(fx.workspace, file)]).exitCode).toBe(0);
    expect(checkFileSignatures(fx.workspace, file).signatures.map(row => row.signatureId)).toEqual([signed.record.signatureId]);
    await installPolicy(fx, [{ select: "record-digest" }]);
    writeFileSync(file, "changed content\n");
    const changed = checkFileSignatures(fx.workspace, file);
    expect(changed.signatures).toEqual([]);
    expect(esignReport([changed]).exitCode).toBe(3);
  });
});

describe("validation packages", () => {
  test("a signed package verifies only against its own digests; a changed field is invalid", async () => {
    const built = await buildValidationPackage({ workspace: fx.workspace, agentId: "default", since: 0, now: Date.now(), type: "annex-iv" });
    const verified = verifyValidationPackage(readValidationFile(built.packagePath), workspaceSelfTrust(fx.workspace));
    if (!verified.ok) throw new Error(verified.reason);
    const body = verified.body;
    const record = { kind: "validation-package" as const, agentId: body.agentId, type: body.type, packageDigestSha256: body.packageDigestSha256,
      binderSha256: body.binderSha256, workspaceSignerId: body.workspaceSignerId };
    await makeEsignature({ workspace: fx.workspace, sessionTokenFile: fx.approver.tokenFile, meaning: "approval", record, request: null,
      requirement: null, selector: "validation-package", io: scriptedIo([APPROVER_PASSWORD]) });
    expect(esignReport([checkPackageSignatures(fx.workspace, body)]).exitCode).toBe(0);
    const other = checkPackageSignatures(fx.workspace, { ...body, binderSha256: "f".repeat(64) });
    expect(other.signatures[0]!.reasons).toEqual(["record-source"]);
    expect(esignReport([other]).exitCode).toBe(1);
    const { packageEsignReport } = await import("../../src/esign/esignPackageReport.js");
    expect(packageEsignReport(fx.workspace, body)?.lines[0]).toBe("Electronic signatures over this package: not-required");
    const changed = packageEsignReport(fx.workspace, { ...body, binderSha256: "f".repeat(64) });
    expect(changed?.lines).toContain("  invalid: record-source");
    await installPolicy(fx, [{ select: "validation-package" }]);
    expect(packageEsignReport(fx.workspace, { ...body, packageDigestSha256: "e".repeat(64) })?.lines)
      .toContain("  A signature is required by the esign policy and none is valid (esign-required-missing).");
    const all = checkAllSignatures(fx.workspace, { agentId: "default", requests: [] });
    expect(all.records.map(entry => [entry.record.kind, entry.status])).toEqual([["validation-package", "not-required"]]);
  });
});

describe("the statement shows the reason and the call arguments (review M3-3, statement version 2)", () => {
  test("a version 2 signature shows the reason text, verifies against the decision's reason, and a changed reason fails", async () => {
    // MUTATION: verify every signature under version 1 and this version 2 signature fails its statement check.
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH", meanings: ["approval"] }]);
    const request = createRequest(fx, { initiator: fx.owner.userId });
    const io = scriptedIo([APPROVER_PASSWORD]);
    const esign = await makeEsignature({ workspace: fx.workspace, sessionTokenFile: fx.approver.tokenFile, meaning: "approval",
      record: approvalDecisionRecord(request, "APPROVE_EXECUTE", "Checked the diff against ticket 42"), request, requirement: request.esignRequirement ?? null,
      selector: null, reason: "Checked the diff against ticket 42", io });
    expect(esign.record.statementVersion).toBe(2);
    expect(io.shown.join("\n")).toContain("  reason: Checked the diff against ticket 42");
    expect(io.shown.join("\n")).toContain("  call arguments: not kept with this request; they are bound only by the request binding digest");
    approve(request, esign, "approver", { reason: "Checked the diff against ticket 42" });
    expect(esignReport([checkApprovalSignatures(fx.workspace, "default", request.approvalRequestId)]).exitCode).toBe(0);
    // The same record checked against another reason does not reproduce the statement the person read.
    const other = signingStatement({ record: esign.record.record, meaning: esign.record.meaning, printedName: esign.record.signer.printedName,
      username: esign.record.signer.username, request, version: 2, reason: "Something else" });
    expect(sha256Hex(other)).not.toBe(esign.record.statementSha256);
  });

  test("a signature made without the reason at hand is version 1 and still verifies under the version 1 rule", async () => {
    await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH", meanings: ["approval"] }]);
    const request = createRequest(fx, { initiator: fx.owner.userId });
    const esign = await sign(request);
    expect(esign.record.statementVersion).toBeUndefined();
    approve(request, esign);
    expect(esignReport([checkApprovalSignatures(fx.workspace, "default", request.approvalRequestId)]).exitCode).toBe(0);
  });

  test("nested call arguments are shown in full as canonical JSON on one line, and long ones are truncated with the digest of the whole", () => {
    const meaning = { id: "approval", label: "Approval" };
    const base = createRequest(fx);
    const record = approvalDecisionRecord(base, "APPROVE_EXECUTE", "ok");
    const nested = { ...base, authorizationIntent: { tool: "fs.write", args: { path: "a.txt", content: "line one\nSigner: Mallory (mallory)" } } } as ApprovalRequestRecord;
    const statement = signingStatement({ record, meaning, printedName: "Ada", username: "ada", request: nested, version: 2, reason: "ok\nMeaning: forged" });
    const canonical = '{"args":{"content":"line one\\nSigner: Mallory (mallory)","path":"a.txt"},"tool":"fs.write"}';
    expect(statement).toContain(`  call arguments (canonical JSON): ${JSON.stringify(canonical).slice(1, -1)}`);
    expect(statement).toContain("  reason: ok\\nMeaning: forged");
    // No value can start a line of its own: the only Signer and Meaning lines are the statement's.
    expect(statement.split("\n").filter(line => line.startsWith("Signer:") || line.startsWith("Meaning:"))).toEqual(["Meaning: Approval (approval)", "Signer: Ada (ada)"]);
    const big = { ...base, authorizationIntent: { content: "x".repeat(5_000) } } as ApprovalRequestRecord;
    const long = signingStatement({ record, meaning, printedName: "Ada", username: "ada", request: big, version: 2, reason: "ok" });
    const full = JSON.stringify({ content: "x".repeat(5_000) });
    expect(long).toContain(`  call arguments (canonical JSON, the first 4000 of ${full.length} characters): `);
    expect(long).toContain(`  [arguments truncated here; sha256 of the full canonical arguments: ${sha256Hex(full)}]`);
    // Version 1 is unchanged: the reason digest only.
    expect(signingStatement({ record, meaning, printedName: "Ada", username: "ada", request: base })).toContain(`  decision: APPROVE_EXECUTE; mode: EXECUTE; reason digest: ${record.reasonSha256}`);
  });
});
