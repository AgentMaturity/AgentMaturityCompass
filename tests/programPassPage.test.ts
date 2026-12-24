/** Passes for programs on the page Connections, and the address behind it: only the owner who signed in here decides. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { addUser, createSession, initUsersConfig } from "../src/auth/authApi.js";
import { board } from "../src/console/assets/connections/board.js";
import { acts } from "../src/console/assets/connections/actions.js";
import { view } from "../src/console/assets/connections/view.js";
import { nativeCsrfTokenForSession } from "../src/studio/nativeAdmission.js";
import { listPasses } from "../src/studio/programPass.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";

const ADMIN = "admin-token-pass-page";
let folder = "", origin = "", close: () => Promise<void>;
const signedIn: Partial<Record<"OWNER" | "OPERATOR" | "VIEWER", Record<string, string>>> = {};
beforeAll(async () => {
  clearAgentMarkersForTest();
  folder = realpathSync(mkdtempSync(join(tmpdir(), "amc-pass-page-")));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "program-pass-page");
  vi.stubEnv("AMC_HOME", join(folder, "home"));
  initWorkspace({ workspacePath: folder, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace: folder, username: "asha", password: "program-pass-password" });
  for (const role of ["OWNER", "OPERATOR", "VIEWER"] as const) {
    const user = addUser({ workspace: folder, username: role.toLowerCase(), password: `password-of-${role}-1`, roles: [role] }), session = createSession({ workspace: folder, user });
    signedIn[role] = { cookie: `amc_session=${session.token}`, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": nativeCsrfTokenForSession(session.payload) };
  }
  const api = await startStudioApiServer({ workspace: folder, host: "127.0.0.1", port: 0, token: ADMIN });
  origin = `http://127.0.0.1:${api.port}`; close = () => api.close();
}, 120_000);
afterAll(async () => { await close?.(); vi.unstubAllEnvs(); rmSync(folder, { recursive: true, force: true }); });
beforeEach(() => { clearAgentMarkersForTest(); });

async function call(headers: Record<string, string> = {}, path = "", body?: unknown) {
  const answer = await fetch(`${origin}/api/v1/program-passes${path}`, { method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body), headers: { origin, "content-type": "application/json", ...headers } });
  const json = await answer.json() as { data?: { pass?: string; passes?: { name: string; ended: boolean }[] }; code?: string; error?: string };
  return { status: answer.status, cache: answer.headers.get("cache-control"), ...json };
}
const wish = (name: string): object => ({ name, days: 5, from: [], password: "password-of-OWNER-1" });

it("an owner makes a pass, sees it once, and ends it", async () => {
  const made = await call(signedIn.OWNER, "", wish("report"));
  expect(made).toMatchObject({ status: 200, cache: "no-store", data: { pass: expect.stringMatching(/^amc_pass_/) } });
  const listed = await call(signedIn.OWNER);
  expect(listed.data?.passes).toMatchObject([{ name: "report", ended: false, madeBy: "owner" }]);
  expect(JSON.stringify(listed)).not.toContain(made.data!.pass);
  expect(await call(signedIn.OWNER, "", { ...wish("other"), password: "not-this-one" })).toMatchObject({ status: 403, code: "PASSWORD_WRONG" });
  expect((await call(signedIn.OWNER, "", wish("report"))).error).toContain("There is a pass with the name report already.");
  expect((await call(signedIn.OWNER, "/end", { name: "report" })).data?.passes).toMatchObject([{ name: "report", ended: true }]);
  expect((await call(signedIn.OWNER, "/end", { name: "report" })).status).toBe(404);
}, 60_000);

it("refuses everybody else, and an owner without the proof of the open page", async () => {
  const before = listPasses(folder).length, { "x-amc-native-csrf": proof, ...bare } = signedIn.OWNER!;
  expect(proof).toBeTruthy();
  const others: [string, Record<string, string>][] = [["nobody", {}], ["operator", signedIn.OPERATOR!], ["viewer", signedIn.VIEWER!], ["key", { "x-amc-admin-token": ADMIN }], ["no proof", bare],
    ["wrong proof", { ...bare, "x-amc-native-csrf": "0".repeat(64) }], ["another page", { ...signedIn.OWNER!, origin: "http://localhost:5173" }]];
  for (const [who, headers] of others) {
    const refused = await fetch(`${origin}/api/v1/program-passes`, { method: "POST", body: JSON.stringify(wish("sneaked")), headers: { origin, "content-type": "application/json", ...headers } });
    expect([401, 403], who).toContain(refused.status);
  }
  for (const headers of [{}, signedIn.OPERATOR!, signedIn.VIEWER!]) expect([401, 403]).toContain((await call(headers)).status);
  for (const wrong of [{}, { name: "x", days: 5, from: [] }, { ...wish("x"), role: "OWNER" }, { ...wish("x"), from: "*" }]) expect((await call(signedIn.OWNER, "", wrong)).status).toBe(400);
  expect(listPasses(folder)).toHaveLength(before);
}, 60_000);

const me = { roles: ["OWNER"], userId: "u-1", nativeCsrfToken: "proof" };
const state = { me, direct: true, view: "passes", can: { providers: [] }, status: { codingHookProviders: [], signature: { reason: "integrations config missing" }, status: { channels: [] } }, now: Date.now(), programs: [] as object[] };

it("the page shows the list, a new pass once, and a form whose fields have names", () => {
  vi.stubGlobal("location", { origin: "http://127.0.0.1:3212", pathname: "/console/integrations" });
  try {
    const pass = { name: "report", from: [], madeBy: "asha", madeTs: 1, lastTs: Date.now() + 5 * 86_400_000, ended: false, usedTs: null };
    const page = String(view({ ...state, programs: [pass, { ...pass, name: "old", ended: true, from: ["http://localhost:5173"] }], made: { name: "report", pass: "amc_pass_x", lastTs: pass.lastTs, page: "" } }));
    expect(page.match(/<h1\b/g)).toHaveLength(1);
    expect(page).toContain("AMC shows it only now.");
    expect(page).toContain("amc_pass_x");
    expect(page.match(/data-act="endPass"/g)).toHaveLength(1);
    expect(page).toContain("http://localhost:5173");
    for (const [, id] of page.matchAll(/<input[^>]* id="([^"]+)"/g)) expect(page).toContain(`<label for="${id}">`);
    for (const [, act] of page.matchAll(/data-act="([^"]+)"/g)) if (!act!.startsWith("amc-")) expect(Object.hasOwn(acts, act!), act).toBe(true);
    expect(String(view({ ...state, programs: null }))).toContain("AMC could not read the list of passes.");
    expect(String(view({ ...state, programs: null, programsWhy: "The list does not match." }))).toContain("The list does not match.");
    const other = String(view({ ...state, me: { roles: ["VIEWER"], userId: "u-2" } }));
    expect(other).toContain("Only the owner on the computer running AMC");
    expect(other).not.toContain("<form");
  } finally { vi.unstubAllGlobals(); }
});

it("the board leads there, only for the owner on this computer", () => {
  const data = { ai: [], watched: [], places: [], channels: [], missing: [], known: [true] };
  expect(String(board({ ...state, view: null }, data))).toContain("./integrations?view=passes");
  expect(String(board({ ...state, view: null, direct: false }, data))).not.toContain("view=passes");
});
