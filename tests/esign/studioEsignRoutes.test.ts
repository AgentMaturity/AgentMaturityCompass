import type { IncomingMessage, ServerResponse } from "node:http";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { approvalCallField } from "../../src/evidence/sessionAudit.js";
import { SessionService } from "../../src/session/sessionService.js";
import { listApprovalDecisions, loadApprovalRequestRecord } from "../../src/approvals/approvalChainStore.js";
import { cancelApprovalInStudio, observeApprovalStatusInStudio, studioApprovalDecisionInputSchema, studioDecisionReason }
  from "../../src/approvals/approvalStudioService.js";
import type { ApprovalRequestRecord } from "../../src/approvals/approvalSchemas.js";
import type { UserRole } from "../../src/auth/roles.js";
import { listEsignatureIds } from "../../src/esign/esignLedger.js";
import { approvalDecisionRecord } from "../../src/esign/esignRecord.js";
import { draftEsignature } from "../../src/esign/esignSign.js";
import { checkAllSignatures, checkApprovalSignatures, esignReport } from "../../src/esign/esignVerify.js";
import { openLedger } from "../../src/ledger/ledger.js";
import type { ManagedState } from "../../src/managed/managedPolicy.js";
import { handleStudioEsignRoutes } from "../../src/studio/studioEsignRoutes.js";
import { createLoginThrottle, createSigningThrottle, type SigningThrottle } from "../../src/studio/loginThrottle.js";
import { activeUserRecord, createSession } from "../../src/auth/authApi.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { APPROVER_PASSWORD, bindingOf, createRequest, installPolicy, makeFixture, SECOND_PASSWORD, type EsignFixture } from "./esignHarness.js";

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
const ledgerFault = vi.hoisted(() => ({ on: false }));
vi.mock("../../src/esign/esignLedger.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/esign/esignLedger.js")>();
  return { ...original, appendEsignatureRow: (...args: Parameters<typeof original.appendEsignatureRow>) => {
    if (ledgerFault.on) throw new Error("disk full");
    return original.appendEsignatureRow(...args);
  } };
});

let fx: EsignFixture;
beforeEach(() => { operator.ok = true; managed.state = null; ledgerFault.on = false; fx = makeFixture({ approverFullName: "Ada Approver" }); });
afterEach(() => { fx.cleanup(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

type Who = "approver" | "second" | "owner";
interface Answer { status: number; body: Record<string, unknown>; headers: Record<string, string> }
interface Call {
  who?: Who; method?: "GET" | "POST"; path: string; query?: Record<string, string>; body?: unknown;
  auth?: { isAdmin?: boolean; agentId?: string | null; source?: "LOCAL_USER" | "WORKSPACE_ROUTER" };
  transport?: { local?: string; client?: string; https?: boolean; trustForwarded?: boolean; addressTrusted?: boolean };
  throttle?: SigningThrottle;
  /** Another session cookie of the same user. */
  token?: string;
}
const answers: Answer[] = [];

/** Drives the route module the way studioServer does, with the session cookie of a real tracked session. */
async function call(input: Call): Promise<Answer & { handled: boolean }> {
  const who = fx[input.who ?? "approver"];
  const roles: UserRole[] = input.who === "owner" ? ["OWNER"] : ["APPROVER"];
  const answer: Answer = { status: 0, body: {}, headers: {} };
  const transport = input.transport ?? {};
  const req = {
    headers: { cookie: `amc_session=${input.token ?? who.token}`, ...(transport.https ? { "x-forwarded-proto": "https" } : {}) },
    socket: { localAddress: transport.local ?? "127.0.0.1" }, method: input.method ?? "POST", url: input.path
  } as unknown as IncomingMessage;
  const res = { setHeader: (name: string, value: string) => { answer.headers[name.toLowerCase()] = value; } } as unknown as ServerResponse;
  const auth = { isAdmin: input.auth?.isAdmin ?? false, agentId: input.auth?.agentId ?? null, scopes: new Set<string>(), roles: new Set(roles),
    username: input.auth?.isAdmin ? null : who.username, userId: input.auth?.isAdmin ? null : who.userId, nativeCsrfToken: null,
    sessionAuthSource: input.auth?.isAdmin ? undefined : input.auth?.source ?? "LOCAL_USER" };
  const handled = await handleStudioEsignRoutes({
    req, res, pathname: input.path, method: input.method ?? "POST", query: new URLSearchParams(input.query ?? {}), workspace: fx.workspace, auth,
    requireRouteRoles: allowed => auth.isAdmin || allowed.some(role => auth.roles.has(role)),
    readBody: async () => input.body === undefined ? "" : typeof input.body === "string" ? input.body : JSON.stringify(input.body),
    json: (_res, status, payload) => { answer.status = status; answer.body = payload as Record<string, unknown>; },
    pickAgentApproval: () => ({ agentId: "default" }), onDecided: () => undefined, signingThrottle: input.throttle ?? throttle,
    clientIp: transport.client ?? "127.0.0.1", addressTrusted: transport.addressTrusted ?? true, trustForwarded: transport.trustForwarded ?? false
  });
  answers.push(answer);
  return { ...answer, handled };
}

let throttle: SigningThrottle;
beforeEach(() => { throttle = createSigningThrottle(); answers.length = 0; });

const statementPath = (request: ApprovalRequestRecord) => `/api/approvals/default/${request.approvalRequestId}/signing-statement`;
const decidePath = (request: ApprovalRequestRecord) => `/approvals/requests/${request.approvalRequestId}/decide`;

describe("browser decisions on recorded calls", () => {
  test.each([
    ["whole", "echo hello", true],
    ["cut", "echo " + "a".repeat(5000), false],
    ["withheld", "echo AKIA" + "A".repeat(16), false],
    ["mismatched", "echo changed", false],
    ["unrecorded", null, undefined]
  ] as const)("a %s call", async (kind, command, approveHere) => {
    const { workspace } = fx;
    const intentId = "appr-1", toolName = "bash", agentId = "default";
    const rawArguments = JSON.stringify({ command });
    if (command !== null) {
      const session = new SessionService(workspace);
      session.open({ agentId, harnessVersion: "test", compositionDigest: sha256Hex("c"), policyDigest: sha256Hex("p") });
      session.startTurn({ trigger: "user" });
      session.startStep();
      session.recordToolCall({ toolCallId: "call-1", toolName, args: rawArguments, dispatch: "native", parentToken: null });
      session.recordApproval({ phase: "request", approvalId: intentId, toolCallId: "call-1", toolName, actionClass: "WRITE_LOW", question: "Run?" });
      session.disposeWithoutClosing();
    }
    const { approval } = createApprovalForIntent({ workspace, agentId, intentId, toolName,
      actionClass: "WRITE_LOW", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high",
      intentPayload: { toolName, rawArguments: kind === "mismatched" ? "{}" : rawArguments } });
    const ref = { workspace, agentId, approvalRequestId: approval.approvalId };
    const request = loadApprovalRequestRecord({ ...ref, requireValidSignature: true });
    const { call: preview } = approvalCallField(workspace, request, "PENDING", {
      isAdmin: false, userId: fx.approver.userId, roles: ["APPROVER"] });
    expect(preview).toBeDefined();
    expect(preview?.approveHere).toBe(approveHere);
    const path = decidePath(request);
    if (approveHere !== false) {
      expect((await call({ path, body: { decision: "APPROVE_EXECUTE" } })).status).toBe(200);
      return;
    }
    for (const decision of ["APPROVE_EXECUTE", "APPROVE_SIMULATE"]) {
      const result = await call({ path, body: { decision, ...(decision === "APPROVE_SIMULATE" ? { expectedRequestDigestSha256: bindingOf(request) } : {}) } });
      expect(result.status).toBe(409);
      expect(result.body).toMatchObject({ code: "APPROVAL_CALL_INCOMPLETE", error: expect.stringContaining(`amc approvals show ${approval.approvalId} --agent default`) });
    }
    expect(listApprovalDecisions(ref)).toHaveLength(0);
    expect((await call({ path, body: { decision: "DENY" } })).status).toBe(200);
  });
});

async function statementOf(request: ApprovalRequestRecord, who: Who = "approver", meaning = "approval"): Promise<string> {
  const got = await call({ who, method: "GET", path: statementPath(request), query: { decision: "APPROVE_EXECUTE", meaning } });
  expect(got.status).toBe(200);
  return got.body.statementSha256 as string;
}

async function signedDecide(request: ApprovalRequestRecord, opts: { who?: Who; password?: string; statementSha256?: string; extra?: Partial<Call> } = {}) {
  const who = opts.who ?? "approver";
  const statementSha256 = opts.statementSha256 ?? await statementOf(request, who);
  return call({ who, path: decidePath(request), ...opts.extra, body: { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: bindingOf(request),
    esign: { meaning: "approval", statementSha256, password: opts.password ?? (who === "second" ? SECOND_PASSWORD : APPROVER_PASSWORD) } } });
}

const decisionsOf = (request: ApprovalRequestRecord) => listApprovalDecisions({ workspace: fx.workspace, agentId: "default",
  approvalRequestId: request.approvalRequestId, includeUncounted: true });
function auditTypes(): string[] {
  const ledger = openLedger(fx.workspace, { readonly: true });
  try {
    return (ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type = 'audit'").pluck().all() as string[])
      .map(row => (JSON.parse(row) as { auditType?: string }).auditType ?? "");
  } finally { ledger.close(); }
}
function reauthAttempts(): number[] {
  const ledger = openLedger(fx.workspace, { readonly: true });
  try {
    return (ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type = 'audit'").pluck().all() as string[])
      .map(row => JSON.parse(row) as { auditType?: string; attempt?: number }).filter(row => row.auditType === "ESIGN_REAUTH_FAILED").map(row => row.attempt!);
  } finally { ledger.close(); }
}
/** A second signed-in session of the approver. */
function otherSession(): string {
  return createSession({ workspace: fx.workspace, user: activeUserRecord(fx.workspace, fx.approver.userId)! }).token;
}
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

async function requiredRequest(opts: { initiator?: string; requiredApprovals?: number; rules?: unknown[] } = {}) {
  await installPolicy(fx, opts.rules ?? [{ select: "approval:class:WRITE_HIGH" }]);
  return createRequest(fx, { requiredApprovals: opts.requiredApprovals ?? 2, ...(opts.initiator === undefined ? {} : { initiator: opts.initiator }) });
}

describe("signing statement", () => {
  test("is the same text and digest the CLI computes", async () => {
    const request = await requiredRequest();
    const got = await call({ method: "GET", path: statementPath(request), query: { decision: "APPROVE_EXECUTE", meaning: "approval" } });
    const cli = draftEsignature({ workspace: fx.workspace, principal: { userId: fx.approver.userId, username: "approver", roles: ["APPROVER"] },
      meaning: "approval", record: approvalDecisionRecord(request, "APPROVE_EXECUTE", studioDecisionReason("APPROVE_EXECUTE", undefined)),
      request, requirement: request.esignRequirement!, selector: null, reason: studioDecisionReason("APPROVE_EXECUTE", undefined) });
    expect(got.status).toBe(200);
    expect(got.body.statement).toBe(cli.statement);
    // Review M3-3: the person reads the reason itself, not only its digest.
    expect(got.body.statement).toContain(`  reason: ${studioDecisionReason("APPROVE_EXECUTE", undefined)}`);
    expect(got.body.statementSha256).toBe(sha256Hex(cli.statement));
    expect(got.body.statement).toContain("Signer: Ada Approver (approver)");
    expect(got.headers["cache-control"]).toBe("no-store");
  });

  test("is refused for the admin token, a host-router session and an agent lease", async () => {
    const request = await requiredRequest();
    const base = { method: "GET" as const, path: statementPath(request), query: { meaning: "approval" } };
    expect(await call({ ...base, auth: { isAdmin: true } })).toMatchObject({
      status: 403, body: { code: "ADMIN_TOKEN_REFUSED" }
    });
    const router = await call({ ...base, auth: { source: "WORKSPACE_ROUTER" } });
    expect(router.status).toBe(403);
    expect(router.body.code).toBeUndefined();
    expect((await call({ ...base, auth: { agentId: "default" } })).status).toBe(403);
  });

  test("a meaning or role the rule does not allow, or an invalid policy, gives 409", async () => {
    const request = await requiredRequest({ rules: [{ select: "approval:class:WRITE_HIGH", meanings: ["review"], roles: ["OWNER"] }] });
    const meaning = await call({ who: "owner", method: "GET", path: statementPath(request), query: { meaning: "approval" } });
    expect(meaning.status).toBe(409);
    expect(meaning.body.error).toContain("is not allowed here");
    const role = await call({ method: "GET", path: statementPath(request), query: { meaning: "review" } });
    expect(role.status).toBe(409);
    expect(role.body.error).toContain("needs one of the roles OWNER");
    const policyFile = join(fx.workspace, ".amc", "esign-policy.yaml");
    writeFileSync(policyFile, `${readFileSync(policyFile, "utf8")}# edited\n`);
    expect((await call({ who: "owner", method: "GET", path: statementPath(request), query: { meaning: "review" } })).status).toBe(409);
    expect((await call({ method: "GET", path: statementPath(request), query: {} })).status).toBe(400);
  });
});

describe("decide with esign", () => {
  test("the admin token is refused and nothing is written", async () => {
    const request = await requiredRequest();
    const statementSha256 = await statementOf(request);
    const got = await signedDecide(request, { statementSha256, extra: { auth: { isAdmin: true } } });
    expect(got.status).toBe(403);
    expect(decisionsOf(request)).toEqual([]);
    expect(listEsignatureIds(fx.workspace)).toEqual([]);
  });

  test("no expectedRequestDigestSha256 gives 400; a username in the body is refused as an unknown field", async () => {
    const request = await requiredRequest();
    const statementSha256 = await statementOf(request);
    const esign = { meaning: "approval", statementSha256, password: APPROVER_PASSWORD };
    expect((await call({ path: decidePath(request), body: { decision: "APPROVE_EXECUTE", esign } })).status).toBe(400);
    expect((await call({ path: decidePath(request), body: { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: bindingOf(request),
      esign: { ...esign, username: "owner" } } })).status).toBe(400);
    expect((await call({ path: decidePath(request), body: "{not json" })).body).toEqual({ error: "invalid approval decision JSON", code: "APPROVAL_INVALID_JSON" });
    expect(decisionsOf(request)).toEqual([]);
  });

  test("a LAN client over plain HTTP gets 403; HTTPS from a trusted proxy is accepted", async () => {
    const request = await requiredRequest();
    const lan = { local: "10.0.0.1", client: "10.0.0.7" };
    const preview = await call({ method: "GET", path: statementPath(request), transport: lan, query: { meaning: "approval" } });
    expect(preview.status).toBe(403);
    expect(preview.body.statement).toBeUndefined();
    expect(preview.body.error).toContain("needs TLS");
    const plain = await signedDecide(request, { extra: { transport: lan } });
    expect(plain.status).toBe(403);
    expect(plain.body.error).toContain("needs TLS");
    expect((await signedDecide(request, { extra: { transport: { ...lan, https: true } } })).status).toBe(403);
    const proxied = await signedDecide(request, { extra: { transport: { ...lan, https: true, trustForwarded: true } } });
    expect(proxied.status).toBe(200);
    expect(decisionsOf(request)).toHaveLength(1);
  });

  test("a statement digest mismatch gives 409 with no password check, no throttle count and no row", async () => {
    const request = await requiredRequest();
    const spy = { fail: vi.fn(), check: vi.fn(throttle.check), succeed: vi.fn() };
    const got = await signedDecide(request, { statementSha256: "0".repeat(64), password: "wrong-password-xyz", extra: { throttle: spy } });
    expect(got.status).toBe(409);
    expect(got.body.error).toContain("statement changed");
    expect([spy.check.mock.calls.length, spy.fail.mock.calls.length]).toEqual([0, 0]);
    expect(auditTypes().filter(type => type === "ESIGN_REAUTH_FAILED" || type === "ESIGNATURE")).toEqual([]);
    expect(decisionsOf(request)).toEqual([]);
  });

  test("a wrong password is 403 and writes ESIGN_REAUTH_FAILED with its real attempt number; five in one session give 429 there", async () => {
    // MUTATION: key the session window on the user alone and the second session below is refused too.
    const request = await requiredRequest();
    const statementSha256 = await statementOf(request);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect((await signedDecide(request, { statementSha256, password: "wrong-password-xyz" })).status).toBe(403);
    }
    expect(reauthAttempts()).toEqual([1, 2, 3, 4, 5]);
    const refused = await signedDecide(request, { statementSha256, password: APPROVER_PASSWORD });
    expect(refused.status).toBe(429);
    expect(refused.body.error).toBe("too many failed signing attempts in this session. Nothing was signed.");
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect(decisionsOf(request)).toEqual([]);
    expect(listEsignatureIds(fx.workspace)).toEqual([]);
    // Another session of the same user is not this session's window; it signs, and the record counts the real failures.
    const other = otherSession();
    const signed = await signedDecide(request, { statementSha256, extra: { token: other } });
    expect(signed.status).toBe(200);
    expect(decisionsOf(request)[0]!.esign!.record.reauth.failedAttempts).toBe(5);
  });

  test("signing failures still cap guesses per user across sessions, on a counter of their own", async () => {
    const request = await requiredRequest();
    const statementSha256 = await statementOf(request);
    for (let attempt = 1; attempt <= 5; attempt += 1) expect((await signedDecide(request, { statementSha256, password: "wrong-password-xyz" })).status).toBe(403);
    const other = otherSession();
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect((await signedDecide(request, { statementSha256, password: "wrong-password-xyz", extra: { token: other } })).status).toBe(403);
    }
    const third = otherSession();
    const refused = await signedDecide(request, { statementSha256, password: APPROVER_PASSWORD, extra: { token: third } });
    expect(refused.status).toBe(429);
    expect(refused.body.error).toBe("too many failed signing attempts for this account. Nothing was signed.");
  });

  test("failed logins from any loopback or LAN address do not block signing in a session already signed in", async () => {
    // MUTATION: route signing through the login throttle again and this is refused 429.
    const request = await requiredRequest();
    const login = createLoginThrottle();
    for (const address of ["127.0.0.1", "::1", "192.168.1.20"]) for (let attempt = 0; attempt < 30; attempt += 1) login.fail("approver", address, true);
    expect(login.check("approver", "::1", true).allowed).toBe(false);
    const got = await signedDecide(request);
    expect(got.status).toBe(200);
    expect(decisionsOf(request)[0]!.esign!.record.reauth.failedAttempts).toBe(0);
  });

  test("the signed record counts this user's failures on this request since their last success there", async () => {
    // MUTATION: hard-code failedAttempts: 0 again and the record says 0 after two failures.
    const request = await requiredRequest();
    const statementSha256 = await statementOf(request);
    expect((await signedDecide(request, { statementSha256, password: "wrong-password-xyz" })).status).toBe(403);
    expect((await signedDecide(request, { statementSha256, password: "wrong-password-xyz" })).status).toBe(403);
    expect((await signedDecide(request, { statementSha256 })).status).toBe(200);
    expect(decisionsOf(request)[0]!.esign!.record.reauth.failedAttempts).toBe(2);
    expect(reauthAttempts()).toEqual([1, 2]);
    expect(esignReport([checkApprovalSignatures(fx.workspace, "default", request.approvalRequestId)]).exitCode).toBe(0);
  });

  test("the correct password records the decision with its signature, and esign verify reports it valid", async () => {
    const request = await requiredRequest();
    const got = await signedDecide(request);
    expect(got.status).toBe(200);
    const signature = got.body.signature as { signatureId: string; manifestation: string };
    expect(signature.manifestation).toContain("Signed by Ada Approver (approver)");
    const [decision] = decisionsOf(request);
    expect(decision!.esign!.record.reauth.operator).toEqual({ tty: false, channel: "studio", mode: expect.any(String) });
    expect(decision!.esign!.record.signatureId).toBe(signature.signatureId);
    expect(esignReport([checkApprovalSignatures(fx.workspace, "default", request.approvalRequestId)]).exitCode).toBe(0);
    const { Command } = await import("commander");
    const { registerEsignCommands } = await import("../../src/esign/esignCli.js");
    const program = new Command();
    registerEsignCommands(program);
    vi.spyOn(process, "cwd").mockReturnValue(fx.workspace);
    const printed: string[] = [];
    vi.spyOn(console, "log").mockImplementation((text: string) => { printed.push(text); });
    await program.parseAsync(["node", "amc", "esign", "verify", "--agent", "default", "--approval", request.approvalRequestId, "--json"]);
    expect(JSON.parse(printed.join("\n")) as { ok: boolean; exitCode: number }).toMatchObject({ ok: true, exitCode: 0 });
    expect(process.exitCode).toBe(0);
    process.exitCode = undefined;
  });

  test("the initiator and a repeat approver are refused before the password, with no signature row", async () => {
    const request = await requiredRequest({ initiator: fx.approver.userId });
    const spy = { fail: vi.fn(), check: vi.fn(throttle.check), succeed: vi.fn() };
    expect((await signedDecide(request, { extra: { throttle: spy } })).status).toBe(403);
    const twice = createRequest(fx, { requiredApprovals: 2, intentId: "twice" });
    expect((await signedDecide(twice, { who: "second" })).status).toBe(200);
    expect((await signedDecide(twice, { who: "second", extra: { throttle: spy } })).status).toBe(409);
    expect(spy.check.mock.calls.length).toBe(0);
    expect(listEsignatureIds(fx.workspace)).toHaveLength(1);
  });

  test("a refused organisation floor and AMC_NO_SIGN=1 refuse before the password", async () => {
    const request = await requiredRequest();
    const statementSha256 = await statementOf(request);
    const spy = { fail: vi.fn(), check: vi.fn(throttle.check), succeed: vi.fn() };
    managed.state = { state: "refused", reason: "bad signature" };
    expect((await signedDecide(request, { statementSha256, extra: { throttle: spy } })).status).toBe(409);
    managed.state = null;
    vi.stubEnv("AMC_NO_SIGN", "1");
    const noSign = await signedDecide(request, { statementSha256, extra: { throttle: spy } });
    expect(noSign.status).toBe(409);
    expect(noSign.body.error).toContain("unset AMC_NO_SIGN");
    expect(spy.check.mock.calls.length).toBe(0);
    expect(listEsignatureIds(fx.workspace)).toEqual([]);
  });

  test("an approval needing a signature sent without esign is 409 ESIGN_REQUIRED; one needing none behaves as before", async () => {
    const request = await requiredRequest();
    const unsigned = await call({ path: decidePath(request), body: { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: bindingOf(request) } });
    expect(unsigned.status).toBe(409);
    expect(unsigned.body.error).toMatch(/^ESIGN_REQUIRED:/);
    const plain = createRequest(fx, { actionClass: "WRITE_LOW", intentId: "plain" });
    expect(plain).not.toHaveProperty("esignRequirement");
    const ok = await call({ path: decidePath(plain), body: { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: bindingOf(plain) } });
    expect(ok.status).toBe(200);
    expect(ok.body).not.toHaveProperty("signature");
  });

  test("two signers racing for one remaining approval: one decision, the other row an orphan that counts toward nothing", async () => {
    const request = await requiredRequest({ requiredApprovals: 1 });
    const [a, b] = [await statementOf(request, "approver"), await statementOf(request, "second")];
    const results = await Promise.all([signedDecide(request, { statementSha256: a }), signedDecide(request, { who: "second", statementSha256: b })]);
    const statuses = results.map(result => result.status).sort();
    expect(statuses[0]).toBe(200);
    expect(decisionsOf(request).filter(row => row.decision !== "DENY")).toHaveLength(statuses.filter(status => status === 200).length);
    const all = checkAllSignatures(fx.workspace, { requests: [request] });
    expect(all.orphans.length + all.records.flatMap(record => record.signatures).length).toBe(listEsignatureIds(fx.workspace).length);
    expect(all.orphans.every(orphan => orphan.status === "orphan")).toBe(true);
  });
});

describe("the password never leaves the request", () => {
  test("not in audit rows, responses, console output, the 500 path or files; the body objects are blanked", async () => {
    const request = await requiredRequest();
    const printed: string[] = [];
    for (const method of ["log", "error", "warn", "info"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { printed.push(args.map(String).join(" ")); });
    }
    const parsedSpy = vi.spyOn(studioApprovalDecisionInputSchema, "safeParse");
    const rawSpy = vi.spyOn(JSON, "parse");
    // Wrong password, then a ledger fault after the password check (an unexpected error: the 500 path), then success.
    expect((await signedDecide(request, { password: "wrong-password-xyz" })).status).toBe(403);
    ledgerFault.on = true;
    const statementSha256 = await statementOf(request);
    const fault = await signedDecide(request, { statementSha256 }).catch((error: unknown) => error);
    expect(fault).toBeInstanceOf(Error);
    expect(String((fault as Error).stack)).not.toContain(APPROVER_PASSWORD);
    ledgerFault.on = false;
    expect((await signedDecide(request)).status).toBe(200);
    // Request bodies only (decision files parsed on the way also carry an `esign` key, holding the signature record).
    const bodies = rawSpy.mock.results.map(result => result.value as { esign?: Record<string, unknown> })
      .filter(value => typeof value?.esign === "object" && value.esign !== null && "statementSha256" in value.esign) as Array<{ esign: { password: string } }>;
    const parsed = parsedSpy.mock.results.map(result => result.value as { success: boolean; data?: { esign?: { password: string } } });
    expect(bodies.length).toBeGreaterThan(2);
    expect(bodies.map(body => body.esign.password)).toEqual(bodies.map(() => ""));
    expect(parsed.filter(result => result.data?.esign !== undefined).map(result => result.data!.esign!.password)).toEqual(bodies.map(() => ""));
    rawSpy.mockRestore();
    for (const secret of [APPROVER_PASSWORD, "wrong-password-xyz"]) {
      expect(answers.map(answer => JSON.stringify(answer)).filter(text => text.includes(secret))).toEqual([]);
      expect(printed.filter(text => text.includes(secret))).toEqual([]);
      expect(filesUnder(fx.root).filter(path => readFileSync(path).includes(secret))).toEqual([]);
    }
  });
});

describe("Studio approval service around signing", () => {
  test("status reads and cancellation keep working on a request that needs a signature; a cancelled request takes no decision", async () => {
    const request = await requiredRequest();
    const observed = await observeApprovalStatusInStudio({ workspace: fx.workspace, agentId: "default", approvalRequestId: request.approvalRequestId });
    expect(observed.status.status).toBe("PENDING");
    expect(observed).not.toHaveProperty("approvalEvent");
    const cancelled = await cancelApprovalInStudio({ workspace: fx.workspace, agentId: "default", approvalRequestId: request.approvalRequestId });
    expect(cancelled.request.status).toBe("CANCELLED");
    await expect(cancelApprovalInStudio({ workspace: fx.workspace, agentId: "default", approvalRequestId: request.approvalRequestId }))
      .rejects.toThrow("approval request is not pending: CANCELLED");
    const got = await signedDecide(request);
    expect(got.status).toBe(409);
    expect(listEsignatureIds(fx.workspace)).toEqual([]);
  });
});
