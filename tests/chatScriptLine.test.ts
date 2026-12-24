import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acts } from "../src/console/assets/chat/answers.js";
import { canScript, commands, scriptBox } from "../src/console/assets/chat/script.js";

/** "Do this from a script" in the menu of a chat: a command that a shell reads exactly as the person wrote the question. */
const TASK = { taskId: "t".repeat(64), sessionId: "1f2e0000-aaaa-4bbb-8ccc-000000000000", agentId: "default", provider: "anthropic", model: "claude-opus-5-6", tools: "none", state: "idle" };
const view = (you: string, task = {}, more = {}) => ({ task: { ...TASK, ...task }, busy: false, turns: [{ you: "earlier", say: "x" }, { you, say: "x", files: [], pictures: [] }], ...more });
const pro = (depth: string) => { vi.stubGlobal("document", { documentElement: { dataset: { depth } } }); };
let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "amc-script-line-"));
  vi.stubGlobal("location", { pathname: "/w/Clinic/console/chat" }); vi.stubGlobal("localStorage", { getItem: () => null }); pro("pro");
});
afterEach(() => { vi.unstubAllGlobals(); rmSync(folder, { recursive: true, force: true }); });

/** What a program named amc gets when a shell reads the command. */
function asShellReads(command: string): string[] {
  writeFileSync(join(folder, "amc"), "#!/bin/sh\nfor one in \"$@\"; do printf '%s\\0' \"$one\"; done\n", { mode: 0o755 });
  const ran = spawnSync("/bin/sh", ["-c", command], { cwd: folder, encoding: "utf8", env: { PATH: `${folder}:/usr/bin:/bin`, HOME: "/secret" } });
  expect(ran.stderr).toBe("");
  return ran.stdout.split("\0").slice(0, -1);
}
/** The box as a person sees it. The words of the page are drawn from the real state of a chat. */
function box(task: object, question = "What went wrong?"): string {
  let shown = "";
  const api = { state: { open: "x", chats: [], times: [], chat: { task: { ...TASK, ...task }, events: [{ kind: "user", text: question }, { kind: "assistant", text: "The disk." }] } },
    show: (content: unknown) => { shown = String(content); } };
  scriptBox(undefined, undefined, api);
  return shown;
}

describe("the command", () => {
  it("names the AI of the chat, and the record to go on with", () => {
    expect(commands(view("What went wrong?"))).toMatchObject({ file: false, first: "amc ask --ai anthropic/claude-opus-5-6 'What went wrong?'",
      again: "amc ask --from 1f2e0000-aaaa-4bbb-8ccc-000000000000 'What went wrong?'" });
    expect(commands(view("What?", { agentId: "helper" })).first).toBe("amc --agent helper ask --ai anthropic/claude-opus-5-6 'What?'");
  });

  it.skipIf(process.platform === "win32").each(["It's Ana's", "say \"hi\"", "$(touch owned) $HOME ${HOME}", "`touch owned`", "one\ntwo\n", "a b ! * ? ; & | > out #", "'", "'''", "Größe 🌍"])("comes out of a shell unchanged: %j", question => {
    const { first, again } = commands(view(question));
    expect(asShellReads(first)).toEqual(["ask", "--ai", "anthropic/claude-opus-5-6", question]);
    expect(asShellReads(again!).at(-1)).toBe(question);
  });

  it.skipIf(process.platform === "win32")("reads a question that begins with a dash as a question, and a strange name of an AI as a name", () => {
    expect(asShellReads(commands(view("--json", { model: "x; touch owned" })).first)).toEqual(["ask", "--ai", "anthropic/x; touch owned", "--", "--json"]);
  });

  it("sends a long question through a file", () => {
    for (const question of ["x".repeat(2001), "red \u001b[31m", "a \\ b", "''\\''"]) {
      expect(commands(view(question))).toMatchObject({ file: true, question, first: "amc ask --ai anthropic/claude-opus-5-6 - < question.txt" });
    }
  });

  it("goes on only with a chat that has a record and is not answering", () => {
    expect(commands(view("What?", {}, { busy: true })).again).toBeNull();
    expect(commands(view("What?", { sessionId: null })).again).toBeNull();
  });
});

describe("the line and its box", () => {
  it("stands only with Pro, and only where AMC itself asked the AI", () => {
    expect(canScript(view("What?"))).toBe(true);
    for (const task of [{ helperId: "codex" }, { trial: {} }]) expect(canScript(view("What?", task))).toBe(false);
    expect(canScript({ ...view("What?"), turns: [] })).toBe(false);
    pro("simple");
    expect(canScript(view("What?"))).toBe(false);
  });

  it("names the folder and says what the command holds", () => {
    const shown = box({});
    expect(shown).toContain("only in the folder of this chat: Clinic.");
    expect(shown).not.toContain("home folder");
    expect(shown).toContain("The command holds the words of your question.");
    expect(shown.match(/data-act="amc-copy"/g)).toHaveLength(2);
    expect(shown).toMatch(/amc ask --ai anthropic\/claude-opus-5-6 (&#39;|&#x27;|&apos;|')What went wrong\?/);
  });

  it("offers a long question as a file, and the command that reads it", () => {
    const shown = box({}, "x".repeat(2001));
    expect(shown).toContain("The question does not fit safely into one line. Save it as a file, and put question.txt into this folder first.");
    expect(shown).toContain('data-act="save-question"');
    expect(typeof acts["save-question"]).toBe("function");
    expect(shown).toContain("- &lt; question.txt");
    expect(shown).not.toMatch(/xxx|holds the words/);
  });

  it("says where the folder is that AMC set up by itself, because the page knows no name for it", () => {
    vi.stubGlobal("location", { pathname: "/console/chat" });
    expect(box({})).toContain("only in the folder of this chat. If you did not choose one, it is the folder AMC in your home folder.");
  });

  it("offers no command for made-up answers, and none for an AI that only the pages can ask", () => {
    expect(box({ provider: "stub", model: null })).toContain("This chat used made-up answers. Choose an AI first.");
    for (const provider of ["chatgpt", "ondevice"]) expect(box({ provider })).toContain("This AI answers only here in AMC.");
    expect(box({ provider: "chatgpt" })).not.toContain("amc ask");
  });
});
