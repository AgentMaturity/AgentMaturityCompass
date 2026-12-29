import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import { registerRulesCommands } from "../src/cli-rules-commands.js";
import { defaultActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { governorOutcomes } from "../src/governor/yesOutcomes.js";
import { assertCommandAllowed, setMode } from "../src/mode/mode.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { rules } from "../src/setup/chat-commands/rules.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { initWorkspace } from "../src/workspace.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { listText, PASSWORD } from "./helpers/aiRules.js";

const prompt = vi.hoisted(() => vi.fn());
vi.mock("inquirer", async importOriginal => {
  const original = await importOriginal<typeof import("inquirer")>();
  return { ...original, default: { ...original.default, createPromptModule: () => prompt } };
});

const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const terminal = (value: boolean): void => { Object.defineProperty(process.stdin, "isTTY", { configurable: true, value }); };
let dir: string;
beforeEach(() => {
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "earlier-rules-test");
  terminal(false);
  dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-older-")));
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  vi.spyOn(process, "cwd").mockReturnValue(dir);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  prompt.mockReset();
  if (tty) Object.defineProperty(process.stdin, "isTTY", tty);
  else Reflect.deleteProperty(process.stdin, "isTTY");
  process.exitCode = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const enable = (): void => { writeRuntimeFirewallPolicy({ workspace: dir, mode: "warn" }); };
const policy = (): string => readFileSync(join(dir, ".amc/action-policy.yaml"), "utf8");
const changedList = (): void => {
  const { tools } = defaultToolsConfig();
  initToolsConfig(dir, { tools: { ...tools, allowedTools: tools.allowedTools.filter(tool => tool.name !== "bash") } });
};
async function cli(...args: string[]): Promise<string> {
  process.exitCode = undefined;
  const out: string[] = [], say = (line: string): void => { out.push(line); };
  vi.spyOn(console, "log").mockImplementation(say);
  vi.spyOn(console, "error").mockImplementation(say);
  const program = new Command().exitOverride();
  registerRulesCommands(program);
  await program.parseAsync(["node", "amc", "rules", ...args]);
  return out.join("\n");
}
async function chat(answer: () => string, words = "update", tools = "none"): Promise<string[]> {
  const lines: string[] = [], say = (line: string): void => { lines.push(line); };
  await rules.run(words, { workspace: dir, agentId: "default", tools, switches: () => [], say, log: say, own: { openVault: () => {} },
    question: async (message: string) => { say(message); return answer(); } } as unknown as ChatCommandView);
  return lines;
}
const preview = async (...args: string[]): Promise<{ digest: string; words: string[] }> => JSON.parse(await cli("update", ...args, "--json"));

test.each([true, false])("a script reviews, signs and goes back with the original firewall set to %s", async firewall => {
  if (firewall) enable();
  const before = [listText(dir), policy()], seen = await preview();
  expect((await cli("show")).split("\n")[0]).toContain("amc rules update");
  expect(before).toEqual([YAML.stringify(defaultToolsConfig()), YAML.stringify(defaultActionPolicy())]);
  expect(seen.digest).toMatch(/^[a-f0-9]{64}$/);
  const printed = await cli("update");
  for (const line of seen.words) expect(printed).toContain(line);
  expect(printed).toContain("amc rules update");
  expect(printed).toContain(seen.digest);
  expect([listText(dir), policy()]).toEqual(before);
  expect(JSON.parse(await cli("update", "--yes", seen.digest, "--json"))).toMatchObject({ signed: true, digest: seen.digest, words: seen.words });
  expect(governorOutcomes(dir).canSwitchOn).toBe(false);
  expect(await cli("show")).not.toContain("amc rules update");
  expect(await cli("update")).toBe("This folder already has the working rules.");
  const back = await preview("--back");
  expect(await cli("update", "--back")).toContain("amc rules update --back");
  expect(await cli("update", "--back", "--yes", seen.digest)).toMatch(/changed while/);
  expect(process.exitCode).toBe(1);
  expect(await cli("update", "--back", "--yes", back.digest)).toContain("earlier rules");
  expect([listText(dir), policy()]).toEqual([firewall ? before[0] : YAML.stringify(startingToolsConfig()), before[1]]);
  expect(prompt).not.toHaveBeenCalled();
});

test("the terminal asks a question with no as its default in each direction", async () => {
  const before = policy();
  terminal(true);
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  prompt.mockResolvedValueOnce({ yes: false }).mockResolvedValue({ yes: true });
  expect(await cli("update")).toBe("Nothing changed.");
  expect(prompt).toHaveBeenCalledWith([expect.objectContaining({ type: "confirm", default: false })]);
  expect(policy()).toBe(before);
  expect(await cli("update")).toContain("working rules");
  expect(policy()).not.toBe(before);
  expect(await cli("update", "--back")).toContain("earlier rules");
  expect(policy()).toBe(before);
  expect(prompt).toHaveBeenCalledTimes(3);
});

test.each([true, false])("the chat asks after the preview with the original firewall set to %s", async firewall => {
  if (firewall) enable();
  const seen = await preview(), before = listText(dir), tools = firewall ? "workspace" : "none";
  terminal(true);
  const lines = await chat(() => "", "update", tools);
  expect(lines.slice(1, -2)).toEqual(seen.words);
  expect(lines.slice(-2)).toEqual(["Sign this change? (y/N) ", "Nothing changed."]);
  expect(listText(dir)).toBe(before);
  expect((await chat(() => "y", "update", tools)).at(-1)).toMatch(/working rules.*\/exit.*amc chat/);
  expect(governorOutcomes(dir).canSwitchOn).toBe(false);
  expect(await chat(() => "yes")).toEqual(["This folder already has the working rules."]);
});

test("an owner sees that a hand-written list stays, and reads again after a change", async () => {
  enable();
  const { digest } = await preview();
  changedList();
  const mine = listText(dir);
  expect(await cli("update", "--yes", digest)).toContain("changed while");
  expect(listText(dir)).toBe(mine);
  terminal(true);
  const seen = await chat(() => "");
  expect(seen.join(" ")).toContain("The list of tools stays as it is.");
  await expect(chat(() => { initToolsConfig(dir, defaultToolsConfig()); return "yes"; })).rejects.toThrow(/changed while/);
  changedList();
  await chat(() => "yes");
  expect(listText(dir)).toBe(mine);
});

test("the terminal checks the owner again when a second account joins", async () => {
  initUsersConfig({ workspace: dir, username: "ana", password: PASSWORD });
  const before = policy(), { digest } = await preview();
  terminal(true);
  await expect(chat(() => {
    addUser({ workspace: dir, username: "ben", password: "another long password", roles: ["OPERATOR"] });
    return "y";
  })).rejects.toThrow(/owner.*Review working rules/);
  terminal(false);
  expect(await cli("update", "--yes", digest)).toContain("Review working rules");
  expect(process.exitCode).toBe(1);
  expect(policy()).toBe(before);
});

test("agent markers and agent mode keep the signed rules in place", async () => {
  const before = policy(), { digest } = await preview();
  vi.stubEnv("AMC_STARTED_BY_AI", "1");
  expect(await cli("update", "--yes", digest)).toContain("agent marker");
  terminal(true);
  await expect(chat(() => "yes")).rejects.toThrow(/agent marker/);
  vi.stubEnv("AMC_STARTED_BY_AI", "");
  setMode(dir, "agent");
  expect(() => assertCommandAllowed(dir, "rules update")).toThrow(/agent mode/);
  expect(await cli("update", "--yes", digest)).toContain("agent mode");
  expect(policy()).toBe(before);
});
