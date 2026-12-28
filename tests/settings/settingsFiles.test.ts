import { THINKING } from "../../src/settings/chat/thinking.js";
import { expect, test, vi } from "vitest";
import { settingsFromText, settingsText } from "../../src/settings/handEdit.js";
import { nearestSettings } from "../../src/settings/nearestSetting.js";
import { readAnySettings } from "../../src/settings/otherPrograms.js";
import { forgetSet, keepSet, settingsSets } from "../../src/settings/profiles.js";
import { assertStartSettings, startSet } from "../../src/settings/startSettings.js";
import { startValues, startValuesLeftOut } from "../../src/settings/startValues.js";
import { bringLines, readSettingsFile, settingsFile } from "../../src/settings/transfer.js";
import { loadManagedState } from "../../src/managed/managedPolicy.js";
import { installLayer } from "../helpers/managedLayer.js";
import { leave, ownHome, PERSON, SOMEBODY } from "./home.js";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
ownHome();

test("the editor accepts the generated document, resets omissions and locates mistakes", () => {
  leave({ "look.theme": "dark" });
  const document = settingsText(PERSON);
  expect(document).toContain('"look.theme": "dark"');
  expect(settingsFromText(document, PERSON)["look.theme"]).toBe("dark");
  expect(settingsFromText('{\n // my choice\n "ai.web": true,\n}', PERSON)).toMatchObject({ "ai.web": true, "look.theme": null });
  expect(() => settingsFromText('{\n"look.theem":true}', PERSON)).toThrow(/Line 2:.*Did you mean.*look.theme/);
  expect(() => settingsFromText('{"look.theme":true}', PERSON)).toThrow(/Line 1/);
  expect(() => settingsFromText("[]", PERSON)).toThrow(/between/);
  expect(() => settingsFromText("{", PERSON)).toThrow(/bracket/);
  expect(nearestSettings("", ["look.theme"])).toEqual([]);
  expect(nearestSettings("LOOK", ["look.a", "look.b", "look.c", "look.d"])).toEqual(["look.a", "look.b", "look.c"]);
  expect(nearestSettings("we", ["ai.web"])).toEqual(["ai.web"]);
});

test("personal data travels only by choice and imports report unusable settings without their values", () => {
  leave({ "look.theme": "dark", "code.chat-name": "Sam Fox <sam@example.org>" });
  const lines = [{ kind: "language", text: "Answer in Hindi" }] as const;
  bringLines(PERSON, lines);
  expect(readAnySettings(settingsFile(PERSON, false))).toMatchObject({ values: { "look.theme": "dark" }, lines: [] });
  expect(settingsFile(PERSON, false)).not.toContain("Sam Fox");
  expect(readSettingsFile(settingsFile(PERSON, true))).toMatchObject({ values: { "code.chat-name": "Sam Fox <sam@example.org>" }, lines });
  const result = readSettingsFile("\uFEFF" + JSON.stringify({ type: "amc.settings", version: 1, values: { "ai.web": false, "chat.style": "own", "look.theme": "private", "old.option": "private" } }));
  expect(result.values).toEqual({ "ai.web": false });
  expect(result.left).toHaveLength(3);
  expect(JSON.stringify(result)).not.toContain("private");
  for (const text of ["{}", "broken", "x".repeat(524289)]) expect(() => readSettingsFile(text)).toThrow(/file/);
});

test("settings sets restore omissions, can be replaced and belong to one person", () => {
  expect(() => keepSet(PERSON, " ")).toThrow(/name/);
  expect(() => keepSet(PERSON, "Usual here")).toThrow(/already/);
  expect(() => keepSet(PERSON, "Desk")).toThrow(/nothing/);
  leave({ "look.theme": "dark" });
  expect(keepSet(PERSON, " Desk ")).toBe("Desk");
  leave({ "ai.web": true });
  const desk = (person: string) => settingsSets(person).find(set => set.id === "Desk");
  expect(desk(PERSON)?.values).toEqual({ "look.theme": "dark", "ai.web": null });
  expect(desk(SOMEBODY)).toBeUndefined();
  keepSet(PERSON, "Desk");
  expect(desk(PERSON)?.values).toEqual({ "ai.web": true });
  forgetSet(PERSON, "Desk");
  expect(desk(PERSON)).toBeUndefined();
  expect(() => forgetSet(PERSON, "Desk")).toThrow(/no set/);
});

test("organisation defaults can shorten sign-in and cannot lengthen it", () => {
  installLayer({ person: { startSettings: { "account.sign-in-hours": "24", "privacy.lock-after": "5", "chat.style": "own", "unknown.key": false, "look.theme": "dark" } } });
  const state = loadManagedState();
  expect(startValues(state)).toEqual({ "privacy.lock-after": "5", "look.theme": "dark" });
  expect([...startValuesLeftOut(state)].sort()).toEqual(["account.sign-in-hours (a start value cannot make AMC less careful)", "chat.style (this AMC cannot use the value)", "unknown.key (this AMC has no such setting)"]);
});

test("workspace suggestions accept named choices and exclude personal words", () => {
  expect(startSet(null)).toBeNull();
  expect(startSet({ "ai.web": "on", "look.theme": "dark", "chat.retries": "2", "chat.style": "own", "code.hidden-words": "secret" })?.values)
    .toEqual({ "ai.web": true, "look.theme": "dark", "chat.retries": 2 });
  expect(() => assertStartSettings({ "ai.web": "off", "account.shown-name": "Ann" })).toThrow(/stay with/);
  expect(() => assertStartSettings({ "no.such": "on" })).toThrow(/no setting/);
  expect(startSet({ "ai.web": "maybe", "chat.retries": "", "look.theme": "purple" })).toBeNull();
});

test("Codex settings respect TOML sections and exclude instructions, trust and sign-in", () => {
  const got = readAnySettings([
    'model_reasoning_effort = "high"', "file_opener = 'vscode'", 'approval_policy = "never"',
    'developer_instructions = """', 'web_search = "live"', '"""', "[tui]", "animations = false", "vim_mode_default = true",
    "[projects.sample]", 'trust_level = "trusted"'
  ].join("\n"));
  expect(got.title).toContain("Codex");
  expect(got.values).toEqual({ "chat.effort": "high", "code.editor": "code", "look.motion": false, "terminal.vim": true });
  expect(got.left.map(item => item.what)).toEqual(["approval_policy", "developer_instructions", "projects"]);
  expect(() => readAnySettings('auth_mode="local"')).toThrow(/sign-in/);
});

test("Claude Code and pi settings translate display, editor and retry preferences", () => {
  const claude = readAnySettings(JSON.stringify({ theme: "dark-daltonized", outputStyle: "Concise", attribution: { commit: "Signed" }, env: { secret: "hidden" }, surprise: true }));
  expect(claude.title).toContain("Claude Code");
  expect(claude.values).toMatchObject({ "look.theme": "dark", "look.accent": "tell-apart", "chat.style": "short", "code.commit-line": "Signed" });
  expect(claude.left.map(item => item.what)).toEqual(["env", "surprise"]);
  expect(JSON.stringify(claude)).not.toContain("hidden");
  const pi = readAnySettings(JSON.stringify({ theme: "auto", externalEditor: "/bin/zed -w", retry: { enabled: false }, compaction: { enabled: false }, defaultThinkingLevel: "minimal" }));
  expect(pi.title).toContain("pi");
  expect(pi.values).toEqual({ "code.editor": "zed", "chat.retries": 0, "chat.shorten": "never", "chat.effort": "low" });
});

test("a managed thinking limit reduces the choices and the usual level for a known AI", () => {
  const effort = THINKING["chat.effort"]!, ai = { provider: "anthropic", model: "claude-opus-5", tools: "" };
  expect(effort.takes!(ai)?.usual).toBe("high");
  expect(effort.takes!({ ...ai, provider: "stub" })?.values).toEqual([]);
  installLayer({ thinking: { highest: "low" } });
  expect(effort.takes!(ai)).toMatchObject({ values: ["off", "low"], highest: "low", usual: "low", why: expect.stringContaining("organisation") });
  expect(effort.program("openai", "auto")).toEqual({});
});
