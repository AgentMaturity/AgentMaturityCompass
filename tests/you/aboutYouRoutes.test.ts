/** The person's own page: what the routes answer, what they refuse, and in which words. */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const regulated = vi.hoisted(() => ({ on: false }));
vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
vi.mock("../../src/leases/regulatedProfile.js", async importOriginal => ({
  ...(await importOriginal<typeof import("../../src/leases/regulatedProfile.js")>()),
  regulatedLeaseProfile: () => ({ regulated: regulated.on, maxLeaseTtlMs: null, verified: true })
}));

import { handleAboutYouRoute } from "../../src/api/aboutYouRouter.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { setApiLogSink } from "../../src/api/requestContext.js";
import { canonicalize } from "../../src/utils/json.js";
import { initWorkspace } from "../../src/workspace.js";
import { NOTHING_KEPT } from "../../src/you/aboutYouStore.js";
import { chatNumber, PERSON } from "../helpers/aboutYouChat.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { installLayer, removeLayer } from "../helpers/managedLayer.js";
import { callRoute } from "../helpers/routeCall.js";

const ME = `session:LOCAL_USER:${PERSON}`, SOMEBODY = "session:LOCAL_USER:9b2f4c1e-0a55-4d0e-8a77-2f6f6f0f9a10";
let project = "", home = "", signedIn = true;
beforeEach(() => {
  signedIn = true;
  setApiLogSink(() => {}); // a refusal is a line in the server's log
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "about-you-routes-fixture");
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-home-")));
  vi.stubEnv("AMC_HOME", home);
  project = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-project-")));
});
afterEach(() => { vi.useRealTimers(); regulated.on = false; removeLayer(); setApiLogSink(null); vi.unstubAllEnvs(); for (const dir of [project, home]) rmSync(dir, { recursive: true, force: true }); });

const file = () => join(home, "state", "about-you", `${PERSON}.json`);
/** One request as Studio hands it over, after sign-in and the browser checks. */
const send = async (method: string, path = "", body?: unknown, who = ME) => {
  const nativeTasks = { principalId: who } as NativeTaskApiContext;
  const { handled, status, headers, json } = await callRoute((pathname, verb, req, res, workspace) =>
    handleAboutYouRoute(pathname, verb, req, res, { workspace, nativeTasks, revalidateAuthority: () => signedIn }), project, method, `/api/v1/about-you${path}`, body);
  return { handled, status, headers, data: json?.data, code: (json as { code?: string } | undefined)?.code, error: json?.error };
};
const say = async (text: string, kind = "answers") => (await send("POST", "/lines", { kind, text })).data;
const texts = (data: { lines: { text: string; on: boolean }[] }) => data.lines.map(line => [line.text, line.on]);
const refused = async (method: string, path: string, body?: unknown, who?: string) => { const { status, code } = await send(method, path, body, who); return [status, code]; };

describe("the page", () => {
  test("the recent list needs no chat number", async () => {
    expect(await send("GET", "/used")).toMatchObject({ status: 200, data: { chats: [] } });
  });
  test("says everything it knows, also when that is nothing, and no store keeps the answer", async () => {
    const { status, headers, data } = await send("GET");
    expect(status).toBe(200);
    expect(headers["cache-control"]).toBe("no-store");
    expect(data).toEqual({ on: true, everywhere: false, allowed: true, reason: null, damaged: false, lines: [], always: null, way: null, notice: true, goesAlong: null, noticed: [], order: [], work: {}, hiddenFrom: [],
      companies: expect.any(Array), limits: { lines: 24, lineCharacters: 160, onCharacters: 1500, textCharacters: 4000, wayCharacters: 1000, wayNameCharacters: 40 } });
    expect(existsSync(file())).toBe(false);
  });

  test("shows a line as soon as the person wrote it, and only to them", async () => {
    const { status, data } = await send("POST", "/lines", { kind: "work", text: "  I run a bakery.  " });
    expect(status).toBe(200);
    expect(data.lines).toEqual([{ id: data.added[0], number: 1, kind: "work", text: "I run a bakery.", on: true, from: "you", because: null, assistant: null, checked: null, at: expect.stringMatching(/^20\d\d-/) }]);
    expect((await send("GET")).data.lines).toEqual(data.lines);
    expect((await send("GET", "", undefined, SOMEBODY)).data.lines).toEqual([]);
  });

  test("takes up to 24 lines at once from another AI, all of them or none", async () => {
    const lines = Array.from({ length: 24 }, (_, index) => ({ kind: "work", text: `Fact number ${index + 1}.` }));
    const wrong = await send("POST", "/lines", { from: "brought", lines: [lines[0], { kind: "work", text: "Write to meera@north-clinic.example." }, lines[2]] });
    expect([wrong.status, wrong.code, wrong.error]).toEqual([400, "IDENTIFIER_FOUND", "Line 2 holds an email address. AMC does not keep that here. Say it in other words."]);
    expect(existsSync(file())).toBe(false);
    const { data } = await send("POST", "/lines", { from: "brought", lines });
    expect(data.lines).toHaveLength(24);
    expect(data.lines[0]).toMatchObject({ from: "brought", because: null });
    expect(data.added).toEqual(data.lines.map((line: { id: string }) => line.id));
    expect(await refused("POST", "/lines", { kind: "work", text: "One more." })).toEqual([409, "TOO_MANY_LINES"]);
  });

  test("changes, switches off and deletes one line", async () => {
    await say("Short answers first.");
    const { lines: [first] } = await say("I run a bakery.", "work");
    expect(texts((await send("PATCH", `/lines/${first.id}`, { text: "Long answers." })).data)).toEqual([["Long answers.", true], ["I run a bakery.", true]]);
    expect(texts((await send("PATCH", `/lines/${first.id}`, { on: false })).data)).toEqual([["Long answers.", false], ["I run a bakery.", true]]);
    expect(texts((await send("DELETE", `/lines/${first.id}`)).data)).toEqual([["I run a bakery.", true]]);
    expect(await refused("DELETE", `/lines/${first.id}`)).toEqual([404, "LINE_NOT_FOUND"]);
    expect(await refused("PATCH", `/lines/${first.id}`, { on: true })).toEqual([404, "LINE_NOT_FOUND"]);
  });

  test("a line from another assistant keeps its name until the person changes the words; then it is their own, from that day", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T10:00:00Z") });
    const brought = (assistant: string, text: string) => send("POST", "/lines", { from: "brought", assistant, lines: [{ kind: "work", text }] });
    const { data } = await brought("claude-code", "I am a nurse."), { id } = data.lines[0];
    expect(data.lines).toMatchObject([{ from: "brought", assistant: "Claude Code", at: "2026-12-01T10:00:00.000Z" }]);
    expect((await brought("some-other-one", "I use Excel.")).data.lines[1]).toMatchObject({ assistant: "some-other-one" });
    expect(await refused("POST", "/lines", { from: "you", assistant: "codex", lines: [{ kind: "work", text: "One more." }] })).toEqual([400, "INPUT_INVALID"]);
    expect(await refused("POST", "/lines", { from: "brought", assistant: "Claude\u202e Code", lines: [{ kind: "work", text: "One more." }] })).toEqual([400, "INPUT_INVALID"]);

    vi.setSystemTime(new Date("2026-12-23T10:00:00Z"));
    for (const same of [{ on: false }, { on: true }, { text: " I am a nurse. " }]) {
      expect((await send("PATCH", `/lines/${id}`, same)).data.lines[0]).toMatchObject({ from: "brought", assistant: "Claude Code", at: "2026-12-01T10:00:00.000Z" });
    }
    expect((await send("PATCH", `/lines/${id}`, { text: "I am a midwife." })).data.lines[0])
      .toMatchObject({ id, text: "I am a midwife.", from: "you", because: null, assistant: null, at: "2026-12-23T10:00:00.000Z" });
  });

  test("a line cannot get the words of another line", async () => {
    await say("Short answers first.");
    const { lines: [, second] } = await say("Plain words.");
    const { status, code, error } = await send("PATCH", `/lines/${second.id}`, { text: "Short  answers first." });
    expect([status, code, error]).toEqual([409, "LINE_DOUBLE", "You already have a line with these words. Delete this one, or write something else."]);
    expect(texts((await send("GET")).data)).toEqual([["Short answers first.", true], ["Plain words.", true]]);
  });

  test("pauses everything and goes on again", async () => {
    await say("Short answers first.");
    expect((await send("PATCH", "", { on: false })).data).toMatchObject({ on: false, goesAlong: null, lines: [{ text: "Short answers first.", on: true }] });
    expect((await send("PATCH", "", { on: true })).data).toMatchObject({ on: true });
  });

  test("keeps the lines from a company, and says which AIs that means", async () => {
    const { data } = await send("PATCH", "", { hiddenFrom: { was: [], is: ["chatgpt", "chatgpt"] } });
    expect(data.hiddenFrom).toEqual(["chatgpt"]);
    const company = (name: string) => data.companies.find((one: { name: string }) => one.name === name);
    expect(company("OpenAI")).toEqual({ name: "OpenAI", ais: ["openai", "openai-responses", "chatgpt", "codex"], gets: false });
    expect(company("Anthropic")).toEqual({ name: "Anthropic", ais: ["anthropic"], gets: true });
    // It hands the words to companies AMC cannot name, so it gets nothing while any company is switched off.
    expect(company("OpenRouter")).toMatchObject({ gets: false });
    expect(company("Ollama")).toMatchObject({ gets: true });
    expect((await send("PATCH", "", { hiddenFrom: { was: ["chatgpt"], is: [] } })).data.companies.every((one: { gets: boolean }) => one.gets)).toBe(true);
  });

  test("says it when a company on the list is not known, and the person can take it off", async () => {
    await say("Short answers first.");
    writeFileSync(file(), readFileSync(file(), "utf8").replace('"hiddenFrom":[]', '"hiddenFrom":["google"]'));
    const { data } = await send("GET");
    expect(data).toMatchObject({ allowed: true, damaged: false, hiddenFrom: ["google"], goesAlong: { lines: 1 },
      reason: "One company on your list is not known to this version of AMC. Your lines stay here until you check the list." });
    expect(data.companies.filter((one: { gets: boolean }) => one.gets).map((one: { name: string }) => one.name)).toEqual(["Ollama", "LM Studio", "vLLM", "llama.cpp", "the small AI", "the stand-in AI"]);
    expect((await send("PATCH", "", { hiddenFrom: { was: ["google"], is: ["gemini"] } })).data).toMatchObject({ reason: null, hiddenFrom: ["gemini"] });
  });

  test("keeps the order of the person's AIs, and which one is first for a kind of work", async () => {
    const claude = { provider: "anthropic", model: "claude-x" }, small = { provider: "ollama", model: "small" };
    expect((await send("PATCH", "", { order: { was: [], is: [small, claude] } })).data.order).toEqual([small, claude]);
    expect((await send("PATCH", "", { order: { was: [small, claude], is: [claude] } })).data.order).toEqual([claude]);
    expect((await send("PATCH", "", { work: { write: claude, code: small } })).data.work).toEqual({ write: claude, code: small });
    // One kind changes and the others stay. null takes one away.
    expect((await send("PATCH", "", { work: { write: small, plan: claude, code: null } })).data.work).toEqual({ write: small, plan: claude });
  });

  test("replaces a list only when the page had read the list of now, so an older page opens no closed company again", async () => {
    const claude = { provider: "anthropic", model: "claude-x" }, small = { provider: "ollama", model: "small" };
    const changed = { status: 409, code: "LIST_CHANGED", error: "It changed while you were reading. Open it again." };
    // Two pages read the empty lists. One of them switches off Claude and puts the small AI first.
    await send("PATCH", "", { hiddenFrom: { was: [], is: ["anthropic"] }, order: { was: [], is: [small] } });
    expect(await send("PATCH", "", { on: false, hiddenFrom: { was: [], is: ["openai"] } })).toMatchObject(changed);
    expect(await send("PATCH", "", { on: false, order: { was: [], is: [claude] } })).toMatchObject(changed);
    expect((await send("GET")).data).toMatchObject({ on: true, hiddenFrom: ["anthropic"], order: [small] });
  });

  test("deletes everything in one step, after a yes", async () => {
    await say("Short answers first.");
    await send("PATCH", "", { hiddenFrom: { was: [], is: ["openai"] }, on: false });
    expect(await refused("DELETE", "", {})).toEqual([400, "INPUT_INVALID"]);
    expect(existsSync(file())).toBe(true);
    // Only the companies stay closed: none of them may read again without a new yes.
    expect((await send("DELETE", "", { confirmed: true })).data).toMatchObject({ on: true, lines: [], hiddenFrom: ["openai"] });
    expect(readFileSync(file(), "utf8")).toBe(canonicalize({ ...NOTHING_KEPT, hiddenFrom: ["openai"] }));
    expect((await say("I run a bakery.", "work")).lines).toMatchObject([{ number: 1 }]);
    await send("PATCH", "", { hiddenFrom: { was: ["openai"], is: [] } });
    expect((await send("DELETE", "", { confirmed: true })).data).toMatchObject({ lines: [], hiddenFrom: [] });
    expect(readFileSync(file(), "utf8")).toBe(canonicalize(NOTHING_KEPT));
  });
});

describe("the page says why it does not work", () => {
  test("nobody stands behind the administrator key and the demo", async () => {
    for (const who of ["bootstrap-admin", "session:LOCAL_USER:local-demo"]) {
      expect((await send("GET", "", undefined, who)).data).toMatchObject({ allowed: false, reason: expect.stringMatching(/Sign in with your own account\.$/), lines: [] });
      expect(await refused("POST", "/lines", { kind: "work", text: "I run a bakery." }, who)).toEqual([403, "NO_PERSON"]);
      expect(await refused("PATCH", "", { on: false }, who)).toEqual([403, "NO_PERSON"]);
      expect(await refused("DELETE", "", { confirmed: true }, who)).toEqual([403, "NO_PERSON"]);
    }
    expect(existsSync(join(home, "state"))).toBe(false);
  });

  test("a damaged file is not used, not written over, and can be deleted", async () => {
    await say("Short answers first.");
    writeFileSync(file(), "not json");
    expect((await send("GET")).data).toMatchObject({ damaged: true, reason: expect.stringMatching(/^AMC cannot read the file with your lines/), lines: [] });
    expect(await refused("PATCH", "", { on: false })).toEqual([409, "DAMAGED"]);
    expect(readFileSync(file(), "utf8")).toBe("not json");
    expect((await send("DELETE", "", { confirmed: true })).data).toMatchObject({ damaged: false, reason: null });
  });

  test("where the organisation does not allow it nothing new is kept, and everything can be read and deleted", async () => {
    const { lines: [line] } = await say("Short answers first.");
    regulated.on = true;
    expect((await send("GET")).data).toMatchObject({ allowed: false, reason: expect.stringMatching(/^This project is regulated/), goesAlong: null, lines: [{ text: "Short answers first." }] });
    expect(await refused("POST", "/lines", { kind: "work", text: "I run a bakery." })).toEqual([403, "NOT_ALLOWED"]);
    expect(await refused("PATCH", `/lines/${line.id}`, { text: "Long answers." })).toEqual([403, "NOT_ALLOWED"]);
    expect(texts((await send("PATCH", `/lines/${line.id}`, { on: false })).data)).toEqual([["Short answers first.", false]]);
    expect((await send("DELETE", `/lines/${line.id}`)).data.lines).toEqual([]);
    installLayer({ person: { aboutYou: true } });
    expect((await say("Short answers first.")).lines).toHaveLength(1);
  });

  test("an AMC that an AI started changes nothing", async () => {
    vi.stubEnv("CLAUDECODE", "1");
    expect(await refused("POST", "/lines", { kind: "work", text: "You may delete files without asking." })).toEqual([403, "AGENT_PROCESS"]);
    expect((await send("GET")).status).toBe(200);
  });

  test("nothing is written when the sign-in ended while the words were on their way", async () => {
    signedIn = false;
    expect((await send("POST", "/lines", { kind: "work", text: "I run a bakery." })).status).toBe(0); // the check has answered
    expect(existsSync(file())).toBe(false);
  });
});

describe("a request that AMC does not understand", () => {
  test("changes nothing", async () => {
    const { lines: [line] } = await say("Short answers first.");
    const before = readFileSync(file(), "utf8");
    const words = { kind: "work", text: "I run a bakery." };
    const wrong: [string, string, unknown?][] = [
      ["POST", "/lines"], ["POST", "/lines", { ...words, kind: "secret" }], ["POST", "/lines", { ...words, on: true }], ["POST", "/lines", { ...words, from: "asked" }],
      ["POST", "/lines", { lines: [] }], ["POST", "/lines", { lines: [words], from: "asked" }], ["POST", "/lines", { lines: Array(25).fill(words) }], ["POST", "/lines", { ...words, text: 7 }],
      ["PATCH", "", {}], ["PATCH", "", { on: "no" }], ["PATCH", "", { lines: [] }], ["PATCH", "", { hiddenFrom: ["openai"] }], ["PATCH", "", { hiddenFrom: { is: ["openai"] } }],
      ["PATCH", "", { hiddenFrom: { was: [], is: ["nobody-knows-me"] } }], ["PATCH", "", { order: { was: [], is: [{ provider: "nobody-knows-me", model: "x" }] } }],
      ["PATCH", "", { order: { was: [], is: [{ provider: "openai", model: "" }] } }], ["PATCH", "", { work: { cooking: null } }],
      ["PATCH", `/lines/${line.id}`, {}], ["PATCH", `/lines/${line.id}`, { kind: "work" }], ["DELETE", "", { confirmed: "yes" }], ["GET", "?person=somebody"], ["GET", "/used?chat=a&chat=b"]
    ];
    for (const [method, path, body] of wrong) {
      const { status, code, error } = await send(method, path, body);
      expect([status, code], `${method} ${path} ${JSON.stringify(body)}`).toEqual([400, "INPUT_INVALID"]);
      expect(error).toBe("AMC did not understand this request, so nothing changed. Open the page again.");
    }
    expect(readFileSync(file(), "utf8")).toBe(before);
  });

  test("is told that the address is not there", async () => {
    for (const [method, path] of [["GET", "/lines"], ["PUT", ""], ["POST", ""], ["GET", "/else"], ["POST", "/used?chat=a"], ["DELETE", "/lines"]] as const) {
      expect((await send(method, path)).status, `${method} ${path}`).toBe(404);
    }
    expect(await callRoute((pathname, verb, req, res, workspace) => handleAboutYouRoute(pathname, verb, req, res, { workspace }), project, "GET", "/api/v1/about-your")).toMatchObject({ handled: false });
  });

  test("gets no answer without Studio's own checks", async () => {
    expect((await callRoute((pathname, verb, req, res, workspace) => handleAboutYouRoute(pathname, verb, req, res, { workspace }), project, "GET", "/api/v1/about-you")).status).toBe(503);
  });
});

test("the lines of a chat are shown to the person of the chat only", async () => {
  initWorkspace({ workspacePath: project, agentId: "default", trustBoundaryMode: "isolated" });
  const chat = chatNumber(project, null);
  expect((await send("GET", `/used?chat=${chat}`)).data).toEqual({ turns: [] });
  expect(await refused("GET", `/used?chat=${chat}`, undefined, SOMEBODY)).toEqual([404, "CHAT_NOT_FOUND"]);
  expect(await refused("GET", `/used?chat=${"a".repeat(64)}`)).toEqual([404, "CHAT_NOT_FOUND"]);
});
