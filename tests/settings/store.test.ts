/** The file with a person's settings: what goes in, what counts, and what AMC refuses. */
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, test, vi } from "vitest";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());

import { setMode } from "../../src/mode/mode.js";
import { assertFits, assertValue, changeSettings, knownSetting, resetSettings, settingsFrom, settingsOf, SettingsError, type SettingChanges } from "../../src/settings/settingsStore.js";
import { chosenForChat, settingIdShape, valueSchema, type SettingControl } from "../../src/settings/settingTypes.js";
import { canonicalize } from "../../src/utils/json.js";
import { installLayer, writeLayerFile } from "../helpers/managedLayer.js";
import { at, file, leave, ownHome, PERSON, SOMEBODY, stored } from "./home.js";

ownHome();
const change = (changes: SettingChanges, person = PERSON): void => changeSettings(person, changes);
const refusal = (run: () => unknown): [string, number, string] => {
  try { run(); } catch (error) { if (error instanceof SettingsError) return [error.code, error.statusCode, error.message]; throw error; }
  throw new Error("expected a refusal");
};
const DAMAGED = "AMC cannot read the file with your settings, so it uses its own. Put everything back to start over.";

describe("the file with a person's settings", () => {
  test("a person who changed nothing has what AMC came with, and reading makes no file", () => {
    const mine = settingsOf(PERSON);
    expect([mine.get("look.theme"), mine.get("look.depth"), mine.get("look.glass"), mine.get("look.motion"), mine.get("chat.effort")]).toEqual(["auto", "simple", true, true, "auto"]);
    expect([mine.source("look.theme"), mine.kept, mine.problem]).toEqual(["default", false, null]);
    expect(existsSync(join(at.home, "state"))).toBe(false);
  });

  test("a change is in the person's own file, which only they can read", () => {
    change({ "look.theme": "dark", "look.glass": false });
    const mine = settingsOf(PERSON), theirs = settingsOf(SOMEBODY);
    expect([mine.get("look.theme"), mine.source("look.theme"), mine.get("look.glass"), mine.kept]).toEqual(["dark", "you", false, true]);
    expect([mine.get("look.depth"), mine.source("look.depth")]).toEqual(["simple", "default"]);
    expect([theirs.get("look.theme"), theirs.kept, settingsOf(null).kept, settingsOf("this-computer").kept]).toEqual(["auto", false, false, false]);
    expect(readFileSync(file(), "utf8")).toBe('{"type":"amc.settings","values":{"look.glass":false,"look.theme":"dark"},"version":1}');
    expect(statSync(file()).mode & 0o777).toBe(0o600);
  });

  test("the value that AMC came with is not kept, and null puts it back too", () => {
    change({ "look.theme": "dark", "look.motion": false, "chat.effort": "high" });
    change({ "look.theme": "auto" });
    expect(stored()).toEqual({ "look.motion": false, "chat.effort": "high" });
    change({ "look.motion": null, "chat.effort": null });
    expect(stored()).toEqual({});
    expect(settingsOf(PERSON)).toMatchObject({ kept: true, problem: null }); // AMC still knows that this person decided
  });

  test("a change that changes nothing writes nothing", () => {
    change({ "look.theme": "auto", "look.depth": null });
    expect(existsSync(file())).toBe(false);
  });

  test("a name that AMC does not know and a value that does not fit change nothing, also beside a good one", () => {
    expect(refusal(() => change({ "look.theme": "dark", "look.colour": "red" }))).toEqual(["SETTING_UNKNOWN", 404, "AMC has no setting look.colour."]);
    expect(refusal(() => change({ "look.depth": "pro", "look.theme": "pink" })))
      .toEqual(["VALUE_REFUSED", 400, 'AMC cannot use this value for "Dark or light". It can be dark, light, auto.']);
    expect(refusal(() => change({ "look.glass": "off" }))).toEqual(["VALUE_REFUSED", 400, 'AMC cannot use this value for "See-through panels". It can be on or off.']);
    for (const name of ["toString", "constructor", "__proto__", "look", ""]) expect(refusal(() => knownSetting(name))[0], name).toBe("SETTING_UNKNOWN");
    expect(existsSync(file())).toBe(false);
  });

  test("an account number is the only thing that becomes a file name", () => {
    for (const person of ["../../escape", "local-demo", "", "THIS-COMPUTER", `${PERSON}/x`]) {
      expect(() => settingsOf(person), person).toThrow();
      expect(() => change({ "look.theme": "dark" }, person), person).toThrow();
      expect(() => resetSettings(person), person).toThrow();
    }
    expect(readdirSync(at.home, { recursive: true }).filter(name => String(name).endsWith(".json"))).toEqual([]);
  });
});

describe("a file that is not as AMC left it", () => {
  test("a damaged file is reported and never used or written over, and putting everything back repairs it", () => {
    for (const wrong of ["not json", "{}", '{"type":"amc.settings","version":1,"values":{"look.theme":{"a":{"b":1}}}}', `{ "type": "amc.settings", "version": 1, "values": {} }`]) {
      leave(wrong);
      expect(settingsOf(PERSON), wrong).toMatchObject({ problem: DAMAGED, kept: true });
      expect(settingsOf(PERSON).get("look.theme")).toBe("auto");
      expect(refusal(() => change({ "look.theme": "dark" }))).toEqual(["DAMAGED", 409, DAMAGED]);
      expect(readFileSync(file(), "utf8")).toBe(wrong);
    }
    resetSettings(PERSON);
    expect(settingsOf(PERSON)).toMatchObject({ problem: null, kept: true });
    change({ "look.theme": "dark" });
    expect(stored()).toEqual({ "look.theme": "dark" });
  });

  test("a file of a newer AMC is reported as that", () => {
    leave(canonicalize({ type: "amc.settings", version: 2, values: { "look.theme": "dark" } }));
    expect(settingsOf(PERSON).problem).toBe("A newer AMC wrote the file with your settings. Use the newer AMC, or put everything back.");
    expect(settingsOf(PERSON).source("look.theme")).toBe("default");
    expect(refusal(() => change({ "look.theme": "light" }))[0]).toBe("DAMAGED");
    resetSettings(PERSON);
    expect(settingsOf(PERSON)).toMatchObject({ problem: null, kept: true });
  });

  test("a value that no longer fits and a setting that AMC no longer has do not count and stand in nobody's way", () => {
    const before = { "look.theme": "sepia", "look.glass": "yes", "look.gone": 7, "old.list.of-words": ["a"] };
    leave(before);
    const mine = settingsOf(PERSON);
    expect([mine.problem, mine.get("look.theme"), mine.source("look.theme"), mine.get("look.glass")]).toEqual([null, "auto", "default", true]);
    change({ "look.theme": "dark" });
    expect(stored()).toEqual({ ...before, "look.theme": "dark" }); // the AMC that knows them finds them again
    expect(settingsOf(PERSON).get("look.theme")).toBe("dark");
  });

  test("a link in place of the file is never followed", () => {
    change({ "look.theme": "dark" });
    const elsewhere = join(at.home, "elsewhere.json");
    symlinkSync(elsewhere, file(SOMEBODY));
    expect(settingsOf(SOMEBODY).problem).toBe(DAMAGED);
    expect(refusal(() => change({ "look.theme": "dark" }, SOMEBODY))[0]).toBe("DAMAGED");
    expect(refusal(() => resetSettings(SOMEBODY))[0]).toBe("NO_ACCESS");
    expect(existsSync(elsewhere)).toBe(false);
  });

  test("a file as full as it can be takes no more", () => {
    const full = Object.fromEntries(Array.from({ length: 16 }, (_, index) => [`old.text-${index}`, "x".repeat(8000)]));
    leave({ ...full, "old.rest": "x".repeat(128 * 1024 - Buffer.byteLength(canonicalize({ type: "amc.settings", version: 1, values: { ...full, "old.rest": "" } }))) });
    expect(settingsOf(PERSON).problem).toBeNull();
    expect(refusal(() => change({ "look.theme": "dark" }))).toEqual(["TOO_MUCH_KEPT", 409, "AMC cannot keep more settings. Put some back first."]);
    expect(settingsOf(PERSON).source("look.theme")).toBe("default");
  });
});

describe("who may change a setting", () => {
  const BY_AI = ["AGENT_PROCESS", 403, "An AI started this AMC, so AMC does not change your settings. Start AMC yourself and try again."];
  test("no AI: neither a program that an AI started, nor a folder that works for one", () => {
    vi.stubEnv("CLAUDECODE", "1");
    expect(refusal(() => change({ "look.theme": "dark" }))).toEqual(BY_AI);
    expect(refusal(() => resetSettings(PERSON))).toEqual(BY_AI);
    vi.stubEnv("CLAUDECODE", "");
    setMode(at.project, "agent");
    expect(refusal(() => changeSettings(PERSON, { "look.theme": "dark" }, { workspace: at.project }))).toEqual(BY_AI);
    expect(refusal(() => resetSettings(PERSON, { workspace: at.project }))).toEqual(BY_AI);
    expect(existsSync(file())).toBe(false);
    setMode(at.project, "owner");
    changeSettings(PERSON, { "look.theme": "dark" }, { workspace: at.project });
    expect(stored()).toEqual({ "look.theme": "dark" });
  });

  test("the organisation's value counts for everybody here, and nobody changes it", () => {
    change({ "chat.effort": "high", "look.theme": "dark" });
    installLayer({ person: { settings: { "chat.effort": "low", "look.glass": false, "look.theme": "pink", "look.gone": 1 } } });
    for (const person of [PERSON, SOMEBODY, null]) {
      const theirs = settingsOf(person);
      expect([theirs.get("chat.effort"), theirs.source("chat.effort"), theirs.get("look.glass"), theirs.source("look.glass")]).toEqual(["low", "organisation", false, "organisation"]);
    }
    expect(settingsOf(PERSON).get("look.theme")).toBe("dark"); // a value that fits nothing is no rule
    for (const value of ["max", "low", null]) expect(refusal(() => change({ "chat.effort": value, "look.depth": "pro" })), String(value))
      .toEqual(["SET_BY_ORGANISATION", 403, 'Your organisation set "How hard the AI thinks" for this computer.']);
    expect(refusal(() => assertValue("chat.effort", "nonsense"))[0]).toBe("VALUE_REFUSED");
    expect(stored()).toEqual({ "chat.effort": "high", "look.theme": "dark" }); // the person's own choice waits
    change({ "look.depth": "pro" });
    expect(settingsOf(PERSON).get("look.depth")).toBe("pro");
  });

  test("a file of the organisation that AMC cannot check sets nothing", () => {
    installLayer({ person: { settings: { "chat.effort": "low" } } });
    writeLayerFile("managed-policy.json", "{}");
    expect(settingsOf(PERSON).source("chat.effort")).toBe("default");
  });

  test("values given by hand stand in the same order", () => {
    const both = settingsFrom({ "chat.effort": "high" }, { "chat.effort": "low" }), own = settingsFrom({ "chat.effort": "high" }, {});
    expect([both.get("chat.effort"), both.source("chat.effort"), own.get("chat.effort"), own.source("chat.effort")]).toEqual(["low", "organisation", "high", "you"]);
  });
});

test("windows that save at the same time lose no change", async () => {
  const built = resolve("dist/settings/settingsStore.js");
  if (!existsSync(built)) throw new Error("Build AMC before this test.");
  const script = `import { changeSettings } from ${JSON.stringify(pathToFileURL(built).href)}; const [, id, value] = process.argv;
    for (let time = 0; time < 5; time++) { changeSettings("${PERSON}", { [id]: null }); changeSettings("${PERSON}", { [id]: JSON.parse(value) }); }`;
  const changes = { "look.theme": "dark", "look.depth": "pro", "look.glass": false, "look.motion": false, "chat.effort": "high" };
  await Promise.all(Object.entries(changes).map(([id, value]) =>
    promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, id, JSON.stringify(value)], { env: { PATH: process.env.PATH, AMC_HOME: at.home } })));
  expect(stored()).toEqual(changes);
});

describe("what a control takes", () => {
  const takes = (control: SettingControl, value: unknown): boolean => valueSchema(control).safeParse(value).success;
  test.each<[string, SettingControl, unknown[], unknown[]]>([
    ["a switch", { kind: "switch", default: true }, [true, false], ["on", 1, null]],
    ["a choice", { kind: "choice", values: { small: "Small", big: "Big" }, default: "small" }, ["small", "big"], ["Small", "", "toString", 1, true]],
    ["a whole number", { kind: "number", min: 1, max: 8, default: null }, [1, 5, 8], [0, 9, 1.5, "5", Number.NaN, Number.POSITIVE_INFINITY, null]],
    ["a number in steps of 0.1", { kind: "number", min: 0, max: 2, step: 0.1, default: 1 }, [0, 0.1, 0.3, 0.7, 1.1, 1.9, 2], [0.15, 0.31, -0.1, 2.1]],
    ["a number in steps from its smallest", { kind: "number", min: 1000, max: 9000, step: 500, default: 1000 }, [1000, 1500, 9000], [500, 1200, 9500]],
    ["one line of words", { kind: "text", longest: 10, default: "" }, ["", "Meera", "0123456789", "é ☀️"], ["01234567890", "a\nb", "a\tb", "a\u0000", "a\u2028b", 5]],
    ["words with lines", { kind: "text", longest: 10, lines: true, default: "" }, ["a\nb", "\n"], ["a\rb", "a\tb", "a\u001bb", "01234567890"]],
    ["a list", { kind: "list", most: 2, longest: 3, default: [] }, [[], ["a"], ["a", "b"]], [["a", "a"], ["a", "b", "c"], [""], ["abcd"], ["a\n"], "a"]],
    ["words by name", { kind: "map", most: 2, longest: 6, default: {} }, [{}, { "new-chat": "ctrl+k" }, { a: "", b: "x" }, { A: "x", "My/AI:1": "y" }],
      [{ a: "1", b: "2", c: "3" }, { "!A": "x" }, { ["A".repeat(65)]: "x" }, { "": "x" }, { a: "ctrl+shift" }, { a: "x\n" }, { a: 1 }, ["a"]]]
  ])("%s", (_name, control, good, bad) => {
    for (const value of good) expect(takes(control, value), JSON.stringify(value)).toBe(true);
    for (const value of bad) expect(takes(control, value), String(JSON.stringify(value) ?? value)).toBe(false);
  });

  test.each<[SettingControl, string]>([
    [{ kind: "switch", default: true }, "It can be on or off."],
    [{ kind: "choice", values: { small: "Small", big: "Big" }, default: "small" }, "It can be small, big."],
    [{ kind: "number", min: 1, max: 8, default: null }, "It can be a number from 1 to 8."],
    [{ kind: "number", min: 0, max: 2, step: 0.1, default: 1 }, "It can be a number from 0 to 2 in steps of 0.1."],
    [{ kind: "text", longest: 10, default: "" }, "It can have 10 characters."],
    [{ kind: "list", most: 2, longest: 3, default: [] }, "It can have 2 different entries of 3 characters."],
    [{ kind: "map", most: 2, longest: 6, default: {} }, "It can have 2 entries of 6 characters."]
  ])("%j: a refusal says what fits", (control, fits) => {
    expect(refusal(() => { assertFits({ title: "A setting", control }, { "": "" }); })).toEqual(["VALUE_REFUSED", 400, `AMC cannot use this value for "A setting". ${fits}`]);
    expect(() => { assertFits({ title: "A setting", control }, null); }).not.toThrow();
  });

  test("a name has two to four parts of small letters", () => {
    for (const id of ["look.theme", "chat.show-steps", "keys.send.1", "a.b.c.d"]) expect(settingIdShape.safeParse(id).success, id).toBe(true);
    for (const id of ["look", "look.", ".look", "Look.theme", "look.the me", "look.-a", "a.b.c.d.e", `a.${"b".repeat(80)}`, "look.théme"]) expect(settingIdShape.safeParse(id).success, id).toBe(false);
  });

  test("one chat holds up to 64 choices in 4096 characters", () => {
    const many = (count: number, value: string) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`chat.c${index}`, value]));
    expect([many(64, "x"), many(65, "x"), many(1, "x".repeat(4000)), many(1, "x".repeat(4096)), { "not a name": 1 }, { "chat.effort": null }].map(value => chosenForChat.safeParse(value).success))
      .toEqual([true, false, true, false, false, false]);
  });
});
