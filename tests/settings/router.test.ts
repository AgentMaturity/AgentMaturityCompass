/** /api/v1/settings: what it answers and what it refuses, first by itself and then through Studio's entrance. */
import { existsSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());

import * as git from "../../src/toolhub/personCommit.js";
import { initUsersConfig } from "../../src/auth/authApi.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { setApiLogSink } from "../../src/api/requestContext.js";
import { handleSettingsRoute } from "../../src/api/settingsRouter.js";
import { handleStudioApiDelegation, type StudioApiAuthContext } from "../../src/studio/apiDelegation.js";
import { NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE, nativeCsrfTokenForSession } from "../../src/studio/nativeAdmission.js";
import type { NativeTaskService } from "../../src/studio/nativeTaskTypes.js";
import { settingsOperations } from "../../src/studio/settingsOpenapi.js";
import { installLayer } from "../helpers/managedLayer.js";
import { callRoute } from "../helpers/routeCall.js";
import { at, file, leave, PERSON, SOMEBODY, stored } from "./home.js";

import { ownWorkspace } from "./workspace.js";

ownWorkspace(workspace => { initUsersConfig({ workspace, username: "asha", password: "correct-horse-battery-staple" }); });
beforeEach(() => { setApiLogSink(() => {}); }); // a refusal is a line in the server's log
afterEach(() => { setApiLogSink(null); });

interface Row { readonly id: string; readonly value: unknown; readonly from: string }
interface Answer { readonly settings: readonly Row[]; readonly keeps: boolean; readonly problem: string | null }
const valueIn = (data: Answer | undefined, id: string): readonly unknown[] => { const row = data?.settings.find(setting => setting.id === id); return [row?.value, row?.from]; };

describe("the route by itself", () => {
  const ME = `session:LOCAL_USER:${PERSON}`, NOBODY = ["bootstrap-admin", "session:LOCAL_USER:local-demo"];
  let signedIn = true;
  beforeEach(() => { signedIn = true; });
  /** One request as Studio hands it over, after sign-in and the browser checks. */
  const send = async (method: string, path = "", body?: unknown, principalId: string | null = ME, thisComputer?: true) => {
    const { handled, status, headers, json } = await callRoute((pathname, verb, req, res) => handleSettingsRoute(pathname, verb, req, res,
      { workspace: at.project, ...(principalId === null ? {} : { nativeTasks: { principalId, executionAllowed: () => false, admissionActor: { thisComputer } } as NativeTaskApiContext }), revalidateAuthority: () => signedIn }), at.project, method, `/api/v1/settings${path}`, body);
    return { handled, status, headers, data: json?.data as Answer | undefined, code: (json as { code?: string } | undefined)?.code, error: json?.error };
  };
  const refused = async (...request: Parameters<typeof send>) => { const { status, code, error } = await send(...request); return [status, code, error]; };
  const NOT_UNDERSTOOD = [400, "INPUT_INVALID", "AMC did not understand this request. Nothing changed. Open the page again."];

  test("settings files and named sets belong to the signed-in person", async () => {
    leave({ "look.theme": "dark" });
    expect((await send("POST", "/sets", { name: "Night" })).status).toBe(200);
    expect((await send("DELETE", "/sets", { name: "Night" })).status).toBe(200);
    expect((await send("GET", "/file?aboutMe=no")).status).toBe(400);
    expect((await send("GET", "/file?aboutMe=yes")).status).toBe(200);
    expect((await send("GET", "/file", undefined, NOBODY[0])).status).toBe(403);
    expect((await send("POST", "/file", { text: "{}" }, NOBODY[0])).status).toBe(403);
    expect((await send("POST", "/file", { text: "{" })).status).toBe(400);
    expect(stored()).toEqual({ "look.theme": "dark" });
  });

  test("a person reads, changes and puts back their own settings, and no store keeps the answer", async () => {
    const first = await send("GET");
    expect([first.status, first.headers["cache-control"], first.data!.keeps, valueIn(first.data, "look.theme")]).toEqual([200, "no-store", true, ["auto", "default"]]);
    const changed = await send("PATCH", "", { values: { "look.theme": "dark", "look.glass": false } });
    expect([changed.status, valueIn(changed.data, "look.theme"), valueIn(changed.data, "look.glass")]).toEqual([200, ["dark", "you"], [false, "you"]]);
    expect((await send("PATCH", "", { values: { "look.glass": null } })).data).toEqual((await send("GET")).data);
    expect(stored()).toEqual({ "look.theme": "dark" });
    expect(valueIn((await send("GET", "", undefined, `session:LOCAL_USER:${SOMEBODY}`)).data, "look.theme")).toEqual(["auto", "default"]);
    expect(valueIn((await send("DELETE", "", { confirmed: true })).data, "look.theme")).toEqual(["auto", "default"]);
    expect(stored()).toEqual({});
  });

  test("a person of the workspace router has settings too", async () => {
    await send("PATCH", "", { values: { "look.theme": "dark" } }, `session:WORKSPACE_ROUTER:${SOMEBODY}`);
    expect(stored(SOMEBODY)).toEqual({ "look.theme": "dark" });
  });

  test("nobody stands behind the administrator key and the demo: they read what AMC came with and keep nothing", async () => {
    for (const nobody of NOBODY) {
      const { status, data } = await send("GET", "", undefined, nobody);
      expect([status, data!.keeps, valueIn(data, "look.theme")]).toEqual([200, false, ["auto", "default"]]);
      for (const [method, body] of [["PATCH", { values: { "look.theme": "dark" } }], ["DELETE", { confirmed: true }]] as const)
        expect(await refused(method, "", body, nobody)).toEqual([403, "NO_PERSON", "Without an account AMC keeps no settings here. This browser can keep them."]);
    }
    expect(existsSync(file())).toBe(false);
  });

  test("the browser of this computer without an account keeps its choices itself", async () => {
    expect((await send("GET", "", undefined, ME, true)).data).toMatchObject({ keeps: false });
    expect((await send("PATCH", "", { values: { "look.theme": "dark" } }, ME, true)).status).toBe(403);
    expect(existsSync(file())).toBe(false);
  });

  test("the settings page offers the allowed sign-in times only to password accounts", async () => {
    const id = "account.sign-in-hours";
    const mine = await send("GET");
    expect(mine.data?.settings.find(row => row.id === id)).toMatchObject({ offered: ["1", "4", "8"], note: expect.stringContaining("8 hours at most") });
    const local = await send("GET", "", undefined, ME, true);
    expect(local.data?.settings.map(row => row.id)).not.toContain(id);
    expect(await refused("PATCH", "", { values: { [id]: "720" } })).toEqual([409, "ABOVE_RULE", expect.stringContaining("8 hours at most")]);
    expect(existsSync(file())).toBe(false);
  });

  test("a seven-day rule offers a week and recommends a lock for idle windows", async () => {
    const accounts = await import("../../src/auth/authApi.js");
    const rule = vi.spyOn(accounts, "signInRule").mockReturnValue({ hours: 168 });
    try {
      const mine = await send("GET");
      expect(mine.data?.settings.find(row => row.id === "account.sign-in-hours")).toMatchObject({
        offered: ["1", "4", "8", "24", "168"], note: expect.stringContaining("7 days at most")
      });
      expect(mine.data?.settings.find(row => row.id === "account.sign-in-hours")).toMatchObject({ note: expect.stringContaining("choose Lock after") });
    } finally { rule.mockRestore(); }
  });

  test("a body that is not a change changes nothing", async () => {
    for (const body of [undefined, {}, { values: {} }, { values: [] }, { values: { "look.theme": "dark" }, more: 1 }, { values: { "Look.theme": "dark" } }, { values: { "look.theme": { a: 1 } } }, { "look.theme": "dark" }])
      expect(await refused("PATCH", "", body), JSON.stringify(body)).toEqual(NOT_UNDERSTOOD);
    for (const body of [undefined, {}, { confirmed: false }, { confirmed: true, more: 1 }]) expect(await refused("DELETE", "", body), JSON.stringify(body)).toEqual(NOT_UNDERSTOOD);
    expect(existsSync(file())).toBe(false);
  });

  test("a name, a value, the organisation and a damaged file are refused in words", async () => {
    installLayer({ person: { settings: { "chat.effort": "low" } } });
    expect(await refused("PATCH", "", { values: { "look.colour": "red" } })).toEqual([404, "SETTING_UNKNOWN", "AMC has no setting look.colour."]);
    expect(await refused("PATCH", "", { values: { "look.theme": "red" } })).toEqual([400, "VALUE_REFUSED", 'AMC cannot use this value for "Dark or light". It can be dark, light, auto.']);
    expect(await refused("PATCH", "", { values: { "chat.effort": "high" } })).toEqual([403, "SET_BY_ORGANISATION", 'Your organisation set "How hard the AI thinks" for this computer.']);
    leave("not json");
    expect((await send("GET")).data).toMatchObject({ keeps: false, problem: expect.stringMatching(/Put everything back to start over\.$/) });
    expect((await refused("PATCH", "", { values: { "look.theme": "dark" } })).slice(0, 2)).toEqual([409, "DAMAGED"]);
    expect((await send("DELETE", "", { confirmed: true })).data).toMatchObject({ keeps: true, problem: null });
  });

  test("a sign-in that ended while the words were on their way changes nothing", async () => {
    signedIn = false;
    expect((await send("PATCH", "", { values: { "look.theme": "dark" } })).status).toBe(0); // the check itself has answered
    expect((await send("DELETE", "", { confirmed: true })).status).toBe(0);
    expect(existsSync(file())).toBe(false);
  });

  test("what a new chat with one AI can choose", async () => {
    await send("PATCH", "", { values: { "chat.effort": "high" } });
    const chat = (words: string) => send("GET", `/chat${words}`);
    expect(valueIn((await chat("?provider=anthropic&model=claude-opus-5&tools=none")).data, "chat.effort")).toEqual(["high", "you"]);
    expect(valueIn((await chat("?provider=deepseek&model=deepseek-chat&tools=none")).data, "chat.effort")).toEqual(["high", "you"]);
    expect(valueIn((await chat("?provider=stub&tools=none")).data, "chat.effort")).toEqual(["auto", "default"]);
    for (const wrong of ["", "?provider=anthropic", "?provider=Anthropic&tools=none", "?provider=anthropic&tools=all", "?provider=anthropic&model=&tools=none", `?provider=anthropic&model=${"x".repeat(201)}&tools=none`, "?provider=stub&tools=none&person=me", "?provider=stub&tools=none&tools=none"])
      expect(await refused("GET", `/chat${wrong}`), wrong).toEqual(NOT_UNDERSTOOD);
    expect(await refused("GET", "?person=somebody")).toEqual(NOT_UNDERSTOOD);
  });

  test("another address, another way to ask, and Studio without chats", async () => {
    for (const [method, path] of [["GET", "/look.theme"], ["POST", ""], ["PUT", ""], ["PATCH", "/chat"]] as const) expect(await refused(method, path, {})).toEqual([404, "NOT_FOUND", "AMC does not know this address."]);
    expect((await send("GET", "", undefined, null)).status).toBe(503);
    expect((await send("GET", "s")).handled).toBe(false);
  });

  test("the API description names these requests and every word of the answer", async () => {
    const paths = settingsOperations() as Record<string, Record<string, { responses: Record<string, { content?: Record<string, { schema: { properties: { data: { required: string[]; properties: { settings: { items: { properties: object } } } } } } }> }> }>>;
    const operations = Object.entries(paths).flatMap(([path, methods]) => Object.keys(methods).map(method => `${method.toUpperCase()} ${path.replace("/api/v1", "")}`));
    expect(operations.sort()).toEqual(["DELETE /settings", "DELETE /settings/sets", "GET /settings", "GET /settings/chat",
      "GET /settings/commit-name", "GET /settings/file", "GET /settings/month", "PATCH /settings", "POST /settings/commit-name", "POST /settings/file", "POST /settings/sets"]);
    const described = (path: string) => Object.values(Object.entries(paths).find(([name]) => name.endsWith(path))![1].get!.responses["200"]!.content!)[0]!.schema.properties.data;
    const view = (await send("GET")).data!, chat = (await send("GET", "/chat?provider=ollama&model=a-model&tools=none")).data!;
    expect(described("/settings").required.sort()).toEqual(Object.keys(view).sort());
    expect(described("/settings/commit-name").required).toEqual(["name"]);
    for (const [path, rows] of [["/settings", view.settings], ["/settings/chat", chat.settings]] as const) {
      const names = Object.keys(described(path).properties.settings.items.properties);
      for (const row of rows) for (const word of Object.keys(row)) expect(names, `${path} ${row.id}`).toContain(word);
    }
  });
});

describe("the route through Studio's entrance", () => {
  const proof = nativeCsrfTokenForSession({ nonce: "settings-session" });
  const someone = (userId: string, role: string): StudioApiAuthContext =>
    ({ isAdmin: false, agentId: null, username: "asha", userId, roles: new Set([role]), nativeCsrfToken: proof, sessionAuthSource: "LOCAL_USER" });
  const viewer = someone(PERSON, "VIEWER");
  let who: StudioApiAuthContext | null = viewer, origin = "";
  const unlimited = () => ({ allowed: true, limit: 240, remaining: 239, resetTs: 1, retryAfterSeconds: 0 });
  const json = (res: ServerResponse, status: number, value: unknown) => { res.statusCode = status; res.end(JSON.stringify(value)); };
  const server = createServer((req, res) => void handleStudioApiDelegation({
    pathname: new URL(req.url ?? "/", "http://studio.invalid").pathname, method: req.method ?? "GET", req, res, workspace: at.project, token: "settings-admin",
    clientIp: "127.0.0.1", authenticate: () => who, json, apiLimiter: unlimited, privilegedApiLimiter: unlimited, setRateLimitHeaders: () => {},
    requireRoles: ({ auth, roles }) => { if (auth.isAdmin || roles.some(role => auth.roles.has(role))) return true; json(res, 403, { error: "role" }); return false; },
    nativeTaskService: {} as NativeTaskService, nativeAllowedOrigins: [origin], nativeExecutionAllowed: () => true
  }).then(handled => { if (!handled) json(res, 404, { error: "no route" }); }));
  beforeEach(async () => {
    who = viewer;
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });

  const page = { [NATIVE_CSRF_HEADER]: proof, [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE };
  const send = async (method: string, path = "", body?: unknown, headers: Record<string, string> = { ...page, origin }) => {
    const response = await fetch(`${origin}/api/v1/settings${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const answer = await response.json() as { data?: Answer; code?: string };
    return { status: response.status, code: answer.code, data: answer.data };
  };
  test("reading the Git name shows it without saving it", async () => {
    who = someone(PERSON, "OWNER");
    const lookup = vi.spyOn(git, "nameFromGit").mockResolvedValue({ name: "Ana", address: "ana@example.org" });
    try {
      expect(await send("GET", "/commit-name")).toMatchObject({ status: 200, data: { name: "Ana <ana@example.org>" } });
      expect(lookup).toHaveBeenCalledOnce();
      expect(valueIn((await send("GET")).data, "code.chat-name")[0]).toBe("");
    } finally { lookup.mockRestore(); }
  });

  test.each(["changed", "missing", "remote", "confirmed"])("the name for a commit is %s", async state => {
    who = someone(PERSON, "OWNER");
    const shown = "Ana <ana@example.org>";
    const lookup = vi.spyOn(git, "nameFromGit").mockResolvedValue(state === "missing" ? null : { name: "Ana", address: "ana@example.org" });
    try {
      const result = await send("POST", "/commit-name", { name: state === "changed" ? "Ben <ben@example.org>" : shown },
        { ...page, origin, ...(state === "remote" ? { "x-forwarded-for": "192.0.2.5" } : {}) });
      if (state === "remote") {
        expect(result).toMatchObject({ status: 403, code: "NOT_HERE" });
        expect(lookup).not.toHaveBeenCalled();
      } else if (state === "confirmed") expect(result.status).toBe(200);
      else expect(result).toMatchObject({ status: 409, code: state === "changed" ? "NAME_CHANGED" : "NO_NAME" });
      expect(valueIn((await send("GET")).data, "code.chat-name")[0]).toBe(state === "confirmed" ? shown : "");
    } finally { lookup.mockRestore(); }
  });

  const dark = { values: { "look.theme": "dark" } };

  test("every role reads and changes its own settings, and an owner does not see them", async () => {
    for (const role of ["OWNER", "OPERATOR", "APPROVER", "AUDITOR", "VIEWER"]) {
      who = someone(PERSON, role);
      expect((await send("PATCH", "", dark)).status, role).toBe(200);
      expect(valueIn((await send("GET")).data, "look.theme"), role).toEqual(["dark", "you"]);
      expect((await send("DELETE", "", { confirmed: true })).status, role).toBe(200);
    }
    who = viewer;
    await send("PATCH", "", dark);
    who = someone(SOMEBODY, "OWNER");
    expect(valueIn((await send("GET")).data, "look.theme")).toEqual(["auto", "default"]);
  });

  test("a change that did not come from the open page changes nothing", async () => {
    const elsewhere: Record<string, string>[] = [{}, { origin }, { origin, [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE }, { origin, [NATIVE_CSRF_HEADER]: proof },
      { ...page, origin, [NATIVE_CSRF_HEADER]: "0".repeat(64) }, { ...page, origin: "http://evil.example" }];
    for (const headers of elsewhere) {
      expect((await send("PATCH", "", dark, headers)).status, JSON.stringify(headers)).toBe(403);
      expect((await send("DELETE", "", { confirmed: true }, headers)).status, JSON.stringify(headers)).toBe(403);
    }
    expect(existsSync(file())).toBe(false);
  });

  test("nobody without a sign-in gets in, and no program with an agent's key", async () => {
    who = null;
    expect((await send("GET")).status).toBe(401);
    who = { ...viewer, agentId: "default" };
    expect((await send("GET")).status).toBe(403);
    expect((await send("PATCH", "", dark)).status).toBe(403);
    expect(existsSync(file())).toBe(false);
  });

  test("the administrator key and the demo read what AMC came with and change nothing", async () => {
    for (const nobody of [{ isAdmin: true, agentId: null, username: "admin", roles: new Set(["OWNER"]) }, someone("local-demo", "VIEWER")]) {
      who = nobody;
      expect((await send("GET")).data).toMatchObject({ keeps: false });
      expect(await send("PATCH", "", dark)).toMatchObject({ status: 403, code: "NO_PERSON" });
    }
    expect(existsSync(file())).toBe(false);
  });
});

test("the account sets a shorter sign-in and a lock for an idle browser", async () => {
  const { ownSignInMs, assertHoursAllowed } = await import("../../src/auth/signInTime.js");
  const { lockedNow } = await import("../../src/auth/sessionRecords.js");
  const { changeSettings } = await import("../../src/settings/settingsStore.js");
  const session = { sessionId: "one", userId: PERSON, username: "asha", roles: [], issuedTs: Date.now() - 360000, expiresTs: Date.now() + 360000,
    revoked: false, authSource: "LOCAL_USER" as const, seenAs: { browser: "Firefox", system: "Linux" } };
  expect(lockedNow(session)).toBe(false);
  changeSettings(PERSON, { "account.sign-in-hours": "1", "privacy.lock-after": "5" });
  expect(ownSignInMs(at.project, PERSON)).toBe(3600000);
  expect(() => assertHoursAllowed(at.project, { "account.sign-in-hours": "24" })).toThrow("8 hours at most");
  expect(lockedNow(session)).toBe(true);
  expect(lockedNow({ ...session, hereTs: Date.now() })).toBe(false);
  expect(lockedNow({ ...session, thisComputer: true })).toBe(false);
});

test("the person may close questions from tools and choose when a cost warning arrives", async () => {
  const { changeSettings } = await import("../../src/settings/settingsStore.js");
  const { asksHere } = await import("../../src/studio/chatToolNames.js");
  const { nearLimit } = await import("../../src/studio/nativeTaskNear.js");
  const { assertMonthHas } = await import("../../src/studio/personMonth.js");
  const chat = { principalId: `session:LOCAL_USER:${PERSON}`, agentId: "default", demo: false, settings: { "chat.stop-usd": 10 } };
  const asks = () => asksHere(at.project, chat, [{ name: "ask_user" }]);
  expect(asks()).toBe(true);
  expect(nearLimit(at.project, chat, 6)).toBeUndefined();
  changeSettings(PERSON, { "chat.questions": false, "limit.notice": "50", "limit.month-usd": 5 });
  expect(asks()).toBe(false);
  expect(nearLimit(at.project, chat, 6)).toEqual({ what: "chat", percent: 60 });
  expect(() => assertMonthHas(at.project, PERSON, "anthropic", 6)).toThrow("limit for this month");
  expect(() => assertMonthHas(at.project, PERSON, "anthropic", 4)).not.toThrow();
});
