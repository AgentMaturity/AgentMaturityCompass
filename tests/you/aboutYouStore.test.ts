import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ABOUT_YOU_LIMITS, AboutYouError, changeAboutYou, NOTHING_KEPT, readAboutYou, removeAboutYou, whyDamaged, type AboutYou } from "../../src/you/aboutYouStore.js";
import { changeChoices } from "../../src/you/aboutYouChoices.js";
import { addLines, changeLine, forgetLine } from "../../src/you/aboutYouLines.js";
import { setMode } from "../../src/mode/mode.js";
import { canonicalize } from "../../src/utils/json.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";

const PERSON = "3f0c2a52-6d1f-4c0a-9a53-0f3c5f1d2b77";
let home: string;
beforeEach(() => { clearAgentMarkersForTest(); home = realpathSync(mkdtempSync(join(tmpdir(), "amc-about-you-"))); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

const options = () => ({ amcHome: home });
const file = (person = PERSON) => join(home, "state", "about-you", `${person}.json`);
const add = (...texts: string[]) => changeAboutYou(PERSON, value => addLines(value, texts.map(text => ({ kind: "answers" as const, text })), "you"), options());
const read = () => readAboutYou(PERSON, options());
const lines = (value: AboutYou | "damaged") => value === "damaged" ? "damaged" : value.lines.map(line => [line.text, line.on]);
const refusal = (run: () => unknown): AboutYouError => {
  try { run(); } catch (error) { if (error instanceof AboutYouError) return error; throw error; }
  throw new Error("expected a refusal");
};

describe("the file of one person", () => {
  test("nothing is kept until the person says something, and reading makes no file", () => {
    expect(read()).toMatchObject({ on: true, lines: [], order: [], work: {}, hiddenFrom: [] });
    expect(existsSync(join(home, "state"))).toBe(false);
  });

  test("two AIs never have one name, no AI gets the name of another one, and a file without names still opens", () => {
    const claude = { provider: "anthropic", model: "claude-x" }, here = { provider: "ollama", model: "qwen3" };
    const save = (...is: { provider: string; model: string; called?: string }[]) => changeAboutYou(PERSON, value => changeChoices(value, { order: { was: value.order, is } }), options());
    save(claude, here);
    expect(read()).toMatchObject({ order: [claude, here] }); // as an older AMC wrote it
    save({ ...claude, called: "Quick one" }, { ...here, called: "At home" });
    expect(read()).toMatchObject({ order: [{ called: "Quick one" }, { called: "At home" }] });
    expect(refusal(() => save({ ...claude, called: "Quick one" }, { ...here, called: " quick  ONE " })).message).toBe("You have an AI with this name already.");
    for (const called of ["Claude", "anthropic", "GPT", "ChatGPT", "claude-x"]) {
      expect(refusal(() => save(claude, { ...here, called }))).toMatchObject({ code: "NAME_TAKEN", statusCode: 409 });
    }
    save({ ...claude, called: "Claude" }, { ...here, called: "Ollama" }); // their own names
    expect(() => save({ ...claude, called: "one\u202Etwo" }, here)).toThrow();
    expect(() => save({ ...claude, called: "x".repeat(41) }, here)).toThrow();
    expect(read()).toMatchObject({ order: [{ called: "Claude" }, { called: "Ollama" }] });
  });

  test("a kept line is in the person's own file, which only they can read, under a random number", () => {
    add("Short answers first.");
    add("Short answers first, really.");
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(lines(read())).toEqual([["Short answers first.", true], ["Short answers first, really.", true]]);
    expect(readAboutYou("9b2f4c1e-0a55-4d0e-8a77-2f6f6f0f9a10", options())).toMatchObject({ lines: [] });
    expect(readAboutYou("this-computer", options())).toMatchObject({ lines: [] });

    // The number says nothing about the sentence: the same words get another number.
    const first = read();
    rmSync(file());
    add("Short answers first.");
    const again = read();
    if (first === "damaged" || again === "damaged") throw new Error("readable");
    expect(first.lines[0]!.id).toMatch(/^[0-9a-f]{32}$/);
    expect(again.lines[0]!.id).not.toBe(first.lines[0]!.id);
  });

  test("a name that is not an account number never becomes a file name", () => {
    for (const person of ["../../escape", "local-demo", "", "THIS-COMPUTER", `${PERSON}/x`]) {
      expect(() => readAboutYou(person, options())).toThrow();
      expect(() => changeAboutYou(person, value => value, options())).toThrow();
      expect(() => removeAboutYou(person, options())).toThrow();
    }
    expect(existsSync(join(home, "state"))).toBe(false);
  });

  test("a damaged file is not used, is not written over, and can be deleted", () => {
    add("Short answers first.");
    const good = readFileSync(file(), "utf8");
    for (const bad of ["not json", good.replace("\"version\":1", "\"version\":2"), good.replace("{", "{\"extra\":1,"), good.replace("\"on\":true", "\"on\":\"yes\""),
      good.replace("\"number\":1", "\"number\":2")]) {
      writeFileSync(file(), bad);
      expect(read()).toBe("damaged");
      expect(refusal(() => add("One more.")).code).toBe("DAMAGED");
      expect(readFileSync(file(), "utf8")).toBe(bad);
    }
    // An empty file stays: it says that no company is switched off, and a chat with older lines needs that answer.
    for (const _twice of [1, 2]) expect(removeAboutYou(PERSON, options())).toEqual(NOTHING_KEPT);
    expect(readFileSync(file(), "utf8")).toBe(canonicalize(NOTHING_KEPT));
    writeFileSync(file(), "not json");
    removeAboutYou(PERSON, options());
    expect(existsSync(file())).toBe(false);

    // A company that is switched off stays off where AMC can still read that much.
    writeFileSync(file(), good.replace("\"version\":1", "\"version\":2").replace("\"hiddenFrom\":[]", "\"hiddenFrom\":[\"openai\"]"));
    expect(removeAboutYou(PERSON, options())).toMatchObject({ lines: [], hiddenFrom: ["openai"] });
    expect(read()).toMatchObject({ lines: [], hiddenFrom: ["openai"] });
  });

  test("says what stands in the way, and only advises what helps", () => {
    add("Short answers first.");
    const good = readFileSync(file(), "utf8"), folder = join(home, "state", "about-you"), aside = join(home, "aside");
    const why = () => whyDamaged(PERSON, options());
    writeFileSync(file(), "not json");
    expect(why()).toBe("AMC cannot read the file with your lines, so no AI gets them. Delete everything to start over. Then check which AI companies are switched off.");
    writeFileSync(file(), good.replace("\"version\":1", "\"version\":2"));
    expect(why()).toBe("A newer AMC wrote the file with your lines, so no AI gets them here. Use the newer AMC.");
    expect(refusal(() => add("One more.")).message).toBe(why());

    // The folder is a link.
    renameSync(folder, aside);
    symlinkSync(aside, folder);
    const look = "Look at the folder state/about-you in the AMC home folder. The computer account that runs AMC must be able to read and write there. Neither the folder nor your file can be a link.";
    const noAccess = { code: "NO_ACCESS", statusCode: 409, message: `AMC could not change the file with your lines. ${look}` };
    expect([read(), why()]).toEqual(["damaged", `AMC cannot open the file with your lines, so no AI gets them. ${look}`]);
    for (const change of [() => add("One more."), () => removeAboutYou(PERSON, options())]) expect(refusal(change)).toMatchObject(noAccess);
    rmSync(folder);
    renameSync(aside, folder);

    // Nobody may write there.
    writeFileSync(file(), good);
    chmodSync(folder, 0o500);
    try {
      expect(lines(read())).toEqual([["Short answers first.", true]]);
      for (const change of [() => add("One more."), () => removeAboutYou(PERSON, options())]) expect(refusal(change)).toMatchObject(noAccess);
    } finally { chmodSync(folder, 0o700); }
    expect(readFileSync(file(), "utf8")).toBe(good);
  });

  test("a file that AMC could not read again is never written", () => {
    add("Short answers first.");
    const before = readFileSync(file(), "utf8");
    const chats = Array.from({ length: 50 }, (_, index) => `${index}`.padStart(64, "0"));
    const noticed = Object.fromEntries(Array.from({ length: 90 }, (_, index) => [`answers.a${index}`, { count: 50, chats }]));
    expect(refusal(() => changeAboutYou(PERSON, value => ({ ...value, noticed }), options())).code).toBe("TOO_MUCH_KEPT");
    expect(readFileSync(file(), "utf8")).toBe(before);
  });

  test("windows that save at the same time lose no line", async () => {
    const built = ["aboutYouStore.js", "aboutYouLines.js"].map(name => resolve("dist/you", name));
    if (!built.every(existsSync)) throw new Error("Build AMC before this test.");
    const [store, rules] = built.map(path => JSON.stringify(pathToFileURL(path).href));
    const script = `import { changeAboutYou } from ${store}; import { addLines } from ${rules}; const [, window, amcHome] = process.argv;
      for (const line of [1, 2, 3, 4]) changeAboutYou("${PERSON}", value => addLines(value, [{ kind: "work", text: "Window " + window + ", line " + line + "." }], "you"), { amcHome });`;
    await Promise.all(["1", "2", "3", "4", "5", "6"].map(window =>
      promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, window, home], { env: { PATH: process.env.PATH } })));
    expect(lines(read())).toHaveLength(24);
  });

  test("a change that changes nothing writes nothing", () => {
    changeAboutYou(PERSON, value => value, options());
    expect(existsSync(file())).toBe(false);
  });

  test("a link in place of the file is never followed", () => {
    const elsewhere = join(home, "elsewhere.json");
    add("Short answers first.");
    writeFileSync(elsewhere, readFileSync(file(), "utf8"));
    rmSync(file());
    symlinkSync(elsewhere, file());
    expect(read()).toBe("damaged");
    expect(refusal(() => add("One more.")).code).toBe("DAMAGED");
    expect(refusal(() => removeAboutYou(PERSON, options())).code).toBe("NO_ACCESS");
    expect(existsSync(elsewhere)).toBe(true);
  });

  test("a process that belongs to an AI can neither write nor delete", () => {
    add("Short answers first.");
    for (const mark of ["AMC_LEASE", "CLAUDECODE", "CODEX_THREAD_ID"]) {
      vi.stubEnv(mark, "1");
      expect(refusal(() => changeAboutYou(PERSON, value => ({ ...value, on: false }), options())).code).toBe("AGENT_PROCESS");
      expect(refusal(() => removeAboutYou(PERSON, options())).code).toBe("AGENT_PROCESS");
      vi.stubEnv(mark, "");
    }
    expect(read()).toMatchObject({ on: true });
  });

  test("a workspace in agent mode refuses too", () => {
    const workspace = join(home, "work");
    mkdirSync(workspace);
    setMode(workspace, "agent");
    expect(refusal(() => changeAboutYou(PERSON, value => value, { ...options(), workspace })).code).toBe("AGENT_PROCESS");
  });
});

describe("lines", () => {
  test("a line is one line of plain words, whatever was typed", () => {
    add("  Short\n\nanswers \t first.\u202e\u200b  ");
    expect(lines(read())).toEqual([["Short answers first.", true]]);
    expect(refusal(() => add(" \n ")).code).toBe("LINE_EMPTY");
  });

  test("a line has at most 160 characters, a person at most 24 lines", () => {
    expect(ABOUT_YOU_LIMITS).toEqual({ lines: 24, lineCharacters: 160, onCharacters: 1500, textCharacters: 4000, wayCharacters: 1000, wayNameCharacters: 40 });
    expect(refusal(() => add("a".repeat(161))).code).toBe("LINE_TOO_LONG");
    add(...Array.from({ length: 24 }, (_, i) => `Line ${i}`));
    const full = refusal(() => add("One more."));
    expect(full).toMatchObject({ code: "TOO_MANY_LINES", statusCode: 409 });
    expect(full.message).toBe("AMC keeps at most 24 lines about you. Delete one first.");
  });

  test("all lines that go to an AI have at most 1,500 characters together", () => {
    add(..."ABCDEFGHI".split("").map(letter => letter.repeat(160)));
    expect(refusal(() => add("b".repeat(61))).code).toBe("TOO_MUCH_ON");
    add("b".repeat(60));
    // A line about tools stays with AMC, so it takes no room.
    changeAboutYou(PERSON, now => addLines(now, [{ kind: "tools", text: "t".repeat(160) }], "you"), options());
    const value = read();
    if (value === "damaged") throw new Error("readable");
    const first = value.lines[0]!.id;
    changeAboutYou(PERSON, now => changeLine(now, first, { on: false }), options());
    add("c".repeat(160));
    expect(refusal(() => changeAboutYou(PERSON, now => changeLine(now, first, { on: true }), options())).code).toBe("TOO_MUCH_ON");
  });

  test("many lines at once are kept together or not at all", () => {
    expect(refusal(() => add("Short answers first.", "Write to meera@example.org.")).code).toBe("IDENTIFIER_FOUND");
    expect(lines(read())).toEqual([]);
  });

  test("the same words are kept once, and saying them again switches the line on", () => {
    add("Short answers first.", "Plain words.");
    const before = read();
    if (before === "damaged") throw new Error("readable");
    changeAboutYou(PERSON, now => changeLine(now, before.lines[0]!.id, { on: false }), options());
    add(" Short  answers first. ", "Plain words.", "Plain words.");
    expect(read()).toEqual(before);
  });

  test("a line can change, be switched off and be deleted", () => {
    add("Short answers first.", "Plain words.");
    const value = read();
    if (value === "damaged") throw new Error("readable");
    const [one, two] = value.lines;
    changeAboutYou(PERSON, now => changeLine(now, one!.id, { text: "Long answers." }), options());
    changeAboutYou(PERSON, now => changeLine(now, two!.id, { on: false }), options());
    expect(lines(read())).toEqual([["Long answers.", true], ["Plain words.", false]]);
    changeAboutYou(PERSON, now => forgetLine(now, one!.id), options());
    expect(lines(read())).toEqual([["Plain words.", false]]);
    expect(readFileSync(file(), "utf8")).not.toContain("Long answers.");
    for (const change of [() => changeAboutYou(PERSON, now => changeLine(now, one!.id, { on: true }), options()),
      () => changeAboutYou(PERSON, now => forgetLine(now, one!.id), options())]) {
      expect(refusal(change)).toMatchObject({ code: "LINE_NOT_FOUND", statusCode: 404 });
    }
  });
});
