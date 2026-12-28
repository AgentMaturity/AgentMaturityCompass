import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());
import { fence } from "./helpers/mockFence.js";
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
  for (const command of ["cat .env", "cat ../notes.txt", "git log --oneline -5"]) expect(answer(dir, command), command).toBe("asks");
  await sign(dir, rule("always", "npm start"));
  await sign(dir, { names: ["bash"], on: false });
  await sign(dir, { commands: true, ownYes: false });
  expect(line(dir)!.questions).toEqual({ always: ["npm start"] });
}, 60_000);

test("the list needs version 4 and plain commands, and only for the tool of commands", () => {
  const { tools } = startingToolsConfig();
  const list = (version: number, questions: unknown, on = "bash") => toolsConfigSchema.safeParse({ tools: { ...tools, version, allowedTools: on === "bash" ? [{ ...fencedCommandTool(), questions }] : [{ name: on, actionClass: "READ_ONLY", questions }] } }).error?.issues[0]?.message;
  expect(list(4, { skip: ["npm test"], always: ["git push"] })).toBeUndefined();
  expect(list(3, { always: ["git push"] })).toContain("version: 4");
  expect(list(4, { skip: ["a && b"] })).toContain("is not one plain command");
  expect(list(4, { skip: ["ls"] }, "ls")).toContain("applies only to the native bash tool");
});
