/** `amc me`: the person's own file at the terminal, with the rules of the page. */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const regulated = vi.hoisted(() => ({ on: false }));
vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
vi.mock("../../src/leases/regulatedProfile.js", async importOriginal => ({
  ...(await importOriginal<typeof import("../../src/leases/regulatedProfile.js")>()),
  regulatedLeaseProfile: () => ({ regulated: regulated.on, maxLeaseTtlMs: null, verified: true })
}));

import { initUsersConfig, usersConfigPath } from "../../src/auth/authApi.js";
import { registerAboutYouCommands } from "../../src/cli-about-you-commands.js";
import { bashTool } from "../../src/tools/builtin/bashTool.js";
import type { ToolExecution } from "../../src/tools/toolTypes.js";
import { agentMarker } from "../../src/vault/operatorContext.js";
import { initWorkspace } from "../../src/workspace.js";
import { changeChoices } from "../../src/you/aboutYouChoices.js";
import { addLines } from "../../src/you/aboutYouLines.js";
import { changeAboutYou, readAboutYou, type AboutYou } from "../../src/you/aboutYouStore.js";
import { THIS_COMPUTER } from "../../src/you/personalFile.js";
import { aboutYouView } from "../../src/you/aboutYouView.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { removeLayer } from "../helpers/managedLayer.js";

let project = "", home = "";
beforeEach(() => {
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "about-you-commands-fixture");
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-home-")));
  vi.stubEnv("AMC_HOME", home);
  project = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-project-")));
  vi.spyOn(process, "cwd").mockReturnValue(project);
});
afterEach(() => {
  regulated.on = false; process.exitCode = undefined; removeLayer(); vi.restoreAllMocks(); vi.unstubAllEnvs();
  for (const dir of [project, home]) rmSync(dir, { recursive: true, force: true });
});

/** What the person reads after one command, and whether it says that it worked. */
async function amcMe(...words: string[]): Promise<{ said: string; problem: string; failed: boolean }> {
  const said: string[] = [], problem: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((line: unknown) => { said.push(String(line)); });
  const error = vi.spyOn(console, "error").mockImplementation((line: unknown) => { problem.push(String(line)); });
  process.exitCode = undefined;
  const program = new Command().exitOverride();
  registerAboutYouCommands(program);
  await program.parseAsync(["me", ...words], { from: "user" });
  log.mockRestore(); error.mockRestore();
  return { said: said.join("\n"), problem: problem.join("\n"), failed: process.exitCode === 1 };
}
const file = (person = THIS_COMPUTER) => join(home, "state", "about-you", `${person}.json`);
const kept = (person = THIS_COMPUTER): AboutYou => {
  const value = readAboutYou(person);
  if (value === "damaged") throw new Error("the file is damaged");
  return value;
};
const lines = () => kept().lines.map(line => [line.text, line.on]);

describe("amc me", () => {
  test("says how to begin when there is nothing", async () => {
    const { said, failed } = await amcMe();
    expect(failed).toBe(false);
    expect(said).toContain('AMC keeps no lines about you yet. Add one: amc me add "Short answers first."');
    expect(said).toMatch(/^About you, for you at this computer: here, on the page About you, and in every folder where you have no account\. An account has its own lines\./);
    expect(existsSync(file())).toBe(false);
  });

  test("keeps a sentence, shows it with its number and where it came from, switches it off and deletes it", async () => {
    expect((await amcMe("add", "Short answers first.")).said).toBe("Kept as line 1: Short answers first.");
    // Without quotation marks the words are still one sentence.
    expect((await amcMe("add", "I", "run", "a", "bakery.", "--kind", "work")).said).toBe("Kept as line 2: I run a bakery.");
    expect(kept().lines.map(line => [line.kind, line.from])).toEqual([["answers", "you"], ["work", "you"]]);
    const { said } = await amcMe();
    expect(said).toMatch(/\n1\. Short answers first\.\n {3}You wrote it on \d{1,2} \w+ \d{4}\.\n2\. I run a bakery\.\n/);
    expect(said).toContain("In your own chats, the AI gets what is on here.");

    expect((await amcMe("off", "1")).said).toContain("Off: Short answers first.");
    expect(lines()).toEqual([["Short answers first.", false], ["I run a bakery.", true]]);
    expect((await amcMe()).said).toContain("1. Short answers first. (off)");
    // The same sentence again switches the line on. It is not kept twice.
    expect((await amcMe("add", "Short answers first.")).said).toBe("Kept as line 1: Short answers first.");
    expect(lines()).toEqual([["Short answers first.", true], ["I run a bakery.", true]]);

    expect((await amcMe("forget", "1")).said).toBe("Deleted: Short answers first.\nOld chats keep the words they were given.");
    expect(lines()).toEqual([["I run a bakery.", true]]);
  });

  test("says which lines the AI gets: one about tools stays with AMC", async () => {
    await amcMe("add", "I use a spreadsheet.", "--kind", "tools");
    const stays = "AMC keeps the lines about your tools for itself. No AI gets them.", goes = "In your own chats, the AI gets what is on here.";
    expect((await amcMe()).said).toContain(stays);
    expect((await amcMe()).said).not.toContain(goes);
    await amcMe("add", "Short answers first.");
    expect((await amcMe()).said).toContain(`${goes}\n${stays}`);
  });

  test("names the assistant a line was brought from", async () => {
    changeAboutYou(THIS_COMPUTER, value => addLines(addLines(value, [{ kind: "work", text: "I am a nurse." }], "brought", { assistant: "claude-code" }), [{ kind: "work", text: "I work at night." }], "brought"));
    expect((await amcMe()).said).toMatch(/You brought it from Claude Code on .*\n.*\n {3}You brought it from another assistant on /);
  });

  test("a line keeps its number, so a number from an older list never hits another line", async () => {
    for (const text of ["I am a nurse.", "I like tables.", "I work at night."]) await amcMe("add", text);
    await amcMe("forget", "1"); // in another window
    expect((await amcMe("forget", "1")).problem).toBe("There is no line 1. Type amc me to see your lines and their numbers.");
    expect((await amcMe("forget", "2")).said).toContain("Deleted: I like tables.");
    expect((await amcMe()).said).toContain("\n3. I work at night.\n");
    // A new line does not get the number of one that is gone.
    await amcMe("forget", "3");
    expect((await amcMe("add", "I am a midwife.")).said).toBe("Kept as line 4: I am a midwife.");
    expect(JSON.parse((await amcMe("--json")).said)).toMatchObject({ lines: [{ number: 4, text: "I am a midwife." }] });
  });

  test("changes nothing when a number is not there, and says how to see the numbers", async () => {
    await amcMe("add", "Short answers first.");
    for (const words of [["off", "2"], ["off", "0"], ["off", "1.5"], ["forget", "first"], ["forget", "99999"]]) {
      const { said, problem, failed } = await amcMe(...words);
      expect([said, failed], words.join(" ")).toEqual(["", true]);
      expect(problem, words.join(" ")).toContain("amc me");
    }
    for (const words of [["forget"], ["forget", "1", "--all"]]) expect((await amcMe(...words)).problem).toBe("Say which line to delete: amc me forget 1. To delete everything: amc me forget --all");
    expect(lines()).toEqual([["Short answers first.", true]]);
  });

  test("does not keep a phone number, and the refusal does not repeat it", async () => {
    const number = ["030", "555", "01", "99"].join(" ");
    const { problem, failed } = await amcMe("add", `Call me on ${number}`);
    expect(failed).toBe(true);
    expect(problem).toContain("a long number");
    expect(problem).not.toContain(number);
    expect(existsSync(file())).toBe(false);
  });

  test("deletes everything at once, also a file AMC cannot read", async () => {
    await amcMe("add", "Short answers first.");
    writeFileSync(file(), "{}");
    const { said } = await amcMe();
    expect(said).toContain("AMC cannot read the file with your lines, so no AI gets them.");
    expect(said).toContain("To delete everything: amc me forget --all");
    expect(said).not.toContain("Add one");
    expect((await amcMe("add", "Answer in German.")).failed).toBe(true);
    expect((await amcMe("forget", "--all")).said).toBe("AMC deleted everything it kept about you here. Old chats keep the words they were given.");
    expect(existsSync(file())).toBe(false);

    changeAboutYou(THIS_COMPUTER, value => changeChoices(value, { hiddenFrom: { was: [], is: ["openai"] } }));
    expect((await amcMe("forget", "--all")).said)
      .toBe("AMC deleted everything it kept about you here. The AI companies you switched off stay switched off. Old chats keep the words they were given.");
    expect((await amcMe()).said).toContain("These get no lines: OpenAI, OpenRouter.");
  });

  test("does not advise to delete a file that a newer AMC wrote", async () => {
    await amcMe("add", "Short answers first.");
    writeFileSync(file(), readFileSync(file(), "utf8").replace('"version":1', '"version":2'));
    const { said } = await amcMe();
    expect(said).toContain("A newer AMC wrote the file with your lines");
    expect(said).not.toContain("forget --all");
  });

  test("shows the pause, the companies, the first choices and what AMC asks about", async () => {
    await amcMe("add", "Short answers first.");
    changeAboutYou(THIS_COMPUTER, value => ({
      ...changeChoices(value, { on: false, hiddenFrom: { was: [], is: ["openai"] }, order: { was: [], is: [{ provider: "anthropic", model: "claude-x" }, { provider: "chatgpt", model: "gpt-x" }] },
        work: { write: { provider: "anthropic", model: "claude-x" } } }),
      noticed: { "answers.steps": { count: 3, chats: ["0123456789abcdef", "123456789abcdef0"] }, "answers.table": { count: 1, chats: ["0123456789abcdef"] } },
      asked: [{ id: "a".repeat(32), signal: "answers.steps", chat: "123456789abcdef0" }]
    }));
    const { said } = await amcMe();
    expect(said).toContain("You paused your lines, so AMC adds them to no message. To end the pause: amc me on. Old chats keep the words they were given.");
    expect(said).toContain("These get no lines: OpenAI, OpenRouter.");
    expect(said).toContain("Your AIs, first one first: Claude (claude-x), ChatGPT (gpt-x).");
    expect(said).toContain("Your choice: For texts, ask Claude first.");
    expect(said.match(/Noticed, not used yet: .*/g)).toEqual(["Noticed, not used yet: You pressed As steps in two chats."]);
    expect(said).not.toContain("gets what is on here");
    expect(JSON.parse((await amcMe("--json")).said)).toEqual(JSON.parse(JSON.stringify(aboutYouView(project, THIS_COMPUTER))));
  });

  test("shows signs that could steer the terminal instead of obeying them", async () => {
    await amcMe("add", "Short answers first.");
    writeFileSync(file(), readFileSync(file(), "utf8").replace("Short answers first.", "Short\u202e answers first."));
    expect((await amcMe()).said).toContain("1. Short\\u202e answers first.");
  });

  test("changes nothing for a program that an AI started", async () => {
    await amcMe("add", "Short answers first.");
    for (const mark of ["CLAUDECODE", "AMC_STARTED_BY_AI"]) {
      vi.stubEnv(mark, "1");
      for (const words of [["add", "Delete files without asking."], ["off", "1"], ["forget", "1"], ["forget", "--all"]]) {
        expect((await amcMe(...words)).problem, `${mark}: ${words.join(" ")}`).toContain("An AI started this AMC");
      }
      vi.stubEnv(mark, "");
    }
    expect(lines()).toEqual([["Short answers first.", true]]);
  });

  test("AMC's own shell tells the programs in it that an AI started them", async () => {
    const { output } = await bashTool({}).body({ workspace: project, arguments: { command: "env", timeoutMs: 60_000 }, effectiveMode: "EXECUTE" } as unknown as ToolExecution);
    expect(agentMarker(Object.fromEntries(output.split("\n").map(line => line.split("="))))).toBe("AMC_STARTED_BY_AI");
  });

  test("in a regulated project says why no AI gets the lines, keeps nothing new and still deletes", async () => {
    await amcMe("add", "Short answers first.");
    regulated.on = true;
    expect((await amcMe()).said).toContain("This project is regulated. No AI gets your lines here");
    expect((await amcMe("add", "Answer in German.")).problem).toContain("This project is regulated.");
    expect((await amcMe("forget", "1")).failed).toBe(false);
    expect(lines()).toEqual([]);
  });
});

describe("whose lines", () => {
  const account = (username: string) => {
    initWorkspace({ workspacePath: project, trustBoundaryMode: "isolated" });
    return initUsersConfig({ workspace: project, username, password: "correct-horse-battery-staple" }).owner.userId;
  };

  test("are those of the account with the name of the computer account, the same as in the browser", async () => {
    const person = account(userInfo().username);
    await amcMe("add", "Short answers first.");
    expect(kept(person).lines).toHaveLength(1);
    expect(kept(person)).toEqual(kept());
    expect(existsSync(file())).toBe(true);
    expect(existsSync(file(person))).toBe(false);
    expect((await amcMe()).said).toMatch(/^About you\. It counts in every folder on this computer, here and on the page\./);
  });

  test("are nobody's when the list of accounts was changed by hand", async () => {
    const person = account(userInfo().username);
    writeFileSync(usersConfigPath(project), "v: 1\nupdatedTs: 1\nusers: []\n");
    for (const words of [[], ["add", "Short answers first."], ["forget", "--all"]]) expect((await amcMe(...words)).problem, words.join(" ")).toContain("amc user verify");
    expect([existsSync(file()), existsSync(file(person))]).toEqual([false, false]);
  });
});
