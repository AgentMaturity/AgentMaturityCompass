import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { registerAutomationCommands, withShortForm } from "../src/cli-automation-commands.js";
import { askBoth } from "../src/cli/ask/askBoth.js";
import type { AskHost, AskOptions } from "../src/cli/ask/askRun.js";

const io = vi.hoisted(() => ({
  ask: vi.fn(),
  review: vi.fn(),
  make: vi.fn(),
  list: vi.fn(),
  end: vi.fn(),
  editor: vi.fn(),
  take: vi.fn(),
  proxy: vi.fn()
}));
vi.mock("../src/cli/ask/askRun.js", () => ({ runAsk: io.ask, askHost: () => host }));
vi.mock("../src/cli/ask/askAi.js", () => ({ aiInWords: ({ provider }: { provider: string }) => provider }));
vi.mock("../src/llm/aiCompanies.js", () => ({ splitAi: (name: string) => ({ provider: name.split("/")[0], model: name.split("/")[1] }) }));
vi.mock("../src/cli/throughProxy.js", () => ({ ranThroughProxy: io.proxy }));
vi.mock("../src/setup/frontDoor.js", () => ({ opensChat: (words: string[]) => !words.length }));
vi.mock("../src/review/reviewCommand.js", () => ({ reviewHost: () => host, runReview: io.review }));
vi.mock("../src/cli/passCommand.js", () => ({ runPassMake: io.make, runPassList: io.list, runPassEnd: io.end }));
vi.mock("../src/acp/editorSetup.js", () => ({ editorSetup: io.editor, UNKNOWN_EDITOR: "Unknown editor" }));
vi.mock("../src/cli/ask/askWords.js", () => ({ AskRefusal: class extends Error {} }));
vi.mock("../src/acp/editorQuestions.js", () => ({ editorsNow: () => ["zed"], takeEditorBack: io.take }));
vi.mock("../src/approvals/editorYes.js", () => ({ editorNamed: (name: string) => (name === "zed" ? name : null) }));
const host = { write: vi.fn(), error: vi.fn(), exit: vi.fn(), readStdin: vi.fn(), setUp: vi.fn() };
const argv = process.argv,
  code = process.exitCode;
beforeEach(() => {
  vi.resetAllMocks();
  process.argv = ["node", "amc"];
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.argv = argv;
  process.exitCode = code;
});
async function run(...words: string[]) {
  const program = new Command().exitOverride();
  registerAutomationCommands(program, host.setUp);
  await program.parseAsync(words, { from: "user" });
}
test("two answers share the pipe and only the first uses the named address and credential", async () => {
  host.readStdin.mockResolvedValue("notes");
  const inputs: string[] = [];
  io.ask.mockImplementation(async (_: string[], opts: AskOptions, h: AskHost) => {
    inputs.push((await h.readStdin({ explicit: true }))!);
    h.chosen?.({ provider: opts.provider ?? "second", model: null });
    h.error("same warning");
    h.exit(opts.provider ? 3 : 0);
  });
  await run(
    "ask",
    "-",
    "--provider",
    "first",
    "--model",
    "small",
    "--base-url",
    "https://first.example",
    "--credential",
    "ONE",
    "--also",
    "second/large",
    "--tell",
    "team"
  );
  expect(inputs).toEqual(["notes", "notes"]);
  expect(host.readStdin).toHaveBeenCalledOnce();
  expect(io.ask.mock.calls[0]?.[1]).toMatchObject({ credential: "ONE", tell: undefined });
  expect(io.ask.mock.calls[1]?.[1]).toMatchObject({
    ai: "second/large",
    provider: undefined,
    model: undefined,
    credential: undefined,
    baseUrl: undefined,
    tell: "team"
  });
  expect(host.write.mock.calls.flat()).toEqual(["first:\n", "\nsecond:\n"]);
  expect(host.error).toHaveBeenCalledExactlyOnceWith("same warning");
  expect(host.exit).toHaveBeenCalledExactlyOnceWith(3);
});
test.each([
  [{ also: "incomplete" }, "in full"],
  [{ also: "a/b", continue: true }, "--continue"],
  [{ also: "a/b", tools: "ask" as const }, "--tools"],
  [{ also: "a/b", events: true }, "--events"]
] as const)("refuses incompatible second answers before asking either AI (%s)", async (opts, why) => {
  await askBoth([], opts, host);
  expect(host.error).toHaveBeenCalledWith(expect.stringContaining(why));
  expect(host.exit).toHaveBeenCalledWith(1);
  expect(io.ask).not.toHaveBeenCalled();
});
test("one question collects files in order and proxy runs do not review twice", async () => {
  expect(withShortForm(["node", "amc", "-p", "why"])).toEqual(["node", "amc", "ask", "why"]);
  await run("ask", "why", "--file", "a", "--file", "b");
  expect(process.argv).toEqual(["node", "amc", "chat"]);
  expect(io.ask).toHaveBeenCalledWith(["why"], expect.objectContaining({ file: ["a", "b"] }), host);
  io.proxy.mockReturnValueOnce(true);
  await run("review", "src");
  expect(io.review).not.toHaveBeenCalled();
  await run("review", "src", "--against", "main");
  expect(io.review).toHaveBeenCalledWith(["src"], expect.objectContaining({ against: "main" }), { ...host, typedIn: process.cwd() });
});
test("passes keep each allowed origin and end by name", async () => {
  await run("pass", "make", "--name", "read", "--from", "https://a.example", "--from", "https://b.example");
  expect(io.make).toHaveBeenCalledWith(expect.objectContaining({ days: "30", from: ["https://a.example", "https://b.example"] }));
  await run("pass", "list", "--json");
  expect(io.list).toHaveBeenCalledWith({ json: true });
  await run("pass", "end", "read");
  expect(io.end).toHaveBeenCalledWith("read");
});
test("editor output keeps instructions separate from JSON and revocation requires a name", async () => {
  await run("editor");
  expect(console.log).toHaveBeenCalledWith("zed");
  await run("editor", "--take-back");
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Name the editor"));
  expect(process.exitCode).toBe(1);
  expect(io.take).not.toHaveBeenCalled();
  await run("editor", "zed", "--take-back");
  expect(io.take).toHaveBeenCalledWith(process.cwd(), "zed", undefined);
  io.editor.mockResolvedValue({ where: "settings", block: { enabled: true }, notes: ["restart"] });
  await run("editor", "zed");
  expect(console.log).toHaveBeenCalledWith(JSON.stringify({ enabled: true }, null, 2));
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining("restart"));
});

test.each(["rules", "credentials", "skills", "mcp", "pass", "backup", "session", "sessions"])("amc %s alone opens its local list", name => {
  const call = (...args: string[]) => withShortForm(["node", "amc", name, ...args]).slice(2);
  expect(call()).toEqual(name === "rules" ? ["rules", "show"] : [name === "session" ? "sessions" : name, "list"]);
  expect(call("--help")).toEqual([name, "--help"]);
  expect(call("details")).toEqual([name, "details"]);
});

test.each([0, 1])("amc pass offers more help only after a successful list (code %i)", async status => {
  process.argv = ["node", "amc", "pass"];
  io.list.mockImplementation(() => { process.exitCode = status; });
  const program = new Command().exitOverride();
  registerAutomationCommands(program, host.setUp);
  await program.parseAsync(process.argv);
  expect(io.list).toHaveBeenCalledOnce();
  expect(vi.mocked(console.log).mock.calls.at(-1)).toEqual(status === 0 ? ["\nMore: amc pass --help"] : undefined);
});

test("a request for permissions points to amc rules", async () => {
  const { calledByOthers } = await import("../src/cli/otherNames.js");
  expect(calledByOthers(" Permissions ")).toEqual(["rules"]);
  expect(calledByOthers("unknown")).toBeUndefined();
});

test("ask help explains piping in a question and reading the answer and exit code", async () => {
  let help = "";
  const program = new Command().exitOverride().configureOutput({ writeOut: text => { help += text; } });
  registerAutomationCommands(program, host.setUp);
  await expect(program.parseAsync(["ask", "--help"], { from: "user" })).rejects.toMatchObject({ code: "commander.helpDisplayed" });
  expect(help).toContain('cat error.log | amc ask "Why did this fail?"');
  expect(help).toContain("The answer goes to the output, everything else to the error output.");
  expect(help).toContain("End codes: 0 the answer is complete, 1 there is no whole answer, 3 it was stopped, 4 it reached a limit, 5 a rule stopped it, 6 a step was refused.");
  expect(io.ask).not.toHaveBeenCalled();
});
