import { fence } from "./helpers/mockFence.js";
import * as operator from "../src/vault/operatorContext.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import * as terminal from "../src/rules/rulesCli.js";
import { VAULT_LOCKED_MESSAGE } from "../src/vault/vaultLockedError.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { LOOKING } from "../src/rules/keptNames.js";
import { looksOf, wholeLine } from "../src/rules/onlyLooks.js";
import { readShellCommand } from "../src/enforce/shellCommandJudge.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());
import { everything, folder, listText, press, refused, removeFolders, sign, view } from "./helpers/aiRules.js";
import { installLayer, removeLayer } from "./helpers/managedLayer.js";
import * as auth from "../src/auth/authApi.js";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import { defaultActionPolicy, initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { deletesOrSends, questionFor, signedRuleFor } from "../src/rules/commandQuestions.js";
import { fencedCommandTool, startingToolsConfig, withWorkingYes } from "../src/setup/startingRules.js";
import { toolsConfigSchema, type ToolsConfig } from "../src/toolhub/toolsSchema.js";

const rule = (list: "never" | "always" | "skip", text: string, on = true) => ({ rule: { list, text, on } });
const listOf = (dir: string): ToolsConfig => YAML.parse(listText(dir)) as ToolsConfig;
const line = (dir: string) => listOf(dir).tools.allowedTools.find(({ name }) => name === "bash");
const answer = (dir: string, command: string, more: object = {}) => questionFor(dir, listOf(dir), { command, ...more }).is;
/** One owner whose own yes is enough, commands on, and the secret files closed for them. */
async function alone(): Promise<string> {
  const dir = folder();
  initUsersConfig({ workspace: dir, username: "ana", password: "a long password for a test" });
  await sign(dir, { commands: true, ownYes: true });
  return dir;
}

beforeEach(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "command-questions"); Object.assign(fence, { there: true, commands: [], end: {} }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); removeLayer(); removeFolders(); });

test("a rule covers exactly one command, and everything that AMC cannot see into asks", async () => {
  const dir = await alone(), signed = await sign(dir, rule("skip", "npm test"));
  expect(signed.words).toEqual(["Runs without a question from now on: npm test."]);
  expect(signed.weaker).toEqual([expect.stringMatching(/^npm test runs without asking you\. An agent can change what it does, .*It can change files in this folder, and it cannot reach the network\./)]);
  expect(listOf(dir).tools.version).toBe(4);
  for (const command of ["npm test", "npm  test", "npm test && npm test"]) expect(answer(dir, command), command).toBe("free");
  for (const command of ["npm test -- --watch", "npm test && rm x", "npm test; ls", "npm test | cat", "npm test > out.txt", "npm test &", "NODE_OPTIONS=x npm test", "npm test $(cat x)", "env npm test", "bash -c 'npm test'", "npm test extra", "npm"]) expect(answer(dir, command), command).toBe("asks");
  expect([answer(dir, "npm test", { workdir: "." }), answer(dir, "npm test", { workdir: "sub" }), answer(dir, "npm test", { workdir: "/" })]).toEqual(["free", "asks", "asks"]);
  expect(signedRuleFor(dir, { name: "bash", arguments: { command: "npm test" } })).toBe("npm test");
  expect((await sign(dir, rule("skip", "npm test", false))).words).toEqual(["Asks again: npm test."]);
  expect([answer(dir, "npm test"), line(dir)!.questions]).toEqual(["asks", {}]);
}, 60_000);

test("never wins, then always asks, then without a question", async () => {
  const dir = await alone();
  for (const list of ["skip", "always"] as const) await sign(dir, rule(list, "npm test"));
  expect([answer(dir, "npm test"), answer(dir, "npm test -- --watch"), answer(dir, "npm start")]).toEqual(["always", "always", "asks"]);
  expect((await view(dir)).commands!.rules).toMatchObject({ always: ["npm test"], skip: ["npm test"], asks: null, notes: [expect.stringContaining("under Always asks and under Runs without a question asks")] });
  await sign(dir, rule("never", "npm test"));
  expect(answer(dir, "npm test")).toBe("never");
  const less = await sign(dir, rule("always", "npm test", false));
  expect([less.words, less.weaker]).toEqual([["No longer always asks: npm test."], ["AMC no longer always asks before: npm test."]]);
}, 60_000);

test("a hand-written rule changes nothing for a command that deletes, sends or leaves the folder", async () => {
  const commands = ["rm x", "mv a b", "npm publish", "npm run release:all", "curl x", "find . -delete", "ls ~/Documents", "ls ~", "ls /etc", "ls ..", "ls ../other", "ls a/../../b", "cp --target-directory=/tmp a", "node", "npx eslint", "sudo ls", "env ls"];
  const { tools } = startingToolsConfig(), plain = commands.filter((command) => command !== "ls ~/Documents" && command !== "ls ~");
  const dir = folder({ tools: { ...tools, version: 4, allowedTools: [...tools.allowedTools, { ...fencedCommandTool(), questions: { skip: [...plain, "ls"] } }] } } as unknown as ToolsConfig);
  initUsersConfig({ workspace: dir, username: "ana", password: "a long password for a test" });
  await sign(dir, { closed: { commands: true } });
  await sign(dir, { ownYes: "on" });
  expect(answer(dir, "ls")).toBe("free");
  for (const command of commands) expect(["asks", "never"], command).toContain(answer(dir, command));
  expect(["git push", "git branch -D x", "rm -r a", "FOO=1 rm a", "docker system prune", "make deploy"].map((words) => deletesOrSends(words.split(" ")))).toEqual(Array(6).fill(true));
  expect(["npm test", "ls -la", "git status", "npm run lint", "make test"].map((words) => deletesOrSends(words.split(" ")))).toEqual(Array(5).fill(false));
  // Git gets names of files and branches too, so there a word counts only when it stands alone.
  for (const command of ["git remote remove origin", "git worktree prune", "git fetch --prune", "git branch -rd a/b", "git tag -d v1", "git reflog expire --all", "git update-ref refs/heads/a b", "git submodule deinit lib"]) expect(deletesOrSends(command.split(" ")), command).toBe(true);
  for (const command of ["git log --oneline docs/release.md", "git diff feature/clean-up", "git show HEAD~1"]) expect(deletesOrSends(command.split(" ")), command).toBe(false);
}, 60_000);

test("the field refuses a command that must keep its question, and writes nothing", async () => {
  const dir = await alone();
  // Use one signed-in session for every request so the files include the session from the start.
  const user = auth.listVerifiedUsers(dir).users.find(one => one.username === "ana")!;
  const session = auth.createSession({ workspace: dir, user });
  vi.spyOn(auth, "createSession").mockReturnValue(session);
  const before = everything(dir), said = async (text: string) => refused(await press(dir, rule("skip", text))).at(-1);
  expect(await said("node")).toBe("node can run anything, so this would be a yes to everything. Name the whole command, for example node build.js.");
  expect(await said("npm")).toBe("npm can run anything, so this would be a yes to everything. Name the whole command, for example npm test.");
  for (const command of ["git push", "rm -r dist", "npm publish"]) expect(await said(command), command).toBe("Deleting and sending always ask.");
  expect(await said("env npm test")).toContain("This command starts another one.");
  for (const command of ["ls /etc", "cc -I/usr/include a.c", "node read.js a.txt,../b.txt", "node read.js at:/etc/hosts", "node read.js file:///etc/hosts"]) expect(await said(command), command).toContain("a place outside this folder");
  expect(await said("npm test && ls")).toBe("Write one command, without && or |.");
  expect(everything(dir)).toEqual(before);
}, 60_000);

test("without the fence, with open names, with two people or with a stricter house nothing skips, and the page says why", async () => {
  const dir = await alone();
  await sign(dir, rule("skip", "npm test"));
  const state = async (): Promise<unknown[]> => [answer(dir, "npm test"), (await view(dir)).commands!.rules!.asks, refused(await press(dir, rule("skip", "ls"))).at(-1)];
  const asks = (why: string) => ["asks", why, why];
  fence.there = false;
  expect(await state()).toEqual(asks("AMC takes the question away only for a command inside its fence, and there is none here."));
  fence.there = true;
  installLayer({ approvals: { requiredClasses: ["WRITE_HIGH"] } });
  expect(await state()).toEqual(asks("Your organisation wants a yes for each command, so this rule would change nothing."));
  removeLayer();
  const policy = withWorkingYes(defaultActionPolicy());
  initActionPolicy(dir, { ...policy, actions: policy.actions.map((one) => { if (one.actionClass !== "WRITE_HIGH") return one; const { executeOnApproval: _yes, ...kept } = one; return { ...kept, sensitive: true }; }) });
  expect(await state()).toEqual(asks("The house rules want a person for each command, so this rule would change nothing."));
  initActionPolicy(dir, policy);
  expect(answer(dir, "npm test")).toBe("free");
  await sign(dir, { closed: { commands: false } });
  expect(await state()).toEqual(["asks", "First close the secret files for commands, under Read files.", undefined]);
  expect(answer(dir, "ls")).toBe("asks");
  const before = listText(dir);
  expect(await press(dir, rule("skip", "ls"))).toMatchObject({ status: 200, data: { signed: false,
    words: expect.arrayContaining([expect.stringContaining("Commands may not read or change these files:"), "Runs without a question from now on: ls."]) } });
  expect(listText(dir)).toBe(before);
  await sign(dir, rule("skip", "ls"));
  expect(line(dir)!.nativeSandbox!.hiddenNames).toEqual(expect.arrayContaining(listOf(dir).tools.allowedTools.find(tool => tool.name === "fs.read")!.deny!.paths!.filter(path => path.includes(".env"))));
  expect(answer(dir, "ls")).toBe("free");
  expect(answer(dir, "npm test")).toBe("free");
  await sign(dir, { ownYes: "two" });
  expect(await state()).toEqual(asks("Two people have to say yes to a command here, so a rule cannot take the question away."));
  expect(signedRuleFor(dir, { name: "bash", arguments: { command: "npm test" } })).toBeNull();
}, 60_000);

test("a second person in the folder ends it", async () => {
  const dir = await alone();
  await sign(dir, rule("skip", "npm test"));
  addUser({ workspace: dir, username: "ben", password: "another long password", roles: ["OWNER"] });
  // The signed rule about one own yes still counts until an owner answers that question, and so does this rule.
  expect(answer(dir, "npm test")).toBe("free");
  await sign(dir, { ownYes: "two" });
  expect(answer(dir, "npm test")).toBe("asks");
}, 60_000);

test("looking around is one press, and commands that come back ask again", async () => {
  const dir = await alone();
  expect((await view(dir)).commands!.rules!.looking).toEqual(["ls src", "cat README.md", "git status"]);
  const { weaker } = await sign(dir, { looking: true });
  expect(weaker.join(" ")).toContain("Commands that only look run without asking you");
  expect([line(dir)!.questions, (await view(dir)).commands!.rules!.looking]).toEqual([{ looking: true }, []]);
  for (const command of ["ls src", "cat README.md", "git status"]) expect(answer(dir, command), command).toBe("free");
  for (const command of ["cat .env", "cat ../notes.txt", "git log -p -5"]) expect(answer(dir, command), command).toBe("asks");
  await sign(dir, rule("always", "npm start"));
  await sign(dir, { names: ["bash"], on: false });
  await sign(dir, { commands: true, ownYes: false });
  expect(line(dir)!.questions).toEqual({ always: ["npm start"] });
}, 60_000);

test("one more word than looking needs brings the question back", async () => {
  const dir = await alone();
  await sign(dir, { looking: true });
  execFileSync("git", ["init", "-q"], { cwd: dir, env: { PATH: process.env["PATH"], GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  mkdirSync(join(dir, "src"), { recursive: true });
  for (const command of ["git log -5", "git log -n 5", "git log --oneline -5", "git show --stat", "git diff --stat", "git diff --name-only --cached", "find src -name x", "sed -n 1,20p README.md", "git log -5 && git status"]) {
    expect(answer(dir, command), command).toBe("free");
  }
  for (const command of ["git log '-5 --oneline'", "git diff '--stat --cached'", "GIT_DIR=/x git log -5", "env GIT_DIR=/x git log -5", "git log -5 | sh", "git log -5 > a", "git log -p -5", "git log -5 --format=%G?", "git log -5 --show-signature", "git log -5 --output=a", "git log -5 main",
    "git diff", "git show", "git diff --stat --ext-diff", "git diff --stat --output=a", "git diff --stat HEAD~1", "git show --stat main:.env", "git -c core.pager=x log -5", "git -C src log -5", "git --git-dir=x log -5", "./git log -5",
    "find . -name x -exec rm {} \\;", "find . -name x -delete", "find . -name x -fprint a", "find ../ -name x", "find ~ -name x", "find -L src -name x", "find src -newer x",
    "sed -n '1,20p;w out' README.md", "sed -n '1,20w out' README.md", "sed -i s/a/b/ README.md", "sed -n 1,20p .env", "sed -n 1,20p ../notes.txt", "sed 1,20p README.md", "sed -n -f x README.md", "sed -n '1e date' README.md", "cd src && sed -n 1,20p a", "$(git log -5)"]) {
    expect(answer(dir, command), command).toBe("asks");
  }
}, 60_000);

test("git status and git diff --stat ask where the settings of Git name a filter or another Git folder lies inside", async () => {
  const dir = await alone(), lines = ["git status", "git status --short", "git diff --stat"], all = (): string[] => lines.map((command) => answer(dir, command));
  await sign(dir, { looking: true });
  const git = (cwd: string, ...words: string[]): void => { execFileSync("git", words, { cwd, env: { PATH: process.env["PATH"], GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }, stdio: "pipe" }); };
  const free = ["free", "free", "free"], asks = ["asks", "asks", "asks"], config = join(dir, ".git", "config");
  // Without a Git folder Git has nothing to start.
  expect(all()).toEqual(free);
  git(dir, "init", "-q");
  // A branch with such a name is no filter.
  git(dir, "config", "branch.add-filter.remote", "origin");
  expect(all()).toEqual(free);
  const usual = readFileSync(config, "utf8");
  for (const more of ['[filter "x"]\n\tclean = program\n', "[Filter.x]\n\tclean = program\n", "[include]\n\tpath = other\n", '[includeIf "gitdir:."]\n\tpath = other\n', '[core][filter "x"] clean = program\n']) {
    writeFileSync(config, usual + more);
    expect(all(), more).toEqual(asks);
    expect(answer(dir, "git log -5"), more).toBe("free");
  }
  writeFileSync(config, usual);
  mkdirSync(join(dir, "inner"));
  git(join(dir, "inner"), "init", "-q");
  git(join(dir, "inner"), "-c", "user.name=a", "-c", "user.email=a@b.c", "commit", "-q", "--allow-empty", "-m", "first");
  git(dir, "-c", "advice.addEmbeddedRepo=false", "add", "inner");
  expect(all()).toEqual(asks);
}, 60_000);

test("the settings of a Git folder count also when it lies above this folder, or when this folder is one itself", async () => {
  const dir = await alone();
  await sign(dir, { looking: true });
  writeFileSync(join(dir, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(dir, "config"), '[core]\n\tworktree = .\n[filter "x"]\n\tclean = program\n');
  expect(answer(dir, "git status")).toBe("asks");
  const app = join(dir, "app"), git = join(dir, ".git"), looks = (command: string): readonly boolean[] => looksOf(app, listOf(dir), wholeLine(readShellCommand(command)));
  mkdirSync(app); mkdirSync(git);
  writeFileSync(join(git, "config"), '[filter "x"]\n\tclean = program\n');
  expect([looks("git status"), looks("git diff --stat"), looks("git log -5")]).toEqual([[false], [false], [true]]);
  writeFileSync(join(git, "config"), "[core]\n\tbare = false\n");
  expect([looks("git status"), looks("git diff --stat")]).toEqual([[true], [true]]);
}, 60_000);

test("the list needs version 4 and plain commands, and only for the tool of commands", () => {
  const { tools } = startingToolsConfig();
  const list = (version: number, questions: unknown, on = "bash") => toolsConfigSchema.safeParse({ tools: { ...tools, version, allowedTools: on === "bash" ? [{ ...fencedCommandTool(), questions }] : [{ name: on, actionClass: "READ_ONLY", questions }] } }).error?.issues[0]?.message;
  expect(list(4, { skip: ["npm test"], always: ["git push"] })).toBeUndefined();
  expect(list(3, { always: ["git push"] })).toContain("version: 4");
  expect(list(4, { skip: ["a && b"] })).toContain("is not one plain command");
  expect(list(4, { skip: ["ls"] }, "ls")).toContain("applies only to the native bash tool");
});

async function lookingFolder(): Promise<string> {
  const dir = await alone();
  await sign(dir, { looking: true });
  mkdirSync(join(dir, "src"));
  for (const name of ["a", "src/x", "README.md", ".env"]) writeFileSync(join(dir, name), "sample");
  return dir;
}

test("looking follows file limits and reads the whole command line", async () => {
  const dir = await lookingFolder();
  symlinkSync("..", join(dir, "link"));
  for (const command of ["cat a", "cat -- a", "head -n 2 a", "diff a README.md", "grep -r x src", "ls src && cat src/x"]) {
    expect(answer(dir, command), command).toBe("free");
  }
  for (const command of ["cat link/x", "cat link/../x", "cat -- .env", "cat -- ../x", "diff src a", "cd src && cat x",
    "cat a > copy", "cat $HOME", "grep -rA 9 x src", "grep --file=.env a", "head -n 2 .env"]) {
    expect(answer(dir, command), command).toBe("asks");
  }
});

test("a step back to the folder above asks, also through a plain folder", async () => {
  const dir = await lookingFolder();
  expect(answer(dir, "cat src/../README.md")).toBe("asks");
  expect(answer(dir, "cat missing/../README.md")).toBe("asks");
  expect(answer(dir, "cat src/../../README.md")).toBe("asks");
  expect(answer(dir, "cat src/../.env")).toBe("asks");
});

test("a file with the name of an option and a project program both need a question", async () => {
  const dir = await lookingFolder();
  expect(answer(dir, "cat a -n")).toBe("free");
  writeFileSync(join(dir, "-n"), "data");
  expect(answer(dir, "cat a -n")).toBe("asks");
  const bin = join(dir, "node_modules/.bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "cat"), "exit 0", { mode: 0o755 });
  vi.stubEnv("PATH", bin + delimiter + process.env.PATH);
  expect(answer(dir, "cat a")).toBe("asks");
});

test("recursive search asks about a nested Git folder and stops at twenty thousand entries", async () => {
  const dir = await lookingFolder();
  mkdirSync(join(dir, "src/one/two/three/.git"), { recursive: true });
  expect(answer(dir, "grep -r x src")).toBe("asks");
  const many = join(dir, "many");
  mkdirSync(many);
  for (let i = 0; i < 20_000; i++) writeFileSync(join(many, String(i)), "");
  expect(answer(dir, "grep -r x many")).toBe("free");
  writeFileSync(join(many, "last"), "");
  expect(answer(dir, "grep -r x many")).toBe("asks");
});

test("turning off file reading leaves only the exact lines that show names", async () => {
  const dir = await lookingFolder();
  await sign(dir, { names: ["fs.read"], on: false });
  for (const command of LOOKING) expect(answer(dir, command), command).toBe("free");
  for (const command of ["cat README.md", "grep x a", "head a", "ls src"]) expect(answer(dir, command), command).toBe("asks");
});

test("a list of seven lines covers only those commands", async () => {
  const dir = await alone(), list = listOf(dir);
  const old = { tools: { ...list.tools, allowedTools: list.tools.allowedTools.map(tool => tool.name === "bash" ? { ...tool, questions: { skip: [...LOOKING] } } : tool) } };
  expect(LOOKING).toHaveLength(7);
  for (const command of LOOKING) expect(questionFor(dir, old, { command }).is, command).toBe("free");
  for (const command of ["ls src", "cat a", "git status --long"]) expect(questionFor(dir, old, { command }).is, command).toBe("asks");
});

test("a web address is not a path outside the folder", async () => {
  const dir = await alone(), command = "npm test https://example.com/a";
  await sign(dir, rule("skip", command));
  expect(answer(dir, command)).toBe("free");
});

async function chatRule(workspace: string, words: string, replies: string[], openVault = () => {}) {
  vi.spyOn(operator, "interactiveOperator").mockReturnValue({ ok: true });
  const { rules } = await import("../src/setup/chat-commands/rules.js");
  const said: string[] = [], print = (line: string) => { said.push(line); };
  const question = vi.fn(async (_text: string) => replies.shift() ?? "");
  await rules.run(words, { workspace, agentId: "default", own: { openVault }, switches: () => [], question, say: print, log: print } as unknown as ChatCommandView);
  return { said: said.join("\n"), asked: question.mock.calls.map(([text]) => text) };
}

test.each([
  ["never 'git push'", "git push", "never"], ['ask "npm test"', "npm test", "always"], ["allow npm test", "npm test", "free"]
])("/rules %s shows the change and signs on yes", async (words, command, state) => {
  const dir = await alone();
  vi.spyOn(terminal, "personRefusal").mockReturnValue(null);
  const before = listText(dir);
  const declined = await chatRule(dir, words, [""]);
  expect(declined.said).toContain(terminal.NOT_SIGNED);
  expect(listText(dir)).toBe(before);
  const result = await chatRule(dir, words, ["y"]);
  expect(result.asked).toEqual(["Sign this change? (y/N) "]);
  expect(result.said).toContain("AMC signed the change.");
  expect(answer(dir, command)).toBe(state);
  await chatRule(dir, "remove " + command, ["yes"]);
  expect(answer(dir, command)).toBe("asks");
});

test("the four changes to /rules only explain which programs can run", async () => {
  const dir = await alone();
  vi.spyOn(terminal, "personRefusal").mockReturnValue(null);
  for (const [words, sentence] of [
    ["only npm", "from now on it may run only what begins with npm."],
    ["only git", "from now on it may also run what begins with git."],
    ["remove npm", "it may no longer run what begins with npm."],
    ["remove git", "from now on it may run every command again, not only what begins with git."]
  ] as const) expect((await chatRule(dir, words, ["y"])).said).toContain(sentence);
});

test("the terminal asks about each weaker rule before signing a removal", async () => {
  const dir = await alone();
  vi.spyOn(terminal, "personRefusal").mockReturnValue(null);
  await chatRule(dir, "ask npm test", ["y"]);
  await chatRule(dir, "never npm test", ["y"]);
  const before = listText(dir);
  const declined = await chatRule(dir, "remove npm test", ["y", ""]);
  expect(declined.asked).toEqual(["Allow this? (y/N) ", "Sign this change? (y/N) "]);
  expect(listText(dir)).toBe(before);
  await chatRule(dir, "remove npm test", ["yes", "y"]);
  expect(answer(dir, "npm test")).toBe("asks");
});

test.each([["reach", "example.org"], ["value", "DATABASE_URL"]])("/rules %s adds and removes a signed choice", async (action, name) => {
  const dir = await alone();
  vi.spyOn(terminal, "personRefusal").mockReturnValue(null);
  vi.stubEnv("DATABASE_URL", "eight123");
  const before = listText(dir);
  await chatRule(dir, action + " " + name, [""]);
  expect(listText(dir)).toBe(before);
  const added = await chatRule(dir, action + " " + name, ["y", "y"]);
  expect(added.said).toContain("AMC signed the change.");
  expect(listText(dir)).toContain(name);
  const read = await chatRule(dir, "", []);
  expect(read.said).toContain(name);
  expect([added.said, read.said, listText(dir)].join(" ")).not.toContain("eight123");
  expect((await chatRule(dir, "remove " + name, ["y"])).said).toContain("AMC signed the change.");
  expect(listText(dir)).not.toContain(name);
});

test("the chat gives the shell command without a person and leaves a locked vault closed", async () => {
  const dir = await alone(), before = listText(dir);
  const person = vi.spyOn(terminal, "personRefusal").mockReturnValue("Signing needs a person.");
  const result = await chatRule(dir, "never git push", []);
  expect(result.asked).toEqual([]);
  expect(result.said).toContain("amc rules never 'git push'");
  person.mockReturnValue(null);
  await expect(chatRule(dir, "never git push", [], () => { throw new Error(VAULT_LOCKED_MESSAGE); })).rejects.toThrow(VAULT_LOCKED_MESSAGE);
  expect(listText(dir)).toBe(before);
});

test("removing a value in /rules takes it away from the next terminal command", async () => {
  const { madeUpFence } = await import("./helpers/commandFolder.js");
  const { trustFolderForTest } = await import("./helpers/trustFolder.js");
  const { runPersonCommand } = await import("../src/sandbox/personCommand.js");
  const workspace = await alone(), backend = madeUpFence();
  const run = () => runPersonCommand({ workspace, command: "printenv PROJECT_TEST_VALUE", via: "terminal", person: "this-computer", backend });
  vi.stubEnv("PROJECT_TEST_VALUE", "eight123");
  await chatRule(workspace, "value PROJECT_TEST_VALUE", ["y", "y"]);
  trustFolderForTest(workspace);
  expect((await run()).exitCode).toBe(0);
  expect(backend.asked[0]?.policy.toolNames?.PROJECT_TEST_VALUE).toBe("eight123");
  await chatRule(workspace, "remove PROJECT_TEST_VALUE", ["y"]);
  trustFolderForTest(workspace);
  expect((await run()).exitCode).toBe(0);
  expect(backend.asked[1]?.policy.toolNames?.PROJECT_TEST_VALUE).toBeUndefined();
});

test("each example on the looking rule runs without a question", async () => {
  const dir = await lookingFolder();
  const { LOOKING_LINES } = await import("../src/rules/onlyLooks.js");
  for (const command of [...LOOKING, ...LOOKING_LINES]) expect(answer(dir, command), command).toBe("free");
  expect(wholeLine(readShellCommand("if env ls; then ls; fi"))).toEqual([]);
});

test.each(["commondir", "config.worktree", "sharedindex.abc", "gitfile"])("git diff asks about a repository with %s", async entry => {
  const dir = await lookingFolder(), git = join(dir, ".git");
  expect(answer(dir, "git diff --stat")).toBe("free");
  if (entry === "gitfile") writeFileSync(git, "gitdir: elsewhere");
  else {
    mkdirSync(git);
    writeFileSync(join(git, "config"), "[core]\n");
    expect(answer(dir, "git diff --stat")).toBe("free");
    writeFileSync(join(git, entry), "other");
  }
  expect(answer(dir, "git diff --stat")).toBe("asks");
});

test("a chat can allow each command of a simple line and explains when it asks again", async () => {
  const { chatKeepsQuestion } = await import("../src/rules/commandQuestions.js");
  const dir = await alone();
  mkdirSync(join(dir, "src"));
  const reason = (command: string) => chatKeepsQuestion(dir, { command, workdir: "." });
  for (const command of ["pwd && ls", "cd src && ls", "ls | cat", "ls; pwd"]) expect(reason(command), command).toBeNull();
  expect(reason("cd src && cd src && ls")).toContain("which folder");
  expect(reason("if env ls; then ls; fi")).toContain("each command");
  expect(reason("env ls")).toContain("starts another one");
  expect(reason("pwd && rm notes")).toBe("Deleting and sending always ask.");
  expect(reason("ls && cat ../notes")).toContain("outside this folder");
});

test.each(["always", "never"] as const)("the %s rule on a script keeps its question through sh", async list => {
  const { chatKeepsQuestion } = await import("../src/rules/commandQuestions.js");
  const { readChatCommand } = await import("../src/enforce/shellCommandJudge.js");
  const dir = await alone(), command = "sh check.sh", step = { command, workdir: "." };
  expect(wholeLine(readChatCommand(command))).toHaveLength(1);
  expect(wholeLine(readShellCommand(command))).toEqual([]);
  expect(chatKeepsQuestion(dir, step)).toContain("which file");
  writeFileSync(join(dir, "check.sh"), "pwd\n");
  expect(chatKeepsQuestion(dir, step)).toBeNull();
  await sign(dir, rule(list, "./check.sh"));
  expect(chatKeepsQuestion(dir, step)).toContain("a rule names it");
});

test("only the first offer of commands also offers looking around", async () => {
  const dir = folder();
  initUsersConfig({ workspace: dir, username: "ana", password: "a long password for a test" });
  expect((await view(dir)).commands?.lookFirst).toBe(true);
  await sign(dir, { commands: true, ownYes: true });
  expect((await view(dir)).commands?.lookFirst).toBe(false);
  await sign(dir, { names: ["bash"], on: false });
  expect((await view(dir)).commands?.lookFirst).toBe(false);
});

test("command hints name only values that this folder could give to a command", async () => {
  const { namesWithValue } = await import("../src/sandbox/commandNames.js");
  const env = { PORT: "private-value", APP_URL: "private-address", HOME: "home", OPENAI_API_KEY: "private-key", EMPTY: "" };
  for (const text of ["$PORT", "${PORT}", "process.env.PORT", 'process.env["PORT"]', "os.environ['PORT']", 'os.environ.get("PORT")', 'getenv("PORT")'])
    expect(namesWithValue(text, env), text).toEqual(["PORT"]);
  expect(namesWithValue("PORT $EMPTY $HOME $OPENAI_API_KEY APP_URL APP_URL", env)).toEqual(["APP_URL"]);
});

test("looking around accepts only the forms that show files, names or commit information", async () => {
  const dir = await lookingFolder(), rules = listOf(dir);
  const pairs = [
    ["git log -1", "git log"],
    ["git log -n 3", "git log -n"],
    ["git log --max-count=4", "git log --max-count=all"],
    ["git log --graph -10", "git log --graph"],
    ["git log --all -10", "git log --all -10 --patch"],
    ["git log --reverse -4", "git log --reverse -4 --raw"],
    ["git log --merges -2", "git log --merges -2 --follow a"],
    ["git log --no-merges -2", "git log --no-merges -2 README.md"],
    ["git log --first-parent -4", "git log --first-parent -4 -p"],
    ["git log --decorate -8", "git log --decorate -8 --notes"],
    ["git log --no-decorate -8", "git log --no-decorate -8 --stat HEAD"],
    ["git log --abbrev-commit -7", "git log --abbrev-commit -7 --pretty=raw"],
    ["git log --name-only -3", "git log --name-only -3 src"],
    ["git log --name-status -3", "git log --name-status -3 -- .env"],
    ["git log --shortstat --oneline -2", "git log --shortstat --oneline -2 --no-patch"],
    ["git show --name-only", "git show --name-only HEAD"],
    ["git show --name-status", "git show --name-status --format=fuller"],
    ["git show --shortstat", "git show --shortstat --textconv"],
    ["git show --numstat", "git show --numstat -w"],
    ["git show --oneline --stat", "git show --oneline"],
    ["git diff --numstat", "git diff --numstat --patch"],
    ["git diff --shortstat", "git diff --shortstat --ext-diff"],
    ["git diff --name-status", "git diff --name-status -- src"],
    ["git diff --cached --stat", "git diff --cached"],
    ["git diff --staged --name-only", "git diff --staged --name-only --color"],
    ["find src", "find src -print"],
    ["find src -type f", "find src -type"],
    ["find src -mindepth 1", "find src -mindepth"],
    ["find src -maxdepth 2", "find src -maxdepth 2 -ls"],
    ["find src -iname x", "find src -iname x -ok echo"],
    ["find src -path src/x", "find src -path src/x -print0"],
    ["find src -ipath src/x", "find src -ipath src/x -delete"],
    ["find src -type f -name x", "find src -type f -name x -exec date"],
    ["find src -name a -iname x", "find src -name a -o -iname x"],
    ["find src -name x -type f", "find src -name x -type f -fprint a"],
    ["sed -n 1p a", "sed -n 1p"],
    ["sed -n 2,3p a", "sed -n 2,3d a"],
    ["sed -n 4p src/x", "sed -n 4p ../x"],
    ["sed -n 5p README.md", "sed -n 5p -i README.md"],
    ["sed -n 1p a src/x", "sed -n 1p a .env"],
    ["sed -n 1,8p src/x a", "sed -n 1,8p src/x -e"],
    ["cat -n a", "cat --number a"],
    ["cat -b src/x", "cat -b src/../a"],
    ["head -3 README.md", "head -3 ../README.md"],
    ["head -c 4 a", "head -c 4 .env"],
    ["tail -n 2 a", "tail -n 2 .env"],
    ["wc -lw README.md", "wc -lw .env"],
    ["wc -c src/x", "wc --files0-from=a"],
    ["cut -c 1 a", "cut -c 1 ../a"],
    ["cmp -s a src/x", "cmp -s a .env"],
    ["diff -u a src/x", "diff -r a src/x"],
    ["du -h src", "du --dereference src"],
    ["file -b README.md", "file -f README.md"],
    ["stat src/x", "stat .env"],
    ["which -a git", "which -Z git"],
    ["grep -n x src/x", "grep -n x .env"],
    ["grep -ri x src", "grep -Ri x src"],
    ["ls -1 src", "ls -1 ../src"],
    ["pwd -P", "pwd -x"],
    ["pwd && cat README.md", "pwd && cat .env"],
    ["ls src | wc -l", "ls src | sh"],
    ["git log -2 && git show --numstat", "git log -2 && git show --patch"]
  ] as const;
  for (const [free, asks] of pairs) {
    expect(questionFor(dir, rules, { command: free }).is, free).toBe("free");
    expect(questionFor(dir, rules, { command: asks }).is, asks).toBe("asks");
  }
});
