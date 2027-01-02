/** `--set name=value`: a chat setting for one start of `amc ask` or `amc chat`. */
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
vi.mock("../../src/setup/nativeInteractiveCommandAudit.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../src/setup/nativeInteractiveCommandAudit.js")>(), runNativeInteractiveCommand: async (_input: unknown, run: () => Promise<unknown>) => run() }));
// The rules of the folder let the AI ask helpers.
vi.mock("../../src/studio/helpersOfChat.js", async original => ({ ...await original<typeof import("../../src/studio/helpersOfChat.js")>(), helpersRefusal: () => null }));
vi.mock("node:readline", async original => (await import("../helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("../helpers/terminalChat.js")).silentAi(await original()));

import { Command } from "commander";
import { registerAgentCommands } from "../../src/cli-agent-commands.js";
import { assertForOneStart, asSwitches, forOneStart } from "../../src/cli/ask/forOneStart.js";
import { keptView } from "../../src/settings/keptSettings.js";
import { settingAt, SETTING_IDS } from "../../src/settings/register.js";
import { changeSettings, settingsOf } from "../../src/settings/settingsStore.js";
import type { SettingControl, SettingValue } from "../../src/settings/settingTypes.js";
import { chatCommandLimits, chatHelpers, chatRoom, toldInChat, usualLimits, usualSteps, usualThinking } from "../../src/setup/nativeChatDefaults.js";
import { saveChatSettings, type ChatSettings } from "../../src/setup/nativeChatInput.js";
import { runNativeInteractiveSession, type NativeChatOptions } from "../../src/setup/nativeInteractiveSession.js";
import { initWorkspace } from "../../src/workspace.js";
import { THIS_COMPUTER } from "../../src/you/personalFile.js";
import { installLayer } from "../helpers/managedLayer.js";
import { seedChat } from "../helpers/recordedChat.js";
import { asTerminal, flagIn, talk } from "../helpers/terminalChat.js";
import { trustFolderForTest } from "../helpers/trustFolder.js";
import { at, ownHome } from "./home.js";

ownHome();
const CLAUDE = { provider: "anthropic", model: "claude-opus-5", tools: "none" };
const flags = (set: readonly string[], typed: { session?: string; forkFrom?: string } = {}, ai = CLAUDE): Readonly<Record<string, unknown>> => ({ ...usualThinking(at.project, { set, ...typed }, ai).flags });

/** A value of the setting that is not its default, as a person types it. */
function another(control: SettingControl): readonly [string, SettingValue] {
  switch (control.kind) {
    case "switch": return control.default ? ["off", false] : ["on", true];
    case "choice": { const value = Object.keys(control.values).find(one => one !== control.default && one !== "off")!; return [value, value]; }
    case "number": { const value = control.default === control.max ? control.min : control.max; return [String(value), value]; }
    case "text": return ["a", "a"];
    case "list": return ["example.org", ["example.org"]];
    case "map": return ["my-model=32000", { "my-model": "32000" }];
  }
}

describe("a setting for one start", () => {
  test("comes before the kept one, changes nothing that is kept, and the next start is as before", () => {
    changeSettings(THIS_COMPUTER, { "chat.effort": "low" });
    expect(flags(["chat.effort=high"])).toEqual({ effort: "high" });
    expect(flags(["chat.effort=auto"])).toEqual({});
    expect(flags(["chat.effort=high", "chat.effort=medium"])).toEqual({ effort: "medium" });
    expect(flags([])).toEqual({ effort: "low" });
    expect(settingsOf(THIS_COMPUTER).get("chat.effort")).toBe("low");
  });

  test("counts in a copy of a chat, and never in a chat that goes on", () => {
    expect(flags(["chat.effort=high"], { forkFrom: "a-chat" })).toEqual({ effort: "high" });
    expect(flags(["chat.effort=high"], { session: "a-chat" })).toEqual({});
    expect(() => { assertForOneStart(["chat.effort=high"], { session: "a-chat", thinking: false }, CLAUDE); }).toThrow("A chat that you open again works as it began.");
  });

  // A new chat setting is covered here by itself.
  test.each(SETTING_IDS.filter(id => settingAt(id).chat === true))("%s changes the start or tells the person where it works", id => {
    const [word, value] = another(settingAt(id).control);
    const set = [`${id}=${word}`];
    if (id === "chat.private") {
      expect(() => forOneStart(set)).toThrow("A private chat starts on the page Chat, with New private chat. In the terminal every chat is an ordinary one.");
      return;
    }
    if (id === "chat.helpers.may" || id === "chat.helpers.effort") {
      expect(() => forOneStart(set)).toThrow("In the terminal helpers only read, and they think like the chat. Choose this on the page Chat.");
      return;
    }
    expect(forOneStart(set)).toEqual({ [id]: value });
    if (settingAt(id).group === "helpers") {
      const helpers = (more: readonly string[]) => chatHelpers(at.project, { set: more }, "workspace").helpers;
      expect(helpers([])).toBeUndefined();
      expect(helpers(["chat.helpers=on", ...set])).toBe({ "chat.helpers": "3 5", "chat.helpers.at-once": `${word} 5`, "chat.helpers.minutes": `3 ${word}` }[id as string]);
      return;
    }
    if (id === "chat.stop-usd") {
      vi.setSystemTime(new Date("2026-12-25T12:00:00Z"));
      onTestFinished(() => { vi.useRealTimers(); });
    }
    const local = ["ai.memory-size", "chat.temperature", "chat.top-p", "chat.top-k", "chat.seed"].includes(id);
    const ai = local ? { provider: "ollama", model: "my-model", tools: "none" }
      : { ...CLAUDE, model: "claude-haiku-5-5", tools: id.startsWith("web.") ? "web" : "workspace" };
    const check = () => assertForOneStart(set, { thinking: false }, ai);
    if (id.startsWith("web.")) {
      const why = "AMC takes " + id + " only on the page Chat.";
      expect(check).toThrow(why);
      expect(() => assertForOneStart(set, { thinking: false }, CLAUDE)).toThrow(why);
      return;
    }
    check();
    if (id === "chat.style" || id === "chat.about-me") {
      const told = toldInChat(at.project, "default", null, false, set);
      expect(id === "chat.style" ? told.style : told.aboutMe).toBe(value);
      return;
    }
    const options = (typed: { set: string[] }) => ({
      ...usualThinking(at.project, typed, ai).flags, ...chatCommandLimits(at.project, typed), ...usualLimits(at.project, typed, ai),
      maxSteps: usualSteps(at.project, typed, ai.provider), maxTokens: chatRoom(at.project, "default", ai, typed)
    });
    const switches = asSwitches(options({ set }));
    expect(switches).not.toEqual(asSwitches(options({ set: [] })));
    if (id === "chat.stop-usd") {
      expect(switches).toContain("max-cost-usd:" + word);
      const openai = { provider: "openai", model: "gpt-4o", tools: "none" };
      assertForOneStart(set, { thinking: false }, openai);
      expect(asSwitches(usualLimits(at.project, { set }, openai))).toContain("max-cost-usd:" + word);
      expect(() => assertForOneStart(set, { thinking: false }, { ...CLAUDE, model: "no-quoted-price" })).toThrow("AMC does not know what this AI costs.");
    }
    const valueOf = (flag: string) => switches.includes(flag) ? switches[switches.indexOf(flag) + 1] : undefined;
    if (id === "chat.steps") expect(valueOf("--max-steps")).toBe(word);
    if (id === "chat.max-tokens") expect(valueOf("--max-tokens")).toBe("2048");
    expect(switches.length).toBeGreaterThan(0);
    const program = new Command();
    registerAgentCommands(program, { log: () => undefined, error: () => undefined, fail: () => undefined, exit: () => undefined });
    const run = program.commands.find(one => one.name() === "agent-loop")!.commands.find(one => one.name() === "run")!;
    for (const name of switches.filter(one => one.startsWith("--"))) expect(run.options.map(one => one.long), name).toContain(name);
  });

  test("refuses a wrong name, a wrong value and a setting that is not about one chat", () => {
    expect(() => forOneStart(["chat.efort=high"])).toThrow("AMC has no setting with the name chat.efort. Did you mean chat.effort?");
    expect(() => forOneStart(["something.else=1"])).toThrow("AMC has no setting with the name something.else. See all names with: amc settings list");
    expect(() => forOneStart(["look.theme=dark"])).toThrow("look.theme belongs to \"Look and reading\". It has no meaning for one chat.");
    expect(() => forOneStart(["chat.effort=hard"])).toThrow("AMC cannot use this value for \"How hard the AI thinks\". It can be auto, off, low, medium, high, xhigh, max.");
    for (const word of ["chat.effort", "=high", ""]) expect(() => forOneStart([word]), word).toThrow("Type a name, = and a value behind --set");
    expect(() => { assertForOneStart(["chat.effort=high"], { thinking: true }, CLAUDE); }).toThrow("Say once how hard the AI thinks");
    for (const model of [null, "amc-stub-1"]) {
      expect(() => assertForOneStart(["chat.effort=high"], { thinking: false }, { provider: "stub", model, tools: "none" })).toThrow('This AI cannot use "Hard"');
    }
    const deepseek = { provider: "deepseek", model: "deepseek-chat", tools: "none" };
    expect(() => { assertForOneStart(["chat.effort=high"], { thinking: false }, deepseek); }).not.toThrow();
    expect(() => { assertForOneStart(["chat.effort=medium"], { thinking: false }, deepseek); }).toThrow('This AI cannot use "Medium"');
    expect(() => { assertForOneStart(["chat.effort=off"], { thinking: false }, deepseek); }).not.toThrow();
    initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
    expect(() => forOneStart([`${keptView(at.project).settings[0]!.id}=1`])).toThrow("counts for everybody in this folder, not for one chat.");
  });

  test("what the organisation set stays", () => {
    installLayer({ person: { settings: { "chat.effort": "low" } } });
    expect(() => forOneStart(["chat.effort=high"])).toThrow("Your organisation set \"How hard the AI thinks\" for this computer.");
    expect(flags([])).toEqual({ effort: "low" });
  });

  test("a chat that began with helpers has none once the organisation switched them off", () => {
    saveChatSettings(at.project, "a-chat", { provider: "anthropic", model: "claude-opus-5", tools: "workspace", helpers: "3 5" } as ChatSettings);
    expect(chatHelpers(at.project, { session: "a-chat" }, "workspace")).toEqual({ helpers: "3 5" });
    installLayer({ person: { settings: { "chat.helpers": false } } });
    for (const from of [{ session: "a-chat" }, { forkFrom: "a-chat" }]) {
      expect(chatHelpers(at.project, from, "workspace")).toEqual({ note: "This chat has no helpers. Your organisation switched them off." });
    }
  });
});

describe("amc chat --set", () => {
  asTerminal();
  beforeEach(() => {
    initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
    trustFolderForTest(at.project);
  });
  const chat = (answers: readonly string[], more: Partial<NativeChatOptions>) => talk(runNativeInteractiveSession, at, answers, { provider: "anthropic", model: "claude-opus-5", ...more });

  test("counts for the whole chat, also with another model and after /clear", async () => {
    changeSettings(THIS_COMPUTER, { "chat.effort": "low" });
    expect(flagIn(await chat(["Hello", "/model claude-sonnet-5", "Again", "/clear", "New"], { set: ["chat.effort=high"] }), "--effort")).toEqual(["high", "high", "high"]);
    expect(flagIn(await chat(["Hello"], {}), "--effort")).toEqual(["low"]);
  }, 60_000);

  test("Haiku leaves out high effort and explains why", async () => {
    const talked = await chat(["Hello", "/model claude-haiku-4-5", "Again", "/model claude-opus-5", "And again"], { set: ["chat.effort=high"] });
    expect(flagIn(talked, "--effort")).toEqual(["high", undefined, "high"]);
    expect(talked.said).toContain('The choice for this chat "Hard" does not count here.');
  }, 60_000);

  test("a level explicitly chosen for one chat goes along to a model with unknown levels", async () => {
    const talked = await chat(["Hello", "/model a-new-claude", "Again", "/model claude-opus-5", "And again"], { set: ["chat.effort=high"] });
    expect(flagIn(talked, "--effort")).toEqual(["high", "high", "high"]);
    expect(talked.said).not.toContain('The choice for this chat "Hard" does not count here.');
  }, 60_000);

  test("another model that cannot take the level goes on without it, and the person reads why", async () => {
    const talked = await chat(["Hello", "/model claude-opus-5-5", "Again", "/model claude-opus-5", "And again"], { set: ["chat.effort=off"] });
    expect(flagIn(talked, "--effort")).toEqual(["off", undefined, "off"]);
    expect(talked.said).toContain('The choice for this chat "No thinking" does not count here.');
  }, 60_000);

  test("keeps the level when the person opens the chat again", async () => {
    seedChat(at.project, "session-1", "Hello", "OK");
    expect(flagIn(await chat(["Hello"], { set: ["chat.effort=high"] }), "--effort")).toEqual(["high"]);
    expect(flagIn(await chat(["Again"], { session: "session-1" }), "--effort")).toEqual(["high"]);
  }, 60_000);

  test.each([
    [{ tools: "workspace", delegate: false }, "Say once whether the AI may use helpers: with --set chat.helpers, or with the other switch."],
    [{ tools: "workspace", delegate: true }, "Say once whether the AI may use helpers: with --set chat.helpers, or with the other switch."],
    [{ tools: "none" }, "Helpers read the files of a folder. Start a chat with a folder first."]
  ] as const)("a conflicting helper choice stops before asking the AI (%j)", async (flags, sentence) => {
    const { runs, problems } = await chat(["Hello"], { ...flags, set: ["chat.helpers=on"] });
    expect(runs).toEqual([]);
    expect(problems).toEqual([sentence, "failed"]);
  });

  test("opening a chat again keeps the answer length, step limit and choice to never shorten", async () => {
    seedChat(at.project, "session-1", "Hello", "OK");
    const start = await chat(["Hello"], { set: ["chat.max-tokens=short", "chat.steps=7", "chat.shorten=never"] });
    const again = await chat(["Again"], { session: "session-1" });
    for (const turn of [start, again]) {
      expect(flagIn(turn, "--max-tokens")).toEqual(["2048"]);
      expect(flagIn(turn, "--max-steps")).toEqual(["7"]);
      expect(turn.runs[0]).toContain("--no-auto-compact");
    }
  });

  test("says before the first question what it cannot do", async () => {
    const { runs, problems } = await chat(["Hello"], { set: ["chat.efort=high"] });
    expect([runs, problems]).toEqual([[], ["AMC has no setting with the name chat.efort. Did you mean chat.effort?", "failed"]]);
  }, 60_000);
});

import { chatSummary } from "../../src/setup/nativeChatDefaults.js";
import { withHelpers } from "../../src/setup/nativeChatProfile.js";

test("a new AI takes the thinking choice and a resumed chat keeps its own", () => {
  changeSettings(THIS_COMPUTER, { "chat.summary": "always" });
  saveChatSettings(at.project, "earlier", { ...CLAUDE } as ChatSettings);
  expect(chatSummary(at.project, {}, CLAUDE)).toBe("always");
  expect(chatSummary(at.project, { session: "earlier" }, CLAUDE)).toBeUndefined();
  expect(chatSummary(at.project, { forkFrom: "earlier" }, { ...CLAUDE, provider: "gemini", model: "gemini-2.5-pro" })).toBe("always");
  expect(chatSummary(at.project, {}, { ...CLAUDE, provider: "ollama" })).toBeUndefined();
  expect(flags(["chat.summary=never"])).toMatchObject({ thinkingSummary: "never" });
});

test("a helper choice lasts for one start and needs the folder tools", () => {
  changeSettings(THIS_COMPUTER, { "chat.helpers": true });
  const set = ["chat.helpers=on"];
  expect(chatHelpers(at.project, {}, "workspace")).toEqual({ helpers: "3 5" });
  expect(chatHelpers(at.project, { set: ["chat.helpers=off"] }, "workspace")).toEqual({});
  expect(chatHelpers(at.project, {}, "none")).toEqual({});
  expect(chatHelpers(at.project, { helpers: "none" }, "workspace")).toEqual({});
  expect(() => chatHelpers(at.project, { set, helpers: "none" }, "workspace")).toThrow("Say once whether the AI may use helpers");
  expect(() => chatHelpers(at.project, { set }, "none")).toThrow("Helpers read in your folder. Add --tools workspace.");
  expect(() => chatHelpers(at.project, { set, onlyTools: "fs.read" }, "workspace")).toThrow("This chat has its own list of tools");
});

test("the chat keeps its helper choice and each run limits helpers to reading", () => {
  const switches = ["--no-delegate", "--plan"];
  expect(withHelpers(switches, undefined)).toEqual(switches);
  expect(withHelpers(switches, "2 4", "chat")).toEqual(["--plan"]);
  expect(withHelpers(switches, "2 4", "run")).toEqual(["--plan", "--delegate", "--delegate-provider=in-process", "--max-delegation-depth=1",
    "--max-active-children=2", "--delegate-scope=READ_ONLY", "--delegate-stop=timeout-ms:240000"]);
});
