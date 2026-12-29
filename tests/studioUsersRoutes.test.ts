import { fixtureLogin, nextFixtureCode, ownPasswordChosen } from "./helpers/ownerFactor.js";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { addUser, authenticateUser, initUsersConfig, listUsers, revokeUser, usersConfigPath, usersConfigSigPath } from "../src/auth/authApi.js";
import { setPasswordAsOwner } from "../src/auth/passwordFromOwner.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

/**
 * The console account routes /users/add, /users/revoke and /users/roles. LIVE-VAULT-16: the admin token (a bearer file
 * inside the workspace) cannot mint, revoke or promote an account; an OWNER session can. LIVE-VAULT-09: each change lands
 * in the human action log with the signed-in actor.
 */
const ADMIN = "users-routes-admin-token";
const OWNER_PASSWORD = "owner-route-pass-123";
const roots: string[] = [];
const servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.close();
  while (roots.length > 0) {
    const root = roots.pop()!;
    lockVault(root);
    rmSync(root, { recursive: true, force: true });
  }
});

async function studio() {
  const workspace = mkdtempSync(join(tmpdir(), "amc-users-routes-"));
  roots.push(workspace);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace, username: "owner", password: OWNER_PASSWORD });
  addUser({ workspace, username: "member", password: "member-route-pass-123", roles: ["VIEWER"] });
  const api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: ADMIN });
  servers.push(api);
  const post = async (path: string, body: unknown, headers: Record<string, string>) => {
    const response = await fetch(`${api.url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, unknown>, cookie: response.headers.get("set-cookie") };
  };
  const ownerLogin = await post("/auth/login", { username: "owner", password: OWNER_PASSWORD, ...fixtureLogin(workspace) }, {});
  expect(ownerLogin.status).toBe(200);
  const ownerCookie = (ownerLogin.cookie ?? "").split(";", 1)[0]!;
  const usersFiles = () => [readFileSync(usersConfigPath(workspace)), readFileSync(usersConfigSigPath(workspace))];
  const ownerCode = () => nextFixtureCode({ kind: "workspace", root: workspace, username: "owner", userId: listUsers(workspace).find((user) => user.username === "owner")!.userId });
  const me = async (cookie: string) => {
    const response = await fetch(`${api.url}/auth/me`, { headers: { cookie } });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { url: api.url, workspace, post, ownerCookie, ownerCode, me, usersFiles };
}

function humanLog(workspace: string, type: string): Array<{ payload: Record<string, unknown> }> {
  const file = join(workspace, ".amc", "studio", "audit", "human.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { type: string; payload: Record<string, unknown> })
    .filter((entry) => entry.type === type);
}
const userChanges = (workspace: string) => humanLog(workspace, "HUMAN_USER_CHANGE");

const REFUSAL = { error: "the admin token cannot change console accounts; sign in as an OWNER" };
const ROUTES: Array<[string, Record<string, unknown>]> = [
  ["/users/add", { username: "minted", password: "minted-route-pass-123", roles: ["OWNER"] }],
  ["/users/revoke", { username: "member" }],
  ["/users/roles", { username: "member", roles: ["OWNER"] }],
  ["/users/password", { username: "member", password: "member-new-pass-123", oneTimeCode: "000000" }]
];

describe("console account routes", () => {
  test.each(ROUTES)("%s refuses the admin token with 403 and leaves users.yaml unchanged (LIVE-VAULT-16)", async (path, body) => {
    const { post, usersFiles } = await studio();
    const before = usersFiles();
    const refused = await post(path, body, { "x-amc-admin-token": ADMIN });
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual(REFUSAL);
    expect(usersFiles()).toEqual(before);
  });

  test("the last active OWNER cannot revoke or demote themselves: 409 and users.yaml unchanged (LIVE-VAULT-17)", async () => {
    const { post, ownerCookie, usersFiles } = await studio();
    const before = usersFiles();
    for (const [path, body] of [["/users/revoke", { username: "owner" }], ["/users/roles", { username: "owner", roles: ["VIEWER"] }]] as const) {
      const refused = await post(path, body, { cookie: ownerCookie });
      expect(refused.status, path).toBe(409);
      expect(refused.body).toEqual({ error: "refused: this would leave no active OWNER" });
    }
    expect(usersFiles()).toEqual(before);
  });

  test("a new password under 12 characters is refused with 400 and users.yaml unchanged (LIVE-VAULT-13)", async () => {
    const { post, ownerCookie, usersFiles } = await studio();
    const before = usersFiles();
    const refused = await post("/users/add", { username: "shorty", password: "eleven-char", roles: ["VIEWER"] }, { cookie: ownerCookie });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({ error: "password must be at least 12 characters" });
    expect(usersFiles()).toEqual(before);
  });

  test("an OWNER session adds, re-roles and revokes accounts, and each change names the owner in the audit trail", async () => {
    const { workspace, post, ownerCookie } = await studio();
    const added = await post("/users/add", ROUTES[0]![1], { cookie: ownerCookie });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect((await post("/users/roles", { username: "member", roles: ["AUDITOR"] }, { cookie: ownerCookie })).status).toBe(200);
    expect((await post("/users/revoke", { username: "member" }, { cookie: ownerCookie })).status).toBe(200);
    const changes = userChanges(workspace);
    expect(changes.map((entry) => [entry.payload.action, entry.payload.username])).toEqual([["add", "minted"], ["roles", "member"], ["revoke", "member"]]);
    for (const entry of changes) expect(entry.payload.actor).toMatchObject({ kind: "session", username: "owner" });
    expect(JSON.stringify(changes)).not.toMatch(/passwordHash|minted-route-pass/);
  });
});

describe("an owner sets a new password for somebody else", () => {
  const NEW = "member-new-pass-123", memberNew = { username: "member", password: NEW };

  test("with a fresh code of their own: the old password and every sign-in end, the change names the owner, and the person reads who knows the password", async () => {
    const { url, workspace, post, ownerCookie, ownerCode, me } = await studio();
    const old = await post("/auth/login", { username: "member", password: "member-route-pass-123" }, {}), oldCookie = old.cookie!.split(";", 1)[0]!;
    const answer = await post("/users/password", { ...memberNew, oneTimeCode: ownerCode() }, { cookie: ownerCookie });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body.user).toMatchObject({ username: "member", roles: ["VIEWER"], status: "ACTIVE" });
    expect(answer.body.user).not.toHaveProperty("passwordHash");
    expect((await me(oldCookie)).status).toBe(401);
    expect((await post("/auth/login", { username: "member", password: "member-route-pass-123" }, {})).status).toBe(401);
    const member = await post("/auth/login", memberNew, {});
    expect(member.status).toBe(200);
    const first = member.cookie!.split(";", 1)[0]!;
    expect(await me(first)).toMatchObject({ status: 401, body: { code: "OWN_PASSWORD_FIRST", madeBy: "owner" } });
    expect((await me(await ownPasswordChosen(url, first, NEW, "member-own-pass-456"))).body.ownerNotices).toEqual([{ kind: "new-password", ts: expect.any(Number) as number, username: "member", by: "owner" }]);
    expect((await me(ownerCookie)).body).not.toHaveProperty("ownerNotices");
    expect(userChanges(workspace).slice(-2).map(({ payload }) => payload)).toMatchObject(["owner", "member"].map((username) => ({ action: "password", username: "member", actor: { kind: "session", username } })));
    expect(readFileSync(join(workspace, ".amc", "studio", "audit", "human.log"), "utf8")).not.toMatch(/member-(?:new|own)-pass/);
  });

  test("not without a fresh code of the owner: each wrong one is recorded, and after ten AMC takes none for a while", async () => {
    const { workspace, post, ownerCookie, ownerCode, usersFiles } = await studio(), before = usersFiles(), tries = () => humanLog(workspace, "HUMAN_PASSWORD_RESET").map((entry) => entry.payload);
    const send = (oneTimeCode: string) => post("/users/password", { ...memberNew, oneTimeCode }, { cookie: ownerCookie });
    const wrong = await send("not-a-code");
    expect([wrong.status, wrong.body]).toEqual([403, { error: "AMC did not accept that code. Wait a minute, then type the next one from your phone. Nothing changed." }]);
    expect(tries()).toEqual([{ username: "member", userId: expect.any(String) as string, way: "owner", stage: "refused", reason: "code of the owner refused", by: "owner" }]);
    for (let i = 0; i < 9; i++) expect((await send("not-a-code")).status).toBe(403);
    const right = ownerCode();
    for (let i = 0; i < 2; i++) expect(await send(right)).toMatchObject({ status: 429, body: { error: "Too many wrong tries. AMC takes the next one in 15 minutes. Nothing changed." } });
    expect(tries().filter((entry) => entry.reason === "too many wrong tries")).toHaveLength(1);
    expect(usersFiles()).toEqual(before);
    // The limit has a place of its own: the sign-in page still answers this person.
    expect((await post("/auth/login", { username: "owner", password: OWNER_PASSWORD }, {})).status).toBe(202);
  });

  test("says why not before it looks at the code, so the code still works afterwards", async () => {
    const { workspace, post, ownerCookie, ownerCode, usersFiles } = await studio();
    addUser({ workspace, username: "gone", password: "gone-route-pass-123", roles: ["VIEWER"] });
    revokeUser({ workspace, username: "gone" });
    const oneTimeCode = ownerCode(), before = usersFiles(), send = (body: object) => post("/users/password", body, { cookie: ownerCookie });
    expect((await send(memberNew)).status).toBe(400);
    expect((await send({ ...memberNew, oneTimeCode, roles: ["OWNER"] })).status).toBe(400);
    expect(await send({ ...memberNew, password: "eleven-char", oneTimeCode })).toMatchObject({ status: 400, body: { error: "password must be at least 12 characters" } });
    expect(await send({ ...memberNew, username: "nobody", oneTimeCode })).toMatchObject({ status: 404 });
    expect(await send({ ...memberNew, username: "gone", oneTimeCode })).toMatchObject({ status: 409, body: { error: "The account gone is switched off. A new password does not switch it on again." } });
    const own = await send({ ...memberNew, username: "OWNER", oneTimeCode });
    expect([own.status, own.body.error]).toEqual([409, "This is your own account. Change your password on Your profile: it asks for the one you have now. Nothing changed."]);
    const owner = listUsers(workspace).find((user) => user.username === "owner")!;
    await expect(setPasswordAsOwner(workspace, { ...owner, sessionAuthSource: "WORKSPACE_ROUTER" }, { ...memberNew, oneTimeCode }, () => undefined)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("host administrator") as string });
    lockVault(workspace);
    expect((await send({ ...memberNew, oneTimeCode })).status).toBe(423);
    expect(usersFiles()).toEqual(before);
    expect(authenticateUser({ workspace, username: "member", password: "member-route-pass-123" }).ok).toBe(true);
  });

  test("an owner who loses the role before the password is saved changes nothing", async () => {
    const { workspace, ownerCode, usersFiles } = await studio(), before = usersFiles(), owner = listUsers(workspace).find((user) => user.username === "owner")!;
    const rights = [true]; // The second look comes right before the save.
    const assertOwner = (): void => { if (!rights.pop()) throw new Error("not an owner any more"); };
    await expect(setPasswordAsOwner(workspace, owner, { ...memberNew, oneTimeCode: ownerCode() }, assertOwner)).rejects.toThrow("not an owner any more");
    expect(usersFiles()).toEqual(before);
  });

  test("an approver cannot do it", async () => {
    const { workspace, post, ownerCode, usersFiles } = await studio();
    addUser({ workspace, username: "max", password: "max-route-pass-123", roles: ["APPROVER", "OPERATOR", "AUDITOR"] });
    const before = usersFiles(), signedIn = await post("/auth/login", { username: "max", password: "max-route-pass-123" }, {});
    expect((await post("/users/password", { ...memberNew, oneTimeCode: ownerCode() }, { cookie: signedIn.cookie!.split(";", 1)[0]! })).status).toBe(403);
    expect(usersFiles()).toEqual(before);
  });
});
