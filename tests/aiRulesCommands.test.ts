import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { fence } from "./helpers/mockFence.js";
import { agentCall, OWNER_ONE, OWNER_TWO } from "./helpers/agentCall.js";
import { everything, folder, listText, press, refused, removeFolders, sign, view } from "./helpers/aiRules.js";
import { stopped } from "../src/console/assets/chat/workFacts.js";
import { fencedCommandTool, startingToolsConfig } from "../src/setup/startingRules.js";
import { validateToolRequest } from "../src/toolhub/toolhubValidators.js";
import type { ToolDefinition, ToolsConfig } from "../src/toolhub/toolsSchema.js";

const rule = (list: "never" | "starts" | "exact", text: string, on = true) => ({ rule: { list, text, on } });
/** A folder with commands on. `more` stands in the line for commands. */
const withCommands = (more: Partial<ToolDefinition> = {}): string => {
  const list = startingToolsConfig();
  return folder({ tools: { ...list.tools, allowedTools: [...list.tools.allowedTools, { ...fencedCommandTool(), ...more } as ToolDefinition] } });
};
const line = (dir: string): ToolDefinition => (YAML.parse(listText(dir)) as ToolsConfig).tools.allowedTools.find(({ name }) => name === "bash")!;
/** What the signed line says about a command. The fence is judged elsewhere. */
const runs = (dir: string, command: string): boolean => {
  const { nativeSandbox: _fence, ...tool } = line(dir), said = validateToolRequest({ workspace: dir, tool, args: { command } });
  if (!said.ok) expect(said.reason).toMatch(/deny pattern|allowed commands/);
  return said.ok;
};

beforeEach(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "command-rules"); Object.assign(fence, { there: true, commands: [], end: {} }); });
afterEach(() => { vi.unstubAllEnvs(); removeFolders(); });

const TWENTY = ["git push", "git push --force", "npm publish", "docker system prune -a", "kubectl delete", "terraform apply", "rm -r", "chmod 777", "ssh", "scp", "git reset --hard",
  "npm run deploy:prod", "python3 -m http.server", "brew install", "launchctl load", "crontab -e", "git -C . push", "kill -9", "make install", "node ./scripts/release.mjs"];
test("commands become rules and come back as the same words", async () => {
  const dir = withCommands();
  for (const words of TWENTY.slice(0, 2)) await sign(dir, rule("never", words));
  expect((await view(dir)).commands!.rules!.never.map(({ words }) => words)).toEqual(["rm -rf", "sudo", "curl", "wget", ...TWENTY.slice(0, 2)]);
  const all = withCommands({ deny: { argvRegexDenylist: await Promise.all(TWENTY.map(async (words) => { const { proposedDenyPattern } = await import("../src/rules/ruleProposal.js"); return proposedDenyPattern(words)!; })) } });
  const { never, byHand } = (await view(all)).commands!.rules!;
  expect([never.map(({ words }) => words), byHand]).toEqual([TWENTY, []]);
}, 60_000);

test("never git push stops the usual ways to write it, and the refused step names the rule", async () => {
  const dir = withCommands(), signed = await sign(dir, rule("never", "git push"));
  expect([signed.words, signed.weaker]).toEqual([["Run a command: from now on it never runs git push."], []]);
  for (const command of ["git push", "git push origin main", "cd x && git push", "sudo git push", "/usr/bin/git push", "bash -c 'git push'", "git -C . push"]) expect(runs(dir, command), command).toBe(false);
  for (const command of ["git status", "git pull"]) expect(runs(dir, command), command).toBe(true);
  const call = await agentCall({ workspace: dir, tool: "bash", args: { command: "cd x && git push" }, voters: [OWNER_ONE, OWNER_TWO] });
  expect(fence.commands).toEqual([]);
  expect(stopped({ refused: { by: "rule" }, output: call.content })).toBe("A rule of this workspace does not allow it. Never: git push.");
}, 60_000);

test("only these commands: the first entry is stricter, and taking the last one away is not", async () => {
  const dir = withCommands();
  const first = await sign(dir, rule("starts", "npm test"));
  expect(first.weaker).toEqual([]);
  expect([runs(dir, "npm test -- one"), runs(dir, "git status")]).toEqual([true, false]);
  const call = await agentCall({ workspace: dir, tool: "bash", args: { command: "git status" }, voters: [OWNER_ONE, OWNER_TWO] });
  expect([fence.commands, stopped({ refused: { by: "rule" }, output: call.content })]).toEqual([[], "Only some commands may run in this folder, and this one is not on the list."]);
  const second = await sign(dir, rule("exact", "git status"));
  expect(second.weaker).toEqual(["Run a command: it may run exactly more: git status."]);
  expect([runs(dir, "git status"), runs(dir, "git status --short")]).toEqual([true, false]);
  expect((await sign(dir, rule("starts", "npm test", false))).weaker).toEqual([]);
  expect(runs(dir, "npm test")).toBe(false);
  expect((await sign(dir, rule("exact", "git status", false))).weaker).toEqual(["Run a command: every command may run again, except those under Never."]);
  expect([line(dir).allow, runs(dir, "npm test")]).toEqual([{ binariesAllowlist: [] }, true]);
}, 60_000);

test("a rule goes together with its examples, and what somebody wrote by hand stays", async () => {
  const hand = "^git\\s+(push|fetch)\\b", push = "^git\\s+push(\\s|$)";
  const dir = withCommands({ deny: { argvRegexDenylist: [hand, push] }, ruleExamples: [{ rule: push, match: ["git push"] }, { rule: hand, match: ["git fetch"] }] });
  const { never, byHand } = (await view(dir)).commands!.rules!;
  expect([never, byHand]).toEqual([[{ entry: push, words: "git push" }], [hand]]);
  const gone = await sign(dir, rule("never", push, false));
  expect([gone.words, gone.weaker]).toEqual([["Run a command: Never no longer holds for git push."], ["Run a command: no longer closed: git push."]]);
  expect(line(dir)).toMatchObject({ deny: { argvRegexDenylist: [hand] }, ruleExamples: [{ rule: hand }] });
  expect((await press(dir, rule("never", push, false))).code).toBe("NOTHING_TO_CHANGE");
}, 60_000);

test("AMC refuses what is not one plain command, and never repeats a key", async () => {
  const dir = withCommands(), before = everything(dir), key = `sk-ant-api03-${"a1B2".repeat(22)}`;
  const said = async (text: string) => refused(await press(dir, rule("never", text)));
  expect(await said("git push && ls")).toEqual([409, "NOT_POSSIBLE", "Write one command, without && or |."]);
  expect(await said("echo $HOME")).toEqual([409, "NOT_POSSIBLE", "Write the plain words of one command, without signs such as $ or >."]);
  expect(await said("git p\u00fcsh")).toEqual([409, "NOT_POSSIBLE", "Use plain letters without accents."]);
  expect(await said("  ")).toEqual([409, "NOT_POSSIBLE", "Write a command first, for example git push."]);
  expect(await said(`echo ${"a".repeat(260)}`)).toEqual([409, "NOT_POSSIBLE", "Shorten the command."]);
  const logged: string[] = [], write = vi.spyOn(process.stderr, "write").mockImplementation((text) => { logged.push(String(text)); return true; });
  const answer = await press(dir, rule("never", `login ${key}`));
  write.mockRestore();
  expect(refused(answer)).toEqual([409, "NOT_POSSIBLE", "This looks like a key or a password. AMC does not write it into a rule."]);
  expect(JSON.stringify(answer) + logged.join("")).not.toContain(key);
  expect(everything(dir)).toEqual(before);
  expect(refused(await press(folder(), rule("never", "git push")))).toEqual([409, "NOT_POSSIBLE", "Commands are off in this folder. Let agents run commands first."]);
}, 60_000);

test("the refused step shows no pattern that somebody wrote by hand", () => {
  expect(stopped({ output: "[amc] guard denied: argv blocked by deny pattern: git" })).toBe("");
  const step = (pattern: string) => stopped({ refused: { by: "rule" }, output: `[amc] guard denied: argv blocked by deny pattern: ${pattern}` });
  expect([step("^git\\s+(push|fetch)\\b"), step("^git\\s+push(\\s|$)")]).toEqual(["A rule of this workspace does not allow it.", "A rule of this workspace does not allow it. Never: git push."]);
});

test("a command in both lists does not run, and the page says so", async () => {
  const dir = withCommands();
  await sign(dir, rule("starts", "git push"));
  await sign(dir, rule("never", "git push"));
  expect([(await view(dir)).commands!.rules!.notes, runs(dir, "git push")]).toEqual([["A command that stands in both lists does not run. Never wins."], false]);
}, 60_000);

test("the signed list and the page show command names without their values", async () => {
  const dir = withCommands(), value = "eight123";
  vi.stubEnv("DATABASE_URL", value);
  const change = (on: boolean) => ({ limits: { name: "DATABASE_URL", on } });
  const preview = await press(dir, change(true));
  expect(preview.data?.weaker).toEqual([expect.stringContaining("DATABASE_URL may hold a key or a password")]);
  const signed = await sign(dir, change(true));
  expect(line(dir).nativeSandbox?.environmentNames).toEqual(["DATABASE_URL"]);
  const page = await view(dir);
  expect(page.limits?.names).toEqual([{ name: "DATABASE_URL", set: true }]);
  expect(JSON.stringify([preview, signed, page, listText(dir)])).not.toContain(value);
  const removed = await sign(dir, change(false));
  expect(removed.weaker).toEqual([]);
  expect(line(dir).nativeSandbox).not.toHaveProperty("environmentNames");
  expect((await view(dir)).limits?.names).toEqual([]);
});

test("the page refuses a value in place of a command name without repeating it", async () => {
  const dir = withCommands();
  const result = await press(dir, { limits: { name: "DATABASE_URL=eight123", on: true } });
  expect(result.error).toContain("Write the name alone");
  expect(JSON.stringify(result)).not.toContain("eight123");
  expect(line(dir).nativeSandbox).not.toHaveProperty("environmentNames");
});
