/** `amc sandbox try` and `amc sandbox downloads` in a shell: which command they hand over, what they print, and how they end. */
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const asked = vi.hoisted(() => ({ run: vi.fn(), tries: vi.fn(), person: vi.fn(), size: vi.fn(), empty: vi.fn(), reached: vi.fn() }));
vi.mock("../src/sandbox/personCommand.js", async original => ({ ...await original<object>(), runPersonCommand: asked.run, assertPersonAtTerminal: asked.person }));
vi.mock("../src/sandbox/fenceTry.js", () => ({ tryFence: asked.tries }));

vi.mock("../src/sandbox/commandDownloads.js", () => ({ commandDownloads: asked.size, emptyCommandDownloads: asked.empty }));

vi.mock("../src/sandbox/egress/reachedList.js", async original => ({ ...await original<object>(), reachedList: asked.reached }));

import { registerFenceCommands } from "../src/cli-fence-commands.js";
import { NoSuchChat } from "../src/sandbox/egress/reachedList.js";
import { PersonCommandRefused } from "../src/sandbox/personCommand.js";

const said: string[] = [];
let code: typeof process.exitCode;
beforeEach(() => {
  code = process.exitCode; process.exitCode = undefined; said.length = 0;
  for (const mock of Object.values(asked)) mock.mockReset();
  vi.spyOn(console, "log").mockImplementation((line: string) => { said.push(line); });
  vi.spyOn(console, "error").mockImplementation((line: string) => { said.push(`problem: ${line}`); });
});
afterEach(() => { process.exitCode = code; vi.restoreAllMocks(); });
const typed = (...words: string[]) => sandbox("try", ...words);
async function sandbox(...words: string[]): Promise<typeof process.exitCode> {
  const program = new Command().exitOverride(), before = process.listeners("SIGINT");
  registerFenceCommands(program.command("sandbox"));
  try { await program.parseAsync(["sandbox", ...words], { from: "user" }); }
  finally { for (const listener of process.listeners("SIGINT")) if (!before.includes(listener)) process.removeListener("SIGINT", listener); }
  return process.exitCode;
}

test("words after -- arrive letter by letter, one word is a whole line, and the exit code comes back", async () => {
  asked.run.mockResolvedValue({ exitCode: 4, text: "one\u001b[2Jtwo\namc: exit 4" });
  expect(await typed("--", "grep", "-n", "it's; rm -rf $HOME", "a.txt")).toBe(4);
  expect(await typed("--", "ls && pwd")).toBe(4);
  expect(asked.run.mock.calls.map(([question]) => (question as { command: string }).command)).toEqual(["grep -n 'it'\\''s; rm -rf $HOME' a.txt", "ls && pwd"]);
  expect(asked.run.mock.calls[0]![0]).toMatchObject({ via: "terminal", workspace: process.cwd() });
  expect(said[0]).toContain("amc: exit 4");
  expect(said[0]).not.toContain("\u001b");
  asked.run.mockResolvedValue({ exitCode: null, text: "" });
  expect(await typed("--", "sleep 9"), "a command without an exit code did not go well").toBe(1);
});

test("without a command it shows the three tries, and ends with 1 when the fence did not hold", async () => {
  const tries = [{ id: "look", title: "List the files", result: "worked", sentence: "This worked." }, { id: "outside", title: "Write outside", result: "stopped", sentence: "Stopped." }];
  asked.tries.mockResolvedValue({ good: true, sentence: "The fence holds.", tries });
  expect(await typed()).toBeUndefined();
  expect(said.join("\n")).toMatch(/ok +List the files\n +This worked\.\nok +Write outside\n +Stopped\.\n\nThe fence holds\./);
  asked.tries.mockResolvedValue({ good: false, sentence: "The fence did not stop everything.", tries: [{ ...tries[1], result: "not-stopped" }] });
  expect(await typed()).toBe(1);
  expect(said.join("\n")).toContain("NOT STOPPED Write outside");
  expect(asked.run).not.toHaveBeenCalled();
});

test("a refusal is one plain line, and nothing is tried", async () => {
  asked.person.mockImplementation(() => { throw new PersonCommandRefused("This command is for a person."); });
  expect(await typed()).toBe(1);
  expect(said).toEqual(["problem: This command is for a person."]);
  expect(asked.tries).not.toHaveBeenCalled();
  asked.run.mockRejectedValue(new Error("a fault"));
  await expect(typed("--", "ls")).rejects.toThrow("a fault");
});

test("downloads shows the size and where they lie, and only a person empties them", async () => {
  asked.size.mockResolvedValueOnce({ bytes: 5, folder: "/cache/x", sentence: "Downloads of commands take less than 1 MB." }).mockResolvedValue({ bytes: 0, folder: "/cache/x", sentence: "Commands have left no downloads here." });
  asked.empty.mockResolvedValue({ bytes: 0, folder: "/cache/x", sentence: "Emptied." });
  await sandbox("downloads"); await sandbox("downloads"); await sandbox("downloads", "empty");
  expect(said).toEqual(["Downloads of commands take less than 1 MB.", "They lie in /cache/x\nEmpty it with: amc sandbox downloads empty", "Commands have left no downloads here.", "Emptied."]);
  asked.empty.mockClear();
  asked.person.mockImplementation(() => { throw new PersonCommandRefused("This command is for a person."); });
  expect(await sandbox("downloads", "empty")).toBe(1);
  expect(said.at(-1)).toBe("problem: This command is for a person.");
  expect(asked.empty).not.toHaveBeenCalled();
});

test("what commands reached: in words, as the same numbers in JSON, and with an exit code when the rows do not check out", async () => {
  const list = { checked: true, sentence: "Commands and web tools reached one web site in the last 7 days.", gaps: ["One command had no network at all."], more: 3,
    sites: [{ site: "a\u001b[2J.example", port: 8443, by: "command", letThrough: 1, stopped: 0, firstAt: 0, lastAt: 0, what: "Let through once. By a command of the AI." }], allowed: [{ since: 0, sites: [] }, { since: 1, sites: ["a.example"] }] };
  asked.reached.mockReturnValue(list);
  expect(await sandbox("reached")).toBeUndefined();
  expect(said.join("\n")).toMatch(/reached one web site[\s\S]*no network at all[\s\S]*example:8443\n {2}Let through once[\s\S]*There were 3 more[\s\S]*: no web site[\s\S]*: a\.example/);
  expect(said.join("\n")).not.toContain("\u001b");
  said.length = 0;
  asked.reached.mockReturnValue({ ...list, checked: false });
  expect(await sandbox("reached", "--json", "--session", "chat-12345")).toBe(1);
  expect(JSON.parse(said.join("\n"))).toEqual({ ...list, checked: false });
  expect(asked.reached.mock.calls.map(([, what]) => (what as { sessionId?: string }).sessionId)).toEqual([undefined, "chat-12345"]);
  said.length = 0;
  asked.reached.mockImplementation(() => { throw new NoSuchChat(); });
  await sandbox("reached", "--session", "nobody");
  expect(said).toEqual(["problem: AMC has no record of a chat with this number here."]);
});
