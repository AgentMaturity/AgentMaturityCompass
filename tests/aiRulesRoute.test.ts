import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { addUser, createSession, initUsersConfig } from "../src/auth/authApi.js";
import type { ListPreview } from "../src/rules/listChange.js";
import type { RulesView } from "../src/rules/listView.js";
import { nativeCsrfTokenForSession, NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../src/studio/nativeAdmission.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { type Answer, folder, listText, removeFolders, route } from "./helpers/aiRules.js";

/** Everybody with an account reads what an AI may do, and only an owner on the page itself changes it. */
beforeAll(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "ai-rules-route"); });
afterAll(() => { vi.unstubAllEnvs(); removeFolders(); });

it("a signed-in person reads, and only an owner writes", async () => {
  const dir = folder(), admin = "ai-rules-admin", password = "ai-rules-password", before = listText(dir);
  const ana = initUsersConfig({ workspace: dir, username: "ana", password }).owner;
  const others = (["AUDITOR", "APPROVER", "OPERATOR", "VIEWER"] as const).map((role) => addUser({ workspace: dir, username: role.toLowerCase(), password, roles: [role] }));
  const api = await startStudioApiServer({ workspace: dir, host: "127.0.0.1", port: 0, token: admin });
  const send = async <T>(headers: Record<string, string>, body?: unknown, more = ""): Promise<Answer<T>> => {
    const response = await fetch(`${api.url}/api/v1/policy/ai-rules${more}`, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, ...(text.startsWith("{") ? JSON.parse(text) as object : {}) } as Answer<T>;
  };
  const as = (user: typeof ana, extra: Record<string, string> = {}): Record<string, string> => {
    const session = createSession({ workspace: dir, user });
    return { origin: api.url, cookie: `amc_session=${session.token}`, [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE, [NATIVE_CSRF_HEADER]: nativeCsrfTokenForSession(session.payload), ...extra };
  };
  try {
    for (const user of [ana, ...others]) expect((await send<RulesView>(as(user))).data?.rows, user.username).toHaveLength(6);
    expect((await send({})).status, "nobody reads without signing in").toBe(401);
    const change = { names: ["ls"], on: false }, seen = await send<ListPreview>(as(ana), { change });
    expect(seen.status).toBe(200);
    const approve = { change, approve: seen.data!.digest };
    for (const user of others) expect((await send(as(user), approve)).status, user.username).toBe(403);
    expect((await send({ "x-amc-admin-token": admin }, approve)).status, "the admin token names no person").toBe(403);
    expect((await send(as(ana, { origin: "https://other.invalid" }), approve)).status).toBe(403);
    expect((await send(as(ana, { [NATIVE_CSRF_HEADER]: "0".repeat(64) }), approve)).status).toBe(403);
    expect(listText(dir)).toBe(before);
    expect((await send(as(ana), approve)).status).toBe(201);
    expect(listText(dir)).not.toBe(before);
    const earlier = async (user: typeof ana) => await send<{ lists: { who: string | null }[] }>(as(user), undefined, "/earlier");
    for (const user of [ana, others[0]!]) expect((await earlier(user)).data?.lists.map(({ who }) => who), user.username).toEqual(["ana", null]);
    for (const user of others.slice(1)) expect((await earlier(user)).status, user.username).toBe(403);
  } finally { await api.close(); }
}, 240_000);

it("refuses a body it does not know, and an owner who signed out in between", async () => {
  const dir = folder(), before = listText(dir);
  for (const body of [{}, { change: { names: [], on: true } }, { change: { names: ["ls"], on: "no" } }, { change: { names: ["ls"], on: false }, also: 1 }, { change: { names: ["ls"], on: false }, approve: "yes" }])
    expect((await route(dir, "POST", body)).status, JSON.stringify(body)).toBe(400);
  expect((await route(dir, "POST", { change: { names: ["ls"], on: false } }, "owner-1", () => false)).status).toBeGreaterThanOrEqual(400);
  expect((await route(dir, "DELETE")).status).not.toBe(200);
  expect(listText(dir)).toBe(before);
}, 240_000);
