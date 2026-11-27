import { request as httpRequest } from "node:http";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { listApprovalDecisions } from "../../src/approvals/approvalChainStore.js";
import { checkApprovalSignatures, esignReport } from "../../src/esign/esignVerify.js";
import { NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { APPROVER_PASSWORD, bindingOf, createRequest, installPolicy, makeFixture, type EsignFixture } from "./esignHarness.js";

const operator = vi.hoisted(() => ({ ok: true }));
vi.mock("../../src/vault/operatorContext.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/vault/operatorContext.js")>(),
  interactiveOperator: () => operator.ok ? { ok: true } : { ok: false, reason: "no-tty" }
}));
const ledgerFault = vi.hoisted(() => ({ on: false }));
vi.mock("../../src/esign/esignLedger.js", async importOriginal => {
  const original = await importOriginal<typeof import("../../src/esign/esignLedger.js")>();
  return { ...original, appendEsignatureRow: (...args: Parameters<typeof original.appendEsignatureRow>) => {
    if (ledgerFault.on) throw new Error("disk full");
    return original.appendEsignatureRow(...args);
  } };
});

let fx: EsignFixture;
beforeEach(() => { operator.ok = true; ledgerFault.on = false; fx = makeFixture(); });
afterEach(() => { fx.cleanup(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

interface Reply { status: number; body: string; headers: Record<string, string | string[] | undefined> }
function send(port: number, path: string, opts: { method?: string; cookie?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> {
  const body = opts.body === undefined ? "" : JSON.stringify(opts.body);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: { connection: "close", "content-type": "application/json",
      "content-length": Buffer.byteLength(body), ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers } }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(Buffer.from(chunk)));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("Studio end to end: sign in, read the statement, sign the decision; signing and /auth/login throttle apart; the 500 path never logs the password", async () => {
  await installPolicy(fx, [{ select: "approval:class:WRITE_HIGH" }]);
  const request = createRequest(fx, { requiredApprovals: 2 });
  const other = createRequest(fx, { requiredApprovals: 2, intentId: "other" });
  const printed: string[] = [];
  for (const method of ["log", "error", "warn", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { printed.push(args.map(arg => arg instanceof Error ? `${arg.message}\n${arg.stack}` : String(arg)).join(" ")); });
  }
  const server = await startStudioApiServer({ workspace: fx.workspace, host: "127.0.0.1", port: 0, token: "admin-token-for-test" });
  const port = (server as unknown as { port: number }).port;
  const replies: Reply[] = [];
  const keep = (reply: Reply) => { replies.push(reply); return reply; };
  try {
    const login = keep(await send(port, "/auth/login", { method: "POST", body: { username: "approver", password: APPROVER_PASSWORD } }));
    expect(login.status).toBe(200);
    const cookie = String(([] as string[]).concat(login.headers["set-cookie"] ?? [])[0]).split(";")[0]!;
    const me = JSON.parse(keep(await send(port, "/auth/me", { cookie })).body) as { nativeCsrfToken: string };
    const origin = `http://127.0.0.1:${port}`;
    const mutation = { [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE, [NATIVE_CSRF_HEADER]: me.nativeCsrfToken, origin, host: `127.0.0.1:${port}` };
    const statementOf = async (target: typeof request) => (JSON.parse(keep(await send(port,
      `/api/approvals/default/${target.approvalRequestId}/signing-statement?meaning=approval`, { cookie })).body) as { statementSha256: string }).statementSha256;
    const statements = new Map([[request.approvalRequestId, await statementOf(request)], [other.approvalRequestId, await statementOf(other)]]);
    const decide = (password: string, target = request) => send(port, `/approvals/requests/${target.approvalRequestId}/decide`, { method: "POST", cookie,
      headers: mutation, body: { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: bindingOf(target),
        esign: { meaning: "approval", statementSha256: statements.get(target.approvalRequestId), password } } });

    // Review M3-1: ten failed logins from this machine lock /auth/login for the user, but not signing in this session.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(keep(await send(port, "/auth/login", { method: "POST", body: { username: "approver", password: "wrong-password-xyz" } })).status).toBe(401);
    }
    expect(keep(await send(port, "/auth/login", { method: "POST", body: { username: "approver", password: APPROVER_PASSWORD } })).status).toBe(429);

    ledgerFault.on = true;
    expect(keep(await decide(APPROVER_PASSWORD)).status).toBe(500);
    ledgerFault.on = false;
    const signed = keep(await decide(APPROVER_PASSWORD));
    expect(signed.status).toBe(200);
    expect((JSON.parse(signed.body) as { signature: { manifestation: string } }).signature.manifestation).toContain("Signed by approver (approver)");
    expect(esignReport([checkApprovalSignatures(fx.workspace, "default", request.approvalRequestId)]).exitCode).toBe(0);
    expect(listApprovalDecisions({ workspace: fx.workspace, agentId: "default", approvalRequestId: request.approvalRequestId })).toHaveLength(1);

    for (let attempt = 0; attempt < 5; attempt += 1) expect(keep(await decide("wrong-password-xyz", other)).status).toBe(403);
    const throttled = keep(await decide(APPROVER_PASSWORD, other));
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers["retry-after"])).toBeGreaterThan(0);
  } finally {
    await server.close();
  }
  expect(printed.some(text => text.includes("disk full"))).toBe(true);
  for (const secret of [APPROVER_PASSWORD, "wrong-password-xyz"]) {
    expect(printed.filter(text => text.includes(secret))).toEqual([]);
    expect(replies.filter(reply => reply.body.includes(secret))).toEqual([]);
  }
}, 120_000);
