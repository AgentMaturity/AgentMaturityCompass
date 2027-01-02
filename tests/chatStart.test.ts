import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { changeChoices } from "../src/you/aboutYouChoices.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { addUser, initUsersConfig, listVerifiedUsers, usersConfigPath } from "../src/auth/authApi.js";
import { registerModelsCommands } from "../src/cli-models-commands.js";
import { usualAis } from "../src/setup/nativeChatSetupIo.js";
import { chatStart, chatStartOf } from "../src/studio/chatStart.js";
import { changeAboutYou, readAboutYou, type AiChoice } from "../src/you/aboutYouStore.js";
import { THIS_COMPUTER } from "../src/you/personalFile.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { initWorkspace } from "../src/workspace.js";

const claude: AiChoice = { provider: "anthropic", model: "claude-x" }, gpt: AiChoice = { provider: "openai", model: "gpt-x" };
let root = "", home = "", workspace = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-chat-start-"));
  home = join(root, "home"); workspace = join(root, "workspace");
  mkdirSync(workspace); chmodSync(root, 0o700);
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "fixture-chat-start-only");
  for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]) vi.stubEnv(name, "");
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); process.exitCode = undefined; rmSync(root, { recursive: true, force: true }); });

const order = (person: string, ...ais: AiChoice[]) => changeAboutYou(person, value => ({ ...value, order: ais }));
const asBrowser = (id: string, demo = false) => chatStart({ principalId: `session:LOCAL_USER:${id}`, demo }, workspace);

/** Runs `amc models …` and gives what the person reads. */
async function type(...words: string[]): Promise<string> {
  const said: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => { said.push(line); });
  vi.spyOn(console, "error").mockImplementation((line: string) => { said.push(line); });
  const program = new Command().exitOverride();
  registerModelsCommands(program);
  await program.parseAsync(["node", "amc", "models", ...words]);
  return said.join("\n");
}

test("a new chat gets the order of the person who is signed in, and of nobody else", () => {
  const one = "11111111-1111-4111-8111-111111111111", two = "22222222-2222-4222-8222-222222222222";
  order(one, claude, gpt);
  expect(asBrowser(one)).toEqual({ start: { ais: [claude, gpt] } });
  expect(asBrowser(two)).toEqual({ start: { ais: [] } });
  expect(asBrowser(one, true)).toEqual({});
  expect(chatStart({ principalId: "local-admin", demo: false }, workspace)).toEqual({});
  expect(chatStartOf(null)).toBeNull();
});

test("a new chat gets the own names and the AI for each kind of work, and not a choice whose line is off", () => {
  const one = "11111111-1111-4111-8111-111111111111", mine = { ...claude, called: "Quick one" };
  changeAboutYou(one, value => changeChoices(value, { order: { was: [], is: [mine, gpt] }, work: { code: gpt, write: claude } }));
  expect(asBrowser(one)).toEqual({ start: { ais: [mine, gpt], work: { code: gpt, write: claude } } });
  const line = "a".repeat(32);
  changeAboutYou(one, value => ({ ...value, work: { code: { ...gpt, line } } }));
  expect(asBrowser(one)).toEqual({ start: { ais: [mine, gpt] } });
});

test("a file that AMC cannot read chooses nothing", async () => {
  order(THIS_COMPUTER, claude);
  writeFileSync(join(home, "state", "about-you", `${THIS_COMPUTER}.json`), "{");
  expect(chatStartOf(THIS_COMPUTER)).toEqual({ ais: [], damaged: true });
  expect(await usualAis(workspace)).toEqual([]);
  expect(await type("first", "claude", "claude-y")).toContain("AMC cannot read the file with your lines");
  expect(process.exitCode).toBe(1);
});

test("amc models first puts one AI in front, and says where that counts", async () => {
  const said = await type("first", "Claude", "claude-x");
  expect(said).toContain("Claude (claude-x) answers first in every new chat on this computer now, here and in the browser.");
  expect(said).toContain("An account with a name has its own order.");
  changeAboutYou(THIS_COMPUTER, value => ({ ...value, order: value.order.map(ai => ({ ...ai, called: "Slow one" })) }));
  await type("first", "openai", "gpt-x");
  await type("first", "anthropic", "claude-y"); // another model of the same company stands before the old one
  expect((await usualAis(workspace)).map(({ name, model }) => [name, model])).toEqual([["Claude", "claude-y"], ["OpenAI", "gpt-x"], ["Claude", "claude-x"]]);
  expect(await type("first", "nobody", "x")).toContain('AMC does not know the company "nobody"');
  expect(readAboutYou(THIS_COMPUTER)).toMatchObject({ order: [{ model: "claude-y" }, { model: "gpt-x" }, { model: "claude-x", called: "Slow one" }] });
});

test("the account with the name of the computer account has one order for the terminal and the browser", async () => {
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace, username: "somebody-else", password: "fixture-password-1" });
  expect(await type("first", "claude", "claude-x")).toContain("on this computer now, here and in the browser.");
  addUser({ workspace, username: userInfo().username, password: "fixture-password-2", roles: ["OWNER"] });
  expect(usersConfigPath(workspace)).toContain(workspace);
  expect(await usualAis(workspace)).toEqual([]); // the terminal belongs to the account now
  expect(await type("first", "claude", "claude-z")).toContain("in the terminal and in the browser");
  const { users } = listVerifiedUsers(workspace);
  expect(asBrowser(users.find(user => user.username === userInfo().username)!.userId)).toEqual({ start: { ais: [{ provider: "anthropic", model: "claude-z" }] } });
  expect(asBrowser(users.find(user => user.username === "somebody-else")!.userId)).toEqual({ start: { ais: [] } });
});
