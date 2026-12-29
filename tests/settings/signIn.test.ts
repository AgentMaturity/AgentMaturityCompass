/** A real Studio: what the pages learn with the sign-in, and what the browser of this computer may do before there is an account. */
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createSessionAsync, initUsersConfig, listUsers } from "../../src/auth/authApi.js";
import { ensureFirstPerson } from "../../src/auth/firstPerson.js";
import { nativeCsrfTokenForSession } from "../../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { fixtureSessionCookie } from "../helpers/ownerFactor.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { at, file, ownHome, stored } from "./home.js";

ownHome();
let close = async (): Promise<void> => {};
beforeEach(() => {
  for (const name of ["CI", "GITHUB_ACTIONS"]) vi.stubEnv(name, undefined); // nobody sits at a build computer
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(at.project);
});
afterEach(async () => { await close(); lockVault(at.project); });

async function studio(): Promise<string> {
  const server = await startStudioApiServer({ workspace: at.project, token: randomUUID(), host: "127.0.0.1", port: 0 });
  close = async () => { await server.close(); };
  return server.url;
}
async function ask(url: string, method: string, path: string, headers: Record<string, string>, body?: unknown) {
  const answer = await fetch(url + path, { method, headers: { "content-type": "application/json", origin: url, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: answer.status, body: await answer.json() as Record<string, unknown> & { code?: string; data?: { keeps: boolean; settings: { id: string; value: unknown }[] } } };
}

test("with an account the sign-in brings the person's own choices for the pages", async () => {
  const password = randomUUID(), { userId } = initUsersConfig({ workspace: at.project, username: "owner", password }).owner, url = await studio();
  const cookie = await fixtureSessionCookie(at.project, url, "owner", password), me = async () => (await ask(url, "GET", "/auth/me", { cookie })).body;
  const first = await me();
  expect(first).toMatchObject({ userId, settings: null }); // so the choices of this browser stay
  const page = { cookie, "x-amc-native-csrf": String(first.nativeCsrfToken), "x-amc-native-intent": "task-workspace-v1" };
  expect((await ask(url, "PATCH", "/api/v1/settings", { cookie }, { values: { "look.theme": "dark" } })).status).toBe(403);
  expect((await ask(url, "PATCH", "/api/v1/settings", page, { values: { "look.theme": "dark", "chat.effort": "high" } })).body.data).toMatchObject({ keeps: true });
  expect((await me()).settings).toEqual({ "look.theme": "dark" });
  expect(stored(userId)).toEqual({ "look.theme": "dark", "chat.effort": "high" });
  expect((await ask(url, "DELETE", "/api/v1/settings", page, { confirmed: true })).status).toBe(200);
  expect((await me()).settings).toEqual({});
}, 60_000);

/** The browser of this computer, before anybody made an account. */
async function thisComputer() {
  await ensureFirstPerson(at.project);
  const url = await studio(), user = listUsers(at.project)[0]!, signed = await createSessionAsync({ workspace: at.project, user, scope: "this_computer" });
  const page = { cookie: `amc_session=${signed.token}`, "x-amc-native-csrf": nativeCsrfTokenForSession(signed.payload), "x-amc-native-intent": "task-workspace-v1" };
  return { userId: user.userId, send: (method: string, path: string, body?: unknown) => ask(url, method, path, page, body) };
}

test("without an account the browser of this computer reads what AMC came with, and AMC keeps nothing", async () => {
  const { userId, send } = await thisComputer(), me = (await send("GET", "/auth/me")).body;
  expect(me).toMatchObject({ thisComputer: true });
  expect(me).not.toHaveProperty("settings");
  for (const [method, body] of [["PATCH", { values: { "look.theme": "dark" } }], ["DELETE", { confirmed: true }]] as const)
    expect(await send(method, "/api/v1/settings", body)).toMatchObject({ status: 403, body: { code: "ACCOUNT_NEEDED" } });
  expect(existsSync(file(userId))).toBe(false);
  const all = await send("GET", "/api/v1/settings"), chat = await send("GET", "/api/v1/settings/chat?provider=ollama&model=a-model&tools=none");
  expect([all.status, all.body.data!.settings.find(({ id }) => id === "look.theme")?.value]).toEqual([200, "auto"]);
  expect([chat.status, chat.body.data!.settings.map(({ id }) => id).includes("chat.effort")]).toEqual([200, true]);
}, 60_000);

test("and AMC does not say there that it keeps a change", async () => {
  const { send } = await thisComputer();
  expect((await send("GET", "/api/v1/settings")).body.data!.keeps).toBe(false);
}, 60_000);

test("a first sign-in shows just the name of the folder where AMC works", async () => {
  const { send } = await thisComputer();
  const me = await send("GET", "/auth/me");
  expect(me.status).toBe(200);
  expect(me.body.folder).toBe(basename(at.project));
}, 60_000);
