/** `amc sandbox try` in a shell: which command it hands over, what it prints, and how it ends. */
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const asked = vi.hoisted(() => ({ run: vi.fn(), tries: vi.fn(), person: vi.fn() }));
vi.mock("../src/sandbox/personCommand.js", async original => ({ ...await original<object>(), runPersonCommand: asked.run, assertPersonAtTerminal: asked.person }));
vi.mock("../src/sandbox/fenceTry.js", () => ({ tryFence: asked.tries }));

import { registerFenceCommands } from "../src/cli-fence-commands.js";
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
async function typed(...words: string[]): Promise<typeof process.exitCode> {
  const program = new Command().exitOverride(), before = process.listeners("SIGINT");
  registerFenceCommands(program.command("sandbox"));
  try { await program.parseAsync(["sandbox", "try", ...words], { from: "user" }); }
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
