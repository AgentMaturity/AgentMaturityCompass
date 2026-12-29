/** `amc settings`: the settings of the person at the terminal, with the file and the rules of the page. */
import { existsSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());

import { initUsersConfig, usersConfigPath } from "../../src/auth/authApi.js";
import { registerSettingsCommands, shown, typed } from "../../src/cli-settings-commands.js";
import { SETTING_IDS as EVERY } from "../../src/settings/register.js";
import { settingsOf } from "../../src/settings/settingsStore.js";
import type { SettingControl, SettingValue } from "../../src/settings/settingTypes.js";
import { initWorkspace } from "../../src/workspace.js";
import { THIS_COMPUTER } from "../../src/you/personalFile.js";
import { installLayer } from "../helpers/managedLayer.js";
import { at, file, leave, ownHome, stored } from "./home.js";

/** A private chat is a choice for one chat, so no list of settings has it. */
const SETTING_IDS = EVERY.filter(id => id !== "chat.private");
ownHome();
beforeEach(() => { vi.spyOn(process, "cwd").mockImplementation(() => at.project); });
afterEach(() => { process.exitCode = undefined; });

/** What the person reads after one command, and whether it says that it worked. */
async function amcSettings(...words: string[]): Promise<{ said: string; problem: string; failed: boolean }> {
  const said: string[] = [], problem: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((line: unknown) => { said.push(String(line)); });
  const error = vi.spyOn(console, "error").mockImplementation((line: unknown) => { problem.push(String(line)); });
  process.exitCode = undefined;
  const program = new Command().exitOverride();
  registerSettingsCommands(program);
  await program.parseAsync(["settings", ...words], { from: "user" });
  log.mockRestore(); error.mockRestore();
  return { said: said.join("\n"), problem: problem.join("\n"), failed: process.exitCode === 1 };
}
const refused = async (...words: string[]): Promise<string> => { const { said, problem, failed } = await amcSettings(...words); expect([said, failed], words.join(" ")).toEqual(["", true]); return problem; };

describe("amc settings", () => {
  test("says what is changed, and where to find the rest", async () => {
    const nothing = await amcSettings();
    expect(nothing).toEqual({ problem: "", failed: false, said: ["Your settings, for the terminal of this computer. An account in the browser has its own.", "You changed nothing yet.",
      `AMC has ${SETTING_IDS.length} settings. See them all: amc settings list`, "Look for one: amc settings list thinking"].join("\n") });
    await amcSettings("set", "chat.effort", "high");
    const { said } = await amcSettings();
    expect(said).toContain("chat.effort  high (Hard) · your choice\n   How hard the AI thinks. More thinking can help");
    expect(said).not.toContain("You changed nothing yet.");
    expect(said).not.toContain("look.theme  ");
  });

  test("lists all of them by group, or the ones with the words somebody looks for", async () => {
    const all = (await amcSettings("list")).said;
    expect(all).toMatch(/^Look and reading\n\nlook\.theme {2}auto \(Like your computer\)\n {3}Dark or light\. Choose the colours of AMC\.\n/);
    expect(all).toContain("\n\nChat\n\nchat.effort  auto (The AI decides)\n");
    for (const id of SETTING_IDS) expect(all).toContain(`${id}  `);
    const some = (await amcSettings("list", "Night", "colour")).said;
    expect([some.startsWith("Look and reading\n\nlook.theme  "), some.includes("look.depth"), some.includes("Chat")]).toEqual([true, false, false]);
    expect(await amcSettings("list", "wallpaper")).toEqual({ said: "No setting has the words wallpaper.", problem: "", failed: false });
  });

  test("shows one with everything it can be", async () => {
    expect((await amcSettings("get", "look.theme")).said).toBe(["look.theme  auto (Like your computer)", "   Dark or light. Choose the colours of AMC.",
      "   Choices: dark (Dark), light (Light), auto (Like your computer)", "   Without your choice: auto (Like your computer)", "   Counts: at once"].join("\n"));
    expect((await amcSettings("get", "look.glass")).said).toMatch(/^look\.glass {2}on\n.*\n {3}Without your choice: on\n {3}Counts: at once$/s);
  });

  test("changes one and puts one or all of them back", async () => {
    expect((await amcSettings("set", "look.theme", "dark")).said).toBe("look.theme  dark (Dark) · your choice\n   Dark or light. Choose the colours of AMC.");
    for (const word of ["off", "NO", "false"]) expect((await amcSettings("set", "look.glass", word)).said, word).toMatch(/^look\.glass {2}off · your choice\n/);
    expect(stored(THIS_COMPUTER)).toEqual({ "look.theme": "dark", "look.glass": false });
    expect((await amcSettings("set", "look.glass", "on")).said).toMatch(/^look\.glass {2}on\n/);
    expect((await amcSettings("reset", "look.theme")).said).toMatch(/^look\.theme {2}auto \(Like your computer\)\n/);
    expect(stored(THIS_COMPUTER)).toEqual({});
    await amcSettings("set", "look.motion", "off");
    expect((await amcSettings("reset", "--all")).said).toBe("All your settings are back to what AMC came with.");
    expect(stored(THIS_COMPUTER)).toEqual({});
  });

  test("prints JSON for a program", async () => {
    await amcSettings("set", "look.theme", "dark");
    const whole = JSON.parse((await amcSettings("--json")).said) as { settings: { id: string }[]; keeps: boolean };
    expect([whole.keeps, whole.settings.map(({ id }) => id)]).toEqual([true, SETTING_IDS]);
    for (const words of [["list", "dark", "light", "--json"], ["--json", "list", "dark", "light"]]) expect(JSON.parse((await amcSettings(...words)).said)).toMatchObject([{ id: "look.theme", value: "dark", from: "you" }, { id: "look.contrast", value: "auto", from: "default" }]);
    expect(JSON.parse((await amcSettings("get", "look.theme", "--json")).said)).toMatchObject({ id: "look.theme", value: "dark", from: "you" });
    expect(JSON.parse((await amcSettings("list", "wallpaper", "--json")).said)).toEqual([]);
  });

  test("a wrong name, a wrong value and half a command change nothing and say what is wrong", async () => {
    for (const words of [["get", "look.colour"], ["set", "look.colour", "red"], ["reset", "look.colour"]]) expect(await refused(...words)).toBe("AMC has no setting look.colour. Did you mean look.clock?");
    expect(await refused("set", "look.theme", "pink")).toBe('AMC cannot use this value for "Dark or light". It can be dark, light, auto.');
    expect(await refused("set", "look.glass", "maybe")).toBe('AMC cannot use this value for "See-through panels". It can be on or off.');
    const which = "Say which setting to put back: amc settings reset look.theme. To put everything back: amc settings reset --all";
    expect([await refused("reset"), await refused("reset", "look.theme", "--all")]).toEqual([which, which]);
    expect(existsSync(file(THIS_COMPUTER))).toBe(false);
  });

  test("no AI changes a setting, but everybody at the terminal reads them", async () => {
    vi.stubEnv("CLAUDECODE", "1");
    expect(await refused("set", "look.theme", "dark")).toBe("An AI started this AMC, so AMC does not change your settings. Start AMC yourself and try again.");
    expect(await refused("reset", "--all")).toContain("An AI started this AMC");
    expect((await amcSettings("get", "look.theme")).failed).toBe(false);
  });

  test("says what the organisation set, and what is wrong with the file", async () => {
    installLayer({ person: { settings: { "chat.effort": "low" } } });
    expect((await amcSettings()).said).toContain("chat.effort  low (A little) · set by your organisation\n");
    expect(await refused("set", "chat.effort", "high")).toBe('Your organisation set "How hard the AI thinks" for this computer.');
    leave("not json", THIS_COMPUTER);
    expect((await amcSettings()).said).toContain("\nAMC cannot read the file with your settings, so it uses its own. Put everything back to start over.\n");
    expect((await amcSettings("reset", "--all")).failed).toBe(false);
    expect(stored(THIS_COMPUTER)).toEqual({});
  });
});

test("the person at the terminal is the account with the name of the computer account, and nobody while the accounts cannot be checked", async () => {
  await amcSettings("set", "look.theme", "dark");
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
  const { userId } = initUsersConfig({ workspace: at.project, username: userInfo().username, password: "correct-horse-battery-staple" }).owner;
  const mine = await amcSettings("set", "look.theme", "light");
  expect([mine.failed, existsSync(file(userId)), stored(THIS_COMPUTER)]).toEqual([false, false, { "look.theme": "light" }]);
  expect((await amcSettings()).said).toMatch(/^Your settings\. They count in every folder on this computer, here and on the page\.\n/);
  writeFileSync(usersConfigPath(at.project), "v: 1\nupdatedTs: 1\nusers: []\n");
  const unknown = "AMC cannot check the accounts of this folder, so it does not know which settings are yours. Look at them with: amc user verify";
  for (const words of [[], ["list"], ["get", "look.theme"], ["set", "look.theme", "dark"], ["reset", "--all"]]) expect(await refused(...words)).toBe(unknown);
  expect(settingsOf(userId).get("look.theme")).toBe("light");
}, 60_000);

describe("a value as a person types it", () => {
  const text: SettingControl = { kind: "text", longest: 80, default: "" }, number: SettingControl = { kind: "number", min: 1, max: 9000, unit: "words", default: null };
  const list: SettingControl = { kind: "list", most: 4, longest: 20, default: [] }, map: SettingControl = { kind: "map", most: 4, longest: 20, default: {} };
  test.each<[string, SettingControl, string[], SettingValue, string]>([
    ["a switch", { kind: "switch", default: false }, ["Yes"], true, "on"],
    ["a choice", { kind: "choice", values: { big: "Big" }, default: "big" }, ["big"], "big", "big (Big)"],
    ["a number", number, ["1500"], 1500, "1500 words"],
    ["a number without a unit", { kind: "number", min: 0, max: 1, step: 0.1, default: 1 }, ["0.3"], 0.3, "0.3"],
    ["words", text, ["Short", "answers", "first."], "Short answers first.", "Short answers first."],
    ["a list", list, ["one two", "three"], ["one two", "three"], "one two, three"],
    ["words by name", map, ["send=ctrl+enter", "new=a=b"], { send: "ctrl+enter", new: "a=b" }, "send=ctrl+enter, new=a=b"],
    ["words by name with blanks", map, ["send", "=", "ctrl+enter,", "new = b"], { send: "ctrl+enter", new: "b" }, "send=ctrl+enter, new=b"]
  ])("%s", (_name, control, words, value, says) => {
    expect(typed({ control }, words)).toEqual(value);
    expect(shown({ control }, value)).toBe(says);
  });

  test("what does not fit goes on as it was typed, so that AMC refuses it", () => {
    expect([typed({ control: number }, ["many"]), typed({ control: number }, [" "]), typed({ control: { kind: "switch", default: true } }, ["maybe"]), typed({ control: map }, ["send=enter", "new"])])
      .toEqual(["many", " ", "maybe", "send=enter new"]);
  });

  test("nothing is said as nothing", () => {
    expect([shown({ control: number }, null), shown({ control: text }, ""), shown({ control: list }, []), shown({ control: map }, {})]).toEqual(Array(4).fill("nothing set"));
  });
});

test("the terminal refuses a longer sign-in than the workspace allows before writing", async () => {
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
  const { userId } = initUsersConfig({ workspace: at.project, username: userInfo().username, password: "correct-horse-battery-staple" }).owner;
  expect(await refused("set", "account.sign-in-hours", "720")).toContain("allows 8 hours at most");
  expect(existsSync(file(userId))).toBe(false);
  expect(existsSync(file(THIS_COMPUTER))).toBe(false);
});

test("sets several model sizes at once and keeps the choices together if one value is refused", async () => {
  const result = await amcSettings("set", "ai.memory-size", "local:8b", "=", "16000,", "local:4b=8192");
  expect(result.failed, result.problem).toBe(false);
  const sizes = { "local:8b": "16000", "local:4b": "8192" };
  expect(settingsOf(THIS_COMPUTER).get("ai.memory-size")).toEqual(sizes);
  for (const wrong of ["", "-5", "9007199254740991", "8192.5"]) {
    await refused("set", "ai.memory-size", "local:8b=32000", "local:4b=" + wrong);
    expect(settingsOf(THIS_COMPUTER).get("ai.memory-size")).toEqual(sizes);
  }
});

test("a shortcut can be left empty before the next named key", () => {
  const control: SettingControl = { kind: "map", most: 4, longest: 20, default: {} };
  expect(typed({ control }, ["send=", "new=ctrl+enter"])).toEqual({ send: "", new: "ctrl+enter" });
});
