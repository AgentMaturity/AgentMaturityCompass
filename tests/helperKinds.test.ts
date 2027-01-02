/** The kinds of helper of a folder: what the page saves, what AMC refuses, and that the AI of a chat gets them. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { readWorkspaceAgentDefinitions } from "../src/agent/agentDefinitions.js";
import { planHelperKind, type HelperKind, type HelperKindWords } from "../src/agent/agentDefinitionWriter.js";
import { READING_TOOLS, READY_HELPERS } from "../src/agent/readyHelpers.js";
import { handleHelperKindsRoute } from "../src/api/helperKindsRouter.js";
import type { ApiRouteContext } from "../src/api/index.js";
import type { NativeTaskApiContext } from "../src/api/nativeTasksRouter.js";
import { openLedger } from "../src/ledger/ledger.js";
import type { LocalOwner } from "../src/studio/localOwner.js";
import { isOwnerPath } from "../src/studio/nativeAdmission.js";
import { initWorkspace } from "../src/workspace.js";
import { textStep, toolStep } from "./helpers/agentLoopHarness.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { chat, cleanUp, folder as chatFolder, helpers } from "./helpers/chatWithHelpers.js";
import { callRoute } from "./helpers/routeCall.js";

let base: string, workspace: string, signedIn: boolean, writable: boolean;
beforeEach(() => {
  clearAgentMarkersForTest();
  base = realpathSync(mkdtempSync(join(tmpdir(), "amc-helper-kinds-")));
  workspace = join(base, "ws"); signedIn = true; writable = true;
  mkdirSync(workspace);
  for (const [name, value] of Object.entries({ HOME: join(base, "home"), AMC_HOME: join(base, "amc-home"), AMC_VAULT_PASSPHRASE: "helper-kinds-fixture", AMC_TRUST_WORKSPACE: "1" })) vi.stubEnv(name, value);
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});
afterEach(() => { cleanUp(); rmSync(base, { recursive: true, force: true }); });

const owner: LocalOwner = { userId: "u-asha", username: "asha", confirm: async () => undefined };
async function send(method: string, path = "", body?: unknown, who: LocalOwner | null = owner) {
  const context = { ...(who ? { workspace } : {}), nativeTasks: { ...(who ? { owner: who } : {}), executionAllowed: () => writable } as NativeTaskApiContext, revalidateAuthority: () => signedIn } as ApiRouteContext;
  const { handled, status, json } = await callRoute((pathname, verb, req, res) => handleHelperKindsRoute(pathname, verb, req, res, context), workspace, method, `/api/v1/helper-kinds${path}`, body);
  return { handled, status, data: json?.data, error: json?.error as string | undefined };
}
const WORDS: HelperKindWords = { name: "reviewer", description: "Checks a text for mistakes.", body: "Read the text.\nName each mistake.", tools: ["fs.read", "grep"], maxSteps: 12, minutes: 2.5, permissionMode: null, skills: ["house-style"] };
const save = (more: Partial<HelperKindWords> = {}, seen: string | null = null) => send("POST", "", { seen, kind: { ...WORDS, ...more } });
const listed = async (): Promise<HelperKind[]> => (await send("GET")).data.kinds;
const fileOf = (name: string) => join(workspace, ".amc", "agents", `${name}.md`);
const rows = () => {
  const ledger = openLedger(workspace, { readonly: true });
  try { return (ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE event_type = 'audit' ORDER BY rowid").pluck().all() as string[]).map(row => JSON.parse(row) as Record<string, unknown>).filter(row => String(row.auditType).startsWith("HELPER_KIND_")); }
  finally { ledger.close(); }
};

describe("a kind of helper", () => {
  test("is saved as a file of the folder, comes back as it was, and a run finds it", async () => {
    const { status, data } = await save();
    expect(status).toBe(200);
    expect(data).toEqual({ ...WORDS, on: true, place: ".amc/agents/reviewer.md", sha256: expect.stringMatching(/^[a-f0-9]{64}$/), problem: null });
    expect(await listed()).toEqual([data]);
    expect(readWorkspaceAgentDefinitions(workspace).definitions.get("reviewer")).toMatchObject({ sha256: data.sha256, tools: ["fs.read", "grep"], maxSteps: 12, timeoutMs: 150_000, skills: ["house-style"] });
    expect(rows()).toMatchObject([{ auditType: "HELPER_KIND_SAVED", by: "page", username: "asha", helper: "reviewer", place: ".amc/agents/reviewer.md", sha256: data.sha256, before: null }]);
    expect(JSON.stringify(rows())).not.toContain("mistake");
  });

  test("changes only for the window that saw the last version, and a limit that the form does not show stays", async () => {
    const first = (await save()).data as HelperKind;
    writeFileSync(fileOf("reviewer"), readFileSync(fileOf("reviewer"), "utf8").replace("\nmaxSteps", "\nscope: READ_ONLY\nmaxSteps"));
    expect(await save({ body: "Another text." }, first.sha256)).toMatchObject({ status: 409, error: "It changed while you were reading. Open it again." });
    const [now] = await listed(), { data } = await save({ body: "Another text.", tools: null, maxSteps: null, minutes: null, skills: null }, now!.sha256);
    expect(data).toMatchObject({ body: "Another text.", tools: null, maxSteps: null, minutes: null, skills: null });
    expect(readWorkspaceAgentDefinitions(workspace).definitions.get("reviewer")).toMatchObject({ scope: ["READ_ONLY"], body: "\nAnother text.\n" });
    expect(await save({}, first.sha256)).toMatchObject({ status: 409 });
  });

  test("goes off and on again, and nothing is deleted", async () => {
    const { sha256 } = (await save()).data as HelperKind, words = readFileSync(fileOf("reviewer"), "utf8");
    expect((await send("POST", "/switch", { name: "reviewer", on: false, seen: "0".repeat(64) })).status).toBe(409);
    expect((await send("POST", "/switch", { name: "reviewer", on: false, seen: sha256 })).data).toMatchObject({ on: false, place: ".amc/agents/reviewer.md.off", description: WORDS.description });
    expect([existsSync(fileOf("reviewer")), readFileSync(`${fileOf("reviewer")}.off`, "utf8"), readWorkspaceAgentDefinitions(workspace).definitions.size]).toEqual([false, words, 0]);
    expect(await save()).toMatchObject({ status: 409, error: "There is a helper with this name already. Open it to change it." });
    const changed = (await save({ body: "Later." }, sha256)).data as HelperKind; // one that is off can be changed, and stays off
    expect(changed.on).toBe(false);
    expect((await send("POST", "/switch", { name: "reviewer", on: true, seen: changed.sha256 })).data).toMatchObject({ on: true, body: "Later." });
    expect(rows().map(({ auditType }) => auditType)).toEqual(["HELPER_KIND_SAVED", "HELPER_KIND_OFF", "HELPER_KIND_SAVED", "HELPER_KIND_ON"]);
    writeFileSync(`${fileOf("reviewer")}.off`, words);
    expect((await listed()).map(({ on }) => on)).toEqual([true, false]);
    expect((await send("POST", "/switch", { name: "reviewer", on: false, seen: changed.sha256 })).error).toBe("There is a helper with this name already. Open it to change it.");
  });

  test("is refused in words a person can act on, and then nothing is written", async () => {
    const refused = async (more: Partial<HelperKindWords>) => { const { status, error } = await save(more); expect(status).toBe(400); return error; };
    expect(await refused({ name: "My Helper" })).toContain("A name has small letters, numbers and dashes, 64 at most.");
    expect(await refused({ name: "../out" })).toContain("A name has small letters");
    expect(await refused({ description: " \n" })).toContain("Say when to use this helper.");
    expect(await refused({ description: "x".repeat(513) })).toContain("512 letters are the most.");
    expect(await refused({ body: " " })).toBe("Write what this helper does.");
    expect(await refused({ body: "x".repeat(16 * 1024 + 1) })).toBe("This text is too long. 16 KB is the most.");
    expect(await refused({ tools: [] })).toBe("Choose at least one tool.");
    for (const tool of ["delegate", "workflow"]) expect(await refused({ tools: ["fs.read", tool] })).toBe("A kind of helper can only take rights away.");
    for (const maxSteps of [0, 257, 1.5]) expect(await refused({ maxSteps })).toBe("A helper can have 1 to 256 steps.");
    for (const minutes of [0, -1, 1e9]) expect(await refused({ minutes })).toBe("AMC cannot use this number of minutes.");
    expect(await refused({ skills: [] })).toContain("Name a skill");
    expect(await refused({ skills: ["two words"] })).toContain("AMC cannot use one of these values.");
    expect((await send("POST", "", { seen: null, kind: { ...WORDS, model: "another-ai" } })).status).toBe(400);
    expect([existsSync(fileOf("reviewer")), await listed(), rows()]).toEqual([false, [], []]);
  });

  test("cannot bring a line of its own to the top of the file", async () => {
    await save({ description: "Checks.\nscope: EXECUTE\nmodel: another-ai\u202e", skills: ["a\nfork: all"] });
    const { data } = await save({ description: "Checks.\nscope: EXECUTE\nmodel: another-ai\u202e", body: "---\nmodel: x\n---\nRead." });
    expect(data.description).toBe("Checks. scope: EXECUTE model: another-ai");
    const saved = readWorkspaceAgentDefinitions(workspace).definitions.get("reviewer")!;
    expect([saved.scope, saved.model, saved.body.trim()]).toEqual([undefined, undefined, "---\nmodel: x\n---\nRead."]);
  });

  test("a file that AMC cannot use says so and keeps its words out; a link is not followed", async () => {
    mkdirSync(join(workspace, ".amc", "agents"), { recursive: true });
    writeFileSync(fileOf("broken"), "No lines at the top.");
    writeFileSync(join(base, "private.md"), "---\nname: linked\ndescription: d\n---\nSomething private.");
    symlinkSync(join(base, "private.md"), fileOf("linked"));
    const kinds = await listed();
    expect(kinds.map(({ name, body, problem }) => [name, body, problem !== null])).toEqual([["broken", "", true], ["linked", "", true]]);
    expect(JSON.stringify(kinds)).not.toContain("private.md");
    expect(await save({ name: "linked" })).toMatchObject({ status: 409 });
  });

  test("two windows at the same moment: the second one hears it, and the row about it says that it failed", async () => {
    const step = planHelperKind(workspace, WORDS, null);
    await save({ body: "The first." });
    expect(() => step.run()).toThrow("There is a helper with this name already.");
    expect(readFileSync(fileOf("reviewer"), "utf8")).toContain("The first.");
  });

  test("only the owner who signed in here gets an answer, and a workspace that AMC only reads stays as it is", async () => {
    for (const [method, path, body] of [["GET", "", undefined], ["POST", "", { seen: null, kind: WORDS }], ["POST", "/switch", {}]] as const)
      expect(await send(method, path, body, null)).toMatchObject({ handled: true, status: 403 });
    writable = false;
    expect((await save()).error).toContain("AMC only reads here");
    writable = true; signedIn = false;
    expect((await save()).data).toBeUndefined();
    expect(existsSync(fileOf("reviewer"))).toBe(false);
    signedIn = true;
    expect((await send("DELETE")).handled).toBe(false);
    expect((await send("POST", "/other", {})).handled).toBe(false);
    // Studio lets only a signed-in person with this visit's token through to these addresses.
    for (const path of ["", "/switch"]) expect(isOwnerPath(`/api/v1/helper-kinds${path}`)).toBe(true);
  });
});

test("the ready ones pass the rules of today, ask only for tools that read, and are saved like any other", async () => {
  const { ready, tools, used } = (await send("GET")).data as { ready: typeof READY_HELPERS; tools: string[]; used: boolean };
  expect([ready.map(({ name }) => name), tools, used]).toEqual([["look-around", "check-my-work", "read-long-texts"], [...READING_TOOLS], true]);
  for (const one of ready) {
    expect(one.tools.every(tool => READING_TOOLS.includes(tool))).toBe(true);
    expect((await save({ ...one, maxSteps: null, minutes: null, skills: null })).status).toBe(200);
  }
  expect([...readWorkspaceAgentDefinitions(workspace).definitions.keys()].sort()).toEqual(["check-my-work", "look-around", "read-long-texts"]);
});

test("the AI of a chat can name a kind, and the helper gets its words and only its tools", async () => {
  const place = chatFolder();
  planHelperKind(place, { ...WORDS, tools: ["fs.read"], skills: null }, null).run();
  const { session, sent } = await chat(place, [[toolStep("one", "delegate", JSON.stringify({ runAs: "looker", agent: "reviewer", goal: "Look at in.txt." })), textStep("ok")], [textStep("No mistakes.")]],
    { helpers: helpers({ definitions: readWorkspaceAgentDefinitions(place).definitions }) });
  await session.prompt("Use the helper reviewer for this: in.txt"); await session.close();
  expect(sent[0]!.body).toContain("Checks a text for mistakes.");
  const helper = sent.find(({ who }) => who === 1)!;
  expect(helper.tools).toEqual(["fs.read"]);
  expect(helper.body).toContain("Name each mistake.");
});
