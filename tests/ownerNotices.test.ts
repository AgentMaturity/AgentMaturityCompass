/**
 * What a person reads the next time somebody else set a password, or made or took away an owner in a terminal
 * (src/auth/ownerNotices.ts). The entries are part of the signed list of accounts.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { addUser, createTrackedSession, initUsersConfig, listUsers, ownerNoticesFor, readOwnerNoticesAsync, revokeUserAsync, setUserPasswordAsync, setUserRolesAsync, usersConfigPath,
  usersConfigSigPath, verifyUsersConfigSignature } from "../src/auth/authApi.js";
import { userAddCliAsync, userPasswordCliAsync, userRevokeCliAsync, userRoleSetCliAsync } from "../src/auth/authCli.js";
import type { UserRole } from "../src/auth/roles.js";
import { sessionCookie } from "../src/auth/sessionTokens.js";
import { cliActor, osUserName, sessionActor } from "../src/auth/userAudit.js";
import { hide, learnNames } from "../src/console/assets/look/coverRule.js";
import { getSigningKey, signHexDigest } from "../src/crypto/keys.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { fixtureSessionCookie, nextFixtureCode, ownPasswordChosen } from "./helpers/ownerFactor.js";

const PASSWORD = "notice-pass-12345", osUser = osUserName(), ADMIN = "owner-notices-admin-token";
const roots: string[] = [], servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  vi.useRealTimers(); vi.unstubAllEnvs();
  while (servers.length > 0) await servers.pop()!.close();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
});

/** ada is the first owner; the others are added without a notice, as by a version before this one. */
function workspace(others: Record<string, UserRole[]> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-owner-notices-")));
  roots.push(root);
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace: root, username: "ada", password: PASSWORD });
  for (const [username, roles] of Object.entries(others)) addUser({ workspace: root, username, password: PASSWORD, roles });
  const id = (name: string) => listUsers(root).find(user => user.username === name)!.userId;
  return { root, id, unread: (name: string) => ownerNoticesFor(root, id(name)).map(({ ts: _ts, ...notice }) => notice),
    code: (name: string) => nextFixtureCode({ kind: "workspace", root, username: name, userId: id(name) }),
    stored: () => YAML.parse(readFileSync(usersConfigPath(root), "utf8")) as Record<string, unknown> & { ownerNotices?: Array<{ ts: number; unread: string[] }> } };
}

async function studio(root: string) {
  const api = await startStudioApiServer({ workspace: root, host: "127.0.0.1", port: 0, token: ADMIN });
  servers.push(api);
  const call = async (method: "GET" | "POST", path: string, headers: Record<string, string>, body?: unknown) => {
    const answer = await fetch(`${api.url}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: answer.status, body: await answer.json() as Record<string, unknown> & { ownerNotices?: Array<{ ts: number }> } };
  };
  return { url: api.url, signIn: async (name: string) => ({ cookie: await fixtureSessionCookie(root, api.url, name, PASSWORD) }), call };
}

test("the screen cover learns the computer account for an owner signed in on this computer", async () => {
  const { root } = workspace({ max: ["APPROVER"] });
  const { signIn, call } = await studio(root);
  const owner = await signIn("ada");
  const me = await call("GET", "/auth/me", owner);
  expect(me.status).toBe(200);
  expect(Object.hasOwn(me.body, "ownerNotices")).toBe(false);
  expect(me.body.osUser === osUser).toBe(true);
  learnNames(me.body);
  try {
    expect(hide(osUser) === "[name]").toBe(true);
    learnNames({ username: "ada", osUser: "desk.team" });
    expect(hide("Desk.team changed the account for max")).toBe("[name] changed the account for max");
  } finally { learnNames(null); }
  // An owner whose account is not in this folder came through a host of several folders.
  const { token } = createTrackedSession({ workspace: root, userId: "kim", username: "kim", roles: ["OWNER"], authSource: "WORKSPACE_ROUTER" });
  for (const headers of [await signIn("max"), { "x-amc-admin-token": ADMIN }, { cookie: `${sessionCookie(root)}=${token}` }] as Record<string, string>[]) {
    const response = await call("GET", "/auth/me", headers);
    expect(response.status).toBe(200);
    expect(Object.hasOwn(response.body, "osUser")).toBe(false);
  }
  expect((await call("GET", "/auth/me", {})).status).toBe(401);

  const proxy = await startStudioApiServer({ workspace: root, host: "127.0.0.1", port: 0, token: ADMIN, trustedProxyHops: 1,
    trustedProxyCidrs: ["127.0.0.1/32"], allowedCidrs: ["127.0.0.1/32", "10.0.0.0/8"] });
  servers.push(proxy);
  for (const headers of [owner, { ...owner, "x-forwarded-for": "10.0.0.7" }] as const) {
    const response = await fetch(proxy.url + "/auth/me", { headers });
    expect(response.status).toBe(200);
    expect(Object.hasOwn(await response.json(), "osUser")).toBe(false);
  }
});

describe("an owner is made or taken away in a terminal", () => {
  test("everybody who was an owner before reads it, also after losing the role a minute later", async () => {
    const { root, id, unread, stored } = workspace({ bob: ["OWNER"], max: ["APPROVER"] });
    await userAddCliAsync({ workspace: root, username: "eve", password: PASSWORD, roles: ["OWNER"] });
    const eve = { kind: "new-owner", username: "eve", osUser };
    expect([unread("ada"), unread("bob"), unread("eve"), unread("max")]).toEqual([[eve], [eve], [], []]);
    await userRoleSetCliAsync({ workspace: root, username: "ada", roles: ["VIEWER"] });
    const gone = { kind: "owner-gone", username: "ada", osUser };
    expect([unread("ada"), unread("bob"), unread("eve")]).toEqual([[gone, eve], [gone, eve], [gone]]);
    // Somebody who is switched off does not have to read anything any more. The others read that bob went.
    await userRevokeCliAsync({ workspace: root, username: "bob" });
    expect(stored().ownerNotices!.flatMap(notice => notice.unread)).not.toContain(id("bob"));
    expect(unread("eve")).toEqual([{ kind: "owner-gone", username: "bob", osUser }, gone]);
    expect(verifyUsersConfigSignature(root).valid).toBe(true);
  });

  test("another role, the same role again and an owner made by a signed-in owner say nothing, and an empty list is left out", async () => {
    const { root, id, unread, stored } = workspace({ bob: ["OWNER"] });
    await userAddCliAsync({ workspace: root, username: "max", password: PASSWORD, roles: ["VIEWER"] });
    await userRoleSetCliAsync({ workspace: root, username: "max", roles: ["APPROVER"] });
    await userRoleSetCliAsync({ workspace: root, username: "bob", roles: ["OWNER", "AUDITOR"] });
    await setUserRolesAsync({ workspace: root, username: "max", roles: ["OWNER"] }, { actor: sessionActor({ userId: id("bob"), username: "bob" }) });
    expect([unread("ada"), unread("bob"), Object.keys(stored())]).toEqual([[], [], ["v", "updatedTs", "users"]]);
  });

  test("thirty changes push nothing out, and each one has a time of its own, also when the clock is set back", async () => {
    const { root, id, stored } = workspace({ bob: ["OWNER"], eve: ["VIEWER"] });
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let round = 0; round < 15; round++) {
      vi.setSystemTime(Date.UTC(2026, 11, 23) - round * 1000);
      await setUserRolesAsync({ workspace: root, username: "eve", roles: ["OWNER"] }, { actor: cliActor() });
      await setUserRolesAsync({ workspace: root, username: "eve", roles: ["VIEWER"] }, { actor: cliActor() });
    }
    const all = ownerNoticesFor(root, id("ada"));
    expect(all).toHaveLength(30);
    expect(all.map(notice => notice.ts)).toEqual([...new Set(all.map(notice => notice.ts))].sort((a, b) => b - a));
    await readOwnerNoticesAsync({ workspace: root, userId: id("ada"), seen: [all[0]!.ts, 1] });
    expect(ownerNoticesFor(root, id("ada"))).toEqual(all.slice(1));
    expect(ownerNoticesFor(root, id("bob"))).toEqual(all);
    expect(stored().ownerNotices).toHaveLength(30);
  });
});

describe("a password from somebody else", () => {
  test("the person and the other owners read who set it and how; the one who did it and a change of your own password add nothing", async () => {
    const { root, id, unread, code } = workspace({ bob: ["OWNER"], eve: ["OWNER"], max: ["APPROVER"] });
    const own = { username: "max", currentPassword: PASSWORD }, digits = code("bob"); // This links bob's phone.
    await userPasswordCliAsync({ workspace: root, username: "max", password: PASSWORD }, own);
    expect([unread("max"), unread("ada")]).toEqual([[], []]);
    await userPasswordCliAsync({ workspace: root, username: "max", password: PASSWORD }, { username: "bob", currentPassword: PASSWORD, readCode: async () => digits });
    const byBob = { kind: "new-password", username: "max", osUser, by: "bob" };
    expect([unread("max"), unread("ada"), unread("eve"), unread("bob")]).toEqual([[byBob], [byBob], [byBob], []]);
    await setUserPasswordAsync({ workspace: root, username: "ada", password: PASSWORD }, { actor: { kind: "spare-code", osUser: "maria", codesLeft: 6 } });
    const withCode = { kind: "new-password", username: "ada", osUser: "maria", codesLeft: 6 };
    expect([unread("ada"), unread("bob"), unread("max")]).toEqual([[withCode, byBob], [withCode], [byBob]]);
    await setUserPasswordAsync({ workspace: root, username: "ada", password: PASSWORD }, { actor: sessionActor({ userId: id("bob"), username: "bob" }) });
    expect(unread("eve")[0]).toEqual({ kind: "new-password", username: "ada", by: "bob" });
    await revokeUserAsync({ workspace: root, username: "max" }, { actor: cliActor() });
    expect(unread("max")).toEqual([]);
  });

  test("with one owner and one approver, the approver chooses an own password first and then reads who made the old one", async () => {
    const { root, id } = workspace({ max: ["APPROVER"], vic: ["VIEWER"] });
    await setUserPasswordAsync({ workspace: root, username: "max", password: PASSWORD }, { actor: sessionActor({ userId: id("ada"), username: "ada" }) });
    const { url, signIn, call } = await studio(root), first = await signIn("max");
    expect(await call("GET", "/auth/me", first)).toMatchObject({ status: 401, body: { code: "OWN_PASSWORD_FIRST", username: "max", madeBy: "ada" } });
    const max = { cookie: await ownPasswordChosen(url, first.cookie, PASSWORD, `${PASSWORD} of max`) };
    const vic = await signIn("vic"), before = readFileSync(usersConfigPath(root));
    const me = await call("GET", "/auth/me", max);
    expect(me.body).toMatchObject({ username: "max", roles: ["APPROVER"], ownerNotices: [{ kind: "new-password", username: "max", by: "ada" }] });
    expect(Object.keys(me.body.ownerNotices![0]!).sort()).toEqual(["by", "kind", "ts", "username"]);
    expect((await call("GET", "/auth/me", vic)).body).not.toHaveProperty("ownerNotices");
    const seen = me.body.ownerNotices!.map(notice => notice.ts);
    // Somebody else can press the button too, but only that person leaves the entry. Nothing to take out writes nothing.
    expect(await call("POST", "/users/notices/read", vic, { seen })).toEqual({ status: 200, body: { ok: true } });
    expect(await call("POST", "/users/notices/read", max, { seen: [] })).toEqual({ status: 200, body: { ok: true } });
    for (const wrong of [{}, { seen: "all" }, { seen, username: "max" }]) expect((await call("POST", "/users/notices/read", max, wrong)).status).toBe(400);
    expect((await call("POST", "/users/notices/read", { "x-amc-admin-token": ADMIN }, { seen })).status).toBe(403);
    expect((await call("POST", "/users/notices/read", {}, { seen })).status).toBe(401);
    expect(readFileSync(usersConfigPath(root)).equals(before)).toBe(true);
    expect(await call("POST", "/users/notices/read", max, { seen })).toEqual({ status: 200, body: { ok: true } });
    expect((await call("GET", "/auth/me", max)).body).not.toHaveProperty("ownerNotices");
  });

  test("a closed vault keeps the notice, and a kind from a later version stops nobody from signing in", async () => {
    const { root, id, stored } = workspace({ max: ["APPROVER"] });
    await setUserPasswordAsync({ workspace: root, username: "max", password: PASSWORD }, { actor: sessionActor({ userId: id("ada"), username: "ada" }) });
    const later = [{ kind: "something-new", ts: 5, userId: id("ada"), username: "ada", unread: [id("max")], extra: { more: true } }];
    writeFileSync(usersConfigPath(root), YAML.stringify({ ...stored(), ownerNotices: [...stored().ownerNotices!, ...later] }));
    const digestSha256 = sha256Hex(readFileSync(usersConfigPath(root)));
    writeFileSync(usersConfigSigPath(root), JSON.stringify({ digestSha256, signature: signHexDigest(digestSha256, getSigningKey(root, "config-signature")), signedTs: Date.now(), signer: "auditor" }));
    const { url, signIn, call } = await studio(root), max = { cookie: await ownPasswordChosen(url, (await signIn("max")).cookie, PASSWORD, `${PASSWORD} of max`) };
    const seen = (await call("GET", "/auth/me", max)).body.ownerNotices!.map(notice => notice.ts);
    expect(seen).toHaveLength(2);
    lockVault(root); vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    expect((await call("POST", "/users/notices/read", max, { seen })).status).toBe(423);
    expect((await call("GET", "/auth/me", max)).body.ownerNotices).toHaveLength(2);
  });
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("in a browser: an owner helps on the Users page, and the person reads about it until the button is pressed", async () => {
  const { root, code } = workspace({ bob: ["OWNER"], max: ["APPROVER"] }), chosen = "  max new pass 123  ";
  const { url, signIn } = await studio(root), [name, value] = (await signIn("ada")).cookie.split("=") as [string, string];
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE });
  try {
    const helper = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await helper.addCookies([{ name, value, url }]);
    const users = await helper.newPage(), shot = async (page: typeof users, file: string) => {
      const folder = process.env.AMC_TRIAL_SHOTS, own = page.viewportSize()!;
      for (const width of [720, own.width]) {
        await page.setViewportSize({ ...own, width });
        if (folder) await page.screenshot({ path: join(folder, `${file}-${width}.png`), fullPage: true });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${file} at ${width}`).toBe(true);
      }
    };
    await users.goto(`${url}/console/users`);
    const row = (who: string) => users.locator("#userRows tr").filter({ has: users.getByRole("cell", { name: who, exact: true }) });
    await row("max").getByRole("button", { name: "New password" }).click();
    expect(await row("ada").getByRole("button", { name: "New password" }).count()).toBe(0);
    const password = users.getByLabel("New password for max (at least 12 characters)");
    expect([await password.getAttribute("type"), await password.getAttribute("autocomplete")]).toEqual(["password", "new-password"]);
    await password.fill(chosen);
    await shot(users, "users-new-password");
    await password.press("Enter");
    await users.getByLabel("The next six-digit code from your own authenticator").fill(code("ada"));
    await users.getByRole("button", { name: "Save the new password" }).click();
    await users.locator("#main").getByText("New password saved for max. Every sign-in of max has ended.").waitFor({ timeout: 12_000 });
    await shot(users, "users-saved");

    const person = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await person.goto(`${url}/console/login`);
    await person.getByText("Forgot your password?", { exact: true }).click();
    await person.getByText("Ask an owner of this workspace.").waitFor();
    await shot(person, "login-forgot");
    await person.locator("#loginUser").fill("max");
    await person.locator("#loginPass").fill(chosen);
    await person.locator("#loginBtn").click();
    // The page keeps the given password for this one step, so the person types only an own one.
    await person.getByRole("heading", { name: "Choose a password of your own" }).waitFor({ timeout: 12_000 });
    await person.getByLabel("Your own password").fill("max keeps this one 456");
    await person.getByRole("button", { name: "Save my password" }).click();
    const notice = person.getByRole("region", { name: "An account changed" });
    await notice.waitFor({ timeout: 12_000 });
    expect(await notice.innerText()).toContain("by ada on the Users page.");
    await shot(person, "notice");
    await notice.getByRole("button", { name: "I have read it" }).click();
    await notice.waitFor({ state: "detached" });
    await person.goto(`${url}/console/a4`);
    await person.locator("main").waitFor();
    await person.waitForLoadState("networkidle");
    expect(await notice.count()).toBe(0);
  } finally { await browser.close(); }
}, 90_000);
