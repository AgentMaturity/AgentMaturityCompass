import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { answerLockRoute, lockedAnswer } from "../../src/auth/lock.js";
import { issueSessionToken, issueSessionTokenAsync, ofThisFolder, parseCookieHeader, sessionCookie, verifySessionToken } from "../../src/auth/sessionTokens.js";
import { countSignIns, endOlderSignIns, endThisComputerSessions, lockedNow, lockSignIn, manageSignIns, matchingSessions, noteHere, openSignIn,
  publishWithRetirement, revokeSessionByToken, revokeUserSessions, sessionsDir, SIGN_IN_LOCKED, type SessionStoreRecord } from "../../src/auth/sessionRecords.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { at, leave, PERSON } from "../settings/home.js";
import { ownWorkspace } from "../settings/workspace.js";

const auth = vi.hoisted(() => ({ check: vi.fn(), password: vi.fn(), audit: vi.fn() }));
vi.mock("../../src/auth/authApi.js", async original => ({
  ...await original<typeof import("../../src/auth/authApi.js")>(), verifyTrackedSessionToken: auth.check, signInFrom: (_: string, cookie: string) => cookie, authenticateUser: auth.password
}));
vi.mock("../../src/studio/studioAudit.js", () => ({ writeStudioAuditEventAsync: auth.audit }));
ownWorkspace();
const person = { userId: PERSON, username: "Kim", roles: ["VIEWER" as const] };
function windowRecord(sessionId: string, extra: Partial<SessionStoreRecord> = {}) {
  const workspace = at.project, { token, payload } = issueSessionToken({ workspace, ...person });
  const record: SessionStoreRecord = { ...payload, sessionId, revoked: false, tokenSha256: sha256Hex(token), seenAs: { browser: "Browser", system: "a phone" }, ...extra };
  mkdirSync(sessionsDir(workspace), { recursive: true });
  writeFileSync(join(sessionsDir(workspace), sessionId + ".json"), JSON.stringify(record));
  return { token, workspace, payload };
}

test("folder cookies survive path normalization, preserve equals signs and reject invalid or expired sessions", async () => {
  const workspace = at.project;
  const { token, payload } = await issueSessionTokenAsync({ ...person, workspace, ttlMs: 1000, scope: "user_password", passwordChangedTs: 10,
    ownerGeneration: "e".repeat(32), authSource: "WORKSPACE_ROUTER", authentication: "password",
    parentSession: { id: "ses_" + "a".repeat(32), digest: "a".repeat(64) } });
  expect(verifySessionToken({ token, workspace })).toEqual({ ok: true, payload });
  expect(payload.expiresTs - payload.issuedTs).toBe(300000);
  expect(sessionCookie(join(workspace, "not-made"))).not.toBe(sessionCookie(workspace));
  expect(parseCookieHeader("a=x; name=a%20b==", "name")).toBe("a b==");
  expect(parseCookieHeader(undefined, "name")).toBeNull();
  expect(parseCookieHeader("a=x", "name")).toBeNull();
  expect(verifySessionToken({ workspace, token: "bad" }).error).toContain("format");
  expect(verifySessionToken({ workspace, token: "bad.bad" }).payload).toBeNull();
  expect(verifySessionToken({ workspace, token: token.split(".")[0] + ".AA" }).error).toContain("signature");
  vi.spyOn(Date, "now").mockReturnValue(payload.expiresTs + 1);
  expect(verifySessionToken({ token, workspace }).error).toBe("session expired");
  expect(ofThisFolder(workspace, token)).toBe(true);
});

test("a locked window stays locked on activity and ending others leaves this window open", () => {
  const me = windowRecord("main", { here: true });
  const { workspace, token } = me;
  windowRecord("desk", { seenAs: { browser: "Browser", system: "desktop" } });
  windowRecord("local", { thisComputer: true });
  endThisComputerSessions(workspace);
  expect(countSignIns(workspace, PERSON)).toBe(2);
  const read = () => matchingSessions(me, me.payload)[0]!.record;
  expect(noteHere(me)).toBe(true);
  expect(lockSignIn(me)).toBe(true);
  expect(noteHere(me)).toBe(false);
  expect(lockedNow(read())).toBe(true);
  expect(openSignIn(me)).toBe(true);
  expect(lockedNow(read())).toBe(false);
  leave({ "privacy.lock-after": "5" });
  expect(lockedNow({ ...read(), hereTs: 0, issuedTs: Date.now() - 301000 })).toBe(true);
  expect(manageSignIns(workspace, token, true)?.body).toMatchObject([{ here: true, place: "on a phone" }, { here: false, place: "on another computer" }]);
  expect(manageSignIns(workspace, token, false)?.status).toBe(401);
  expect(manageSignIns(workspace, token, true, '{"id":"bad"}')?.status).toBe(400);
  expect(manageSignIns(workspace, token, true, JSON.stringify({ id: "a".repeat(64) }))?.status).toBe(404);
  expect(manageSignIns(workspace, token, true, '{"everywhere":true}')?.body).toEqual({ ok: true, ended: 1 });
  revokeSessionByToken(me);
  expect(countSignIns(workspace, PERSON)).toBe(0);
});

test("failed activation restores the previous sign-in and a successful retry retires it", () => {
  const old = windowRecord("old"), next = windowRecord("new", { pendingLogin: true, revoked: true });
  const publish = (activate: () => void) => publishWithRetirement(next, old.token, () => {}, () => "ok", activate);
  expect(() => publish(() => { throw new Error("closed"); })).toThrow(/activated/);
  expect(manageSignIns(at.project, old.token, true)?.status).toBe(200);
  expect(publish(() => {})).toBe("ok");
  expect(manageSignIns(at.project, old.token, true)?.status).toBe(401);
  revokeUserSessions(at.project, PERSON);
  expect(countSignIns(at.project, PERSON)).toBe(0);
});

test("only the same account can unlock a window, with throttling and a fresh origin check", async () => {
  const me = windowRecord("main"), origin = "https://studio.invalid";
  const answer = vi.fn(), closeNews = vi.fn(), setHeader = vi.fn(), throttle = { check: vi.fn(() => ({ allowed: true })), fail: vi.fn(), succeed: vi.fn() };
  const send = async (path: string, body = "{}", from = origin) => {
    const request = { workspace: at.project, req: { method: "POST", headers: { cookie: me.token, origin: from } }, res: { setHeader },
      origins: [origin], pathname: "/auth/" + path, throttle, read: async () => body, answer, trustForwarded: false, closeNews } as unknown as Parameters<typeof answerLockRoute>[0];
    await answerLockRoute(request);
    return answer.mock.calls.at(-1)?.[0];
  };
  auth.check.mockReturnValue({ ok: true, payload: me.payload, authSource: "LOCAL_USER" });
  expect(await send("lock", "{}", "https://elsewhere.invalid")).toBe(403);
  expect(await send("here")).toBe(200);
  expect(await send("lock")).toBe(200);
  expect(closeNews).toHaveBeenCalledOnce();
  auth.check.mockReturnValue({ ok: false, payload: me.payload, error: SIGN_IN_LOCKED });
  const req = { headers: { cookie: me.token } } as Parameters<typeof lockedAnswer>[1];
  expect(await lockedAnswer(at.project, req, "/health")).toBeNull();
  expect(await lockedAnswer(at.project, req, "/api/v1/chats")).toMatchObject({ code: "LOCKED", username: "Kim" });
  expect(await send("unlock", "{")).toBe(400);
  const body = '{"password":"typed"}';
  const wait = { allowed: false, firstRefusal: true, retryAfterSeconds: 40 };
  throttle.check.mockReturnValueOnce(wait);
  expect(await send("unlock", body)).toBe(429);
  expect(setHeader).toHaveBeenCalledWith("retry-after", "40");
  auth.password.mockReturnValueOnce({ ok: true, user: { userId: "different" } }).mockReturnValueOnce({ ok: true, user: person });
  expect(await send("unlock", body)).toBe(403);
  expect(await send("unlock", body)).toBe(200);
  expect(lockedNow(matchingSessions(me, me.payload)[0]!.record)).toBe(false);
});

test("a shorter password limit ends older owner and member sessions and keeps link and operator sessions", () => {
  const issuedTs = Date.now() - 170 * 3600000;
  windowRecord("owner", { issuedTs, roles: ["OWNER"] });
  windowRecord("member", { issuedTs });
  windowRecord("link", { issuedTs, thisComputer: true });
  windowRecord("operator", { issuedTs, authSource: "WORKSPACE_ROUTER" });
  windowRecord("recent");
  endOlderSignIns(at.project, 168);
  for (const name of ["owner", "member", "link", "operator", "recent"]) {
    const record = JSON.parse(readFileSync(join(sessionsDir(at.project), name + ".json"), "utf8")) as SessionStoreRecord;
    expect(record.revoked, name).toBe(["owner", "member"].includes(name));
  }
});
