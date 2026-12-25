import { markSkills } from "../src/skills/skillTrustStore.js";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initWorkspace } from "../src/workspace.js";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import { budgetsPath, type BudgetsConfig } from "../src/budgets/budgets.js";
import { openLedger } from "../src/ledger/ledger.js";
import { fixtureSessionCookie } from "./helpers/ownerFactor.js";

const workspace = mkdtempSync(join(tmpdir(), "house-changes-"));
const password = randomUUID();
let api: Awaited<ReturnType<typeof startStudioApiServer>>, first: string, second: string;

beforeAll(async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace, username: "ada", password });
  addUser({ workspace, username: "bea", password, roles: ["OWNER"] });
  api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: randomUUID() });
  first = await fixtureSessionCookie(workspace, api.url, "ada", password);
  second = await fixtureSessionCookie(workspace, api.url, "bea", password);
}, 60000);
afterAll(async () => { await api?.close(); vi.unstubAllEnvs(); });

const get = (path: string, cookie = first) => fetch(api.url + path, { headers: { cookie } });
const post = (path: string, body: unknown, cookie = first) => fetch(api.url + path, { method: "POST",
  headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });

test("one of two owners wins, with the actual old and new limits in one record", async () => {
  const { config, digest } = await (await get("/budgets")).json() as { config: BudgetsConfig; digest: string };
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  const change = (n: number, cookie: string) => {
    const next = structuredClone(config);
    next.budgets.perAgent.default!.daily.maxLlmRequests = n;
    return post("/budgets/apply", { config: next, expectedDigest: digest }, cookie);
  };
  const responses = await Promise.all([change(250, first), change(100, second)]);
  expect(responses.map(r => r.status).sort()).toEqual([200,409]);
  const index = responses.findIndex(r => r.ok);
  const { auditEventId, changed } = await responses[index]!.json() as { auditEventId: string; changed: unknown };
  expect(changed).toEqual([{ field: "budgets.perAgent.default.daily.maxLlmRequests", oldValue: 500, newValue: index ? 100 : 250 }]);
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const rows = ledger.getAllEvents().filter(e => e.meta_json.includes("CONSOLE_BUDGETS_UPDATED"));
    expect(rows.map(row => row.id)).toEqual([auditEventId]);
    expect(JSON.parse(rows[0]!.meta_json)).toMatchObject({ username: index ? "bea" : "ada", userId: expect.any(String), changed });
  } finally { ledger.close(); }
  expect(await (await change(150, first)).json()).toMatchObject({ code: "LIMITS_CHANGED" });
  appendFileSync(budgetsPath(workspace), "\n");
  expect((await change(200, first)).status).toBe(409);
});

test("a person can set their printed name once, without taking a sign-in name", async () => {
  for (const fullName of ["Owner","ＡＭＣ","B\u200bea","Ada\u202e A"]) {
    expect((await post("/users/full-name", { fullName })).status).toBe(400);
  }
  expect((await post("/users/full-name", { fullName: "BEA" })).status).toBe(409);
  const reply = await post("/users/full-name", { fullName: "Ada Jones" });
  expect(reply.status).toBe(200);
  expect(await reply.json()).toMatchObject({ auditEventId: expect.any(String), user: { fullName: "Ada Jones" } });
  expect((await post("/users/full-name", { fullName: "Rosa" })).status).toBe(409);
  expect(await (await get("/auth/me")).json()).toMatchObject({ createdTs: expect.any(Number), fullName: "Ada Jones" });
  const body = { username: "mia", password: randomUUID(), roles: ["VIEWER"], fullName: "Mia Jack" };
  const added = await post("/users/add", body);
  expect(added.status).toBe(200);
  expect(await added.json()).toMatchObject({ user: { fullName: body.fullName }, auditEventId: expect.any(String) });
  expect((await post("/users/add", body)).status).toBe(409);
  expect(await (await get("/users")).json()).toMatchObject({ users: expect.arrayContaining([expect.objectContaining({ fullName: body.fullName })]) });
});

test("only my own live sign-ins, end one or all the others without losing this window", async () => {
  const member = addUser({ workspace, username: "kim", password, roles: ["VIEWER"] });
  const here = await fixtureSessionCookie(workspace, api.url, member.username, password);
  const other = await fixtureSessionCookie(workspace, api.url, member.username, password);
  const windows = async (cookie: string) => {
    const response = await get("/auth/sessions", cookie);
    expect(response.status).toBe(200);
    return await response.json() as { id: string; here: boolean }[];
  };
  const listed = await windows(here);
  expect(listed).toHaveLength(2);
  expect(listed.filter(row => row.here)).toHaveLength(1);
  const id = listed.find(row => !row.here)!.id;
  expect((await post("/auth/logout", { id }, first)).status).toBe(404);
  expect((await get("/auth/me", other)).status).toBe(200);
  expect((await post("/auth/logout", { id }, here)).status).toBe(200);
  expect((await get("/auth/me", other)).status).toBe(401);
  const third = await fixtureSessionCookie(workspace, api.url, member.username, password);
  expect((await post("/auth/logout", { everywhere: true }, here)).status).toBe(200);
  expect((await get("/auth/me", third)).status).toBe(401);
  expect(await windows(here)).toMatchObject([{ here: true }]);
  expect((await get("/auth/me", first)).status).toBe(200);
});

test("an open page hears about account and skill changes without private values", async () => {
  const response = await fetch(api.url + "/events/org", { headers: { cookie: first }, signal: AbortSignal.timeout(15000) });
  const reader = response.body!.getReader();
  const waitFor = async (event: string) => {
    let text = "";
    while (!text.includes("event: " + event)) {
      const { done, value } = await reader.read();
      if (done) throw new Error("Event stream ended");
      text += new TextDecoder().decode(value);
    }
    expect(text).not.toContain("private-item");
  };
  try {
    const added = await post("/users/add", { username: "private-item", password: randomUUID(), roles: ["VIEWER"] });
    expect(added.status).toBe(200);
    await waitFor("USERS_CHANGED");
    markSkills([join(workspace, "private-item")], { origin: "imported" });
    await waitFor("SKILLS_CHANGED");
  } finally { await reader.cancel(); }
}, 20000);
