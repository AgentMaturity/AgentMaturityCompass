import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import * as history from "../src/auth/humanLog.js";
import { defaultActionPolicy, initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { showLines } from "../src/rules/rulesCli.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { trustWorkspace, workspaceTrustVerdict } from "../src/security/workspaceTrust.js";
import { changeSettings } from "../src/settings/settingsStore.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { starterToolsText, startingToolsConfig, withWorkingYes } from "../src/setup/startingRules.js";
import { surfaceCard } from "../src/surfaces/surfaceCards.js";
import { defaultToolsConfig, toolsConfigSchema } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { THIS_COMPUTER } from "../src/you/personalFile.js";
import { asTerminal, talk } from "./helpers/terminalChat.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

ownWorkspace();
asTerminal();
beforeEach(() => { vi.stubEnv("SCREEN_READER", "1"); trustWorkspace(at.project, "command"); });
const chat = (...lines: string[]) => talk(runNativeInteractiveSession, at, lines, { provider: "anthropic", model: "claude-opus-5", tools: undefined });
const enable = (): void => { writeRuntimeFirewallPolicy({ workspace: at.project, mode: "warn" }); };
const card = () => surfaceCard("enforce", { workspace: at.project, agentId: "default", sees: "all" });

test.each([false, true])("the opening, rules and Enforce agree with the earlier firewall set to %s", async firewall => {
  if (firewall) enable();
  const opening = await chat();
  expect(opening.problems).toEqual([]);
  expect(opening.said).toContain("rules of an earlier AMC");
  expect(opening.lines.find(line => line.includes("/rules update"))!.length).toBeLessThanOrEqual(80);
  expect(opening.said.match(/rules of an earlier AMC/g)).toHaveLength(1);
  expect(opening.said.match(/\/rules update/g)).toHaveLength(1);
  expect(opening.said).toContain(firewall ? "only in ./workspace/. AMC only tries out file changes." : "cannot use tools");
  expect(opening.said).not.toMatch(/does not work with your files|asks before changes or commands/);
  expect((await card()).steps[0]).toEqual({ label: "Review working rules", command: "rules update", page: "./agent-rules?agent=default" });
  const read = await chat("/rules");
  expect(read.said).toMatch(/\/rules update.*What an AI may do in this folder.*Read files/);
  expect(read.said.match(/\/rules update/g)).toHaveLength(2);
  changeSettings(THIS_COMPUTER, { "look.depth": "pro" }, { workspace: at.project });
  const pro = await chat("/rules update", "y");
  expect(pro.said).toMatch(/rules of an earlier AMC.*\/rules update.*AMC signed the working rules.*\/exit.*amc chat/);
  expect(pro.questions).toEqual([]);
  expect((await card()).steps[0]).toEqual({ label: "Change what it may do", page: "./ai-rules", command: "rules show" });
  expect(pro.said).toContain("amc trust workspace --status");
  expect(workspaceTrustVerdict(at.project)).toMatchObject({ state: "changed", changed: ["tools-policy"] });
  trustWorkspace(at.project, "command");
  const started = await chat();
  expect(started.problems).toEqual([]);
  expect(started.said).not.toContain("/rules update");
  expect((await chat("/rules update --back", "y")).said).toContain("AMC signed the earlier rules.");
  trustWorkspace(at.project, "command");
  const back = await chat();
  expect(back.said).toContain("only tries out file changes.");
  expect(back.said.includes("rules of an earlier AMC"), "AMC keeps the list of today beside the firewall that the switch made").toBe(firewall);
});

test("a folder for regulated work says what counts there, and nothing sends its owner to looser rules", async () => {
  mkdirSync(join(at.project, "amc-control-plans", "regulated-starter"), { recursive: true });
  expect((await chat("/rules")).said, "while no tool works").not.toMatch(/earlier AMC|rules update/);
  enable();
  const now = "The signed list limits what the AI can read. AMC only tries out file changes.";
  for (const list of [toolsConfigSchema.parse(YAML.parse(starterToolsText({}))), defaultToolsConfig()]) {
    initToolsConfig(at.project, list);
    trustWorkspace(at.project, "command");
    const seen = await chat("/rules", "/status");
    expect(seen.problems).toEqual([]);
    expect(seen.said).not.toMatch(/earlier AMC|rules update/);
    expect(seen.said).toContain("Your yes: The ");
    expect(seen.said.match(/only tries out file changes\./g), "at the start and in /status").toHaveLength(2);
    expect(seen.said.includes(now)).toBe(list.tools.allowedTools.some(tool => tool.name === "skill.load"));
    expect((await card()).steps[0]).toEqual({ label: "Change what it may do", page: "./ai-rules", command: "rules show" });
  }
  const alone = await talk(runNativeInteractiveSession, at, [], { provider: "anthropic", model: "claude-opus-5" });
  expect(alone.said, "a chat without the folder").not.toMatch(/signed list|file changes|hold secrets/);
});

test("where no tool works, the way to the working rules stands beside a list that an owner changed", async () => {
  const { tools } = defaultToolsConfig();
  initToolsConfig(at.project, { tools: { ...tools, allowedTools: tools.allowedTools.filter(tool => tool.name !== "git.push") } });
  trustWorkspace(at.project, "command");
  const seen = await chat("/rules", "/status");
  expect(seen.problems).toEqual([]);
  expect(seen.said).not.toContain("earlier AMC");
  expect(seen.said.match(/The AI cannot use tools here\. \/rules update shows what would change\./g), "at the start, in /rules and in /status").toHaveLength(3);
  expect(showLines(at.project)[0]).toBe("The AI cannot use tools here. amc rules update shows what would change.");
  expect((await chat("/rules update", "y")).said).toContain("AMC signed the working rules.");
  trustWorkspace(at.project, "command");
  expect((await chat("/rules")).said).not.toMatch(/cannot use tools|rules update/);
  expect(showLines(at.project)[0]).toBe("What an AI may do in this folder");
});

test("Enforce records the review as a rules command before asking the owner", async () => {
  const record = vi.spyOn(history, "appendHumanActionEventAsync");
  const closed = await chat("/enforce", "1", "n");
  expect(closed.said).toMatch(/Review working rules.*This happens when you sign.*Nothing changed/);
  expect(record.mock.calls.filter(([item]) => item.payload?.command === "rules").map(([item]) => item.payload?.phase)).toEqual(["started", "settled"]);
  record.mockRejectedValueOnce(new Error("Cannot save this command."));
  const stopped = await chat("/enforce", "1");
  expect(stopped.problems.join(" ")).toContain("Cannot save this command.");
  expect(stopped.said).not.toContain("This happens when you sign");
});

test("the opening distinguishes a list an owner wrote and names that remain open", async () => {
  enable();
  const { tools } = startingToolsConfig(), read = defaultToolsConfig().tools.allowedTools.find(tool => tool.name === "fs.read")!;
  initToolsConfig(at.project, { tools: { ...tools, allowedTools: [{ ...read, allow: { paths: ["./reports/**"] } }] } });
  trustWorkspace(at.project, "command");
  const first = await chat();
  expect(first.problems).toEqual([]);
  expect(first.said).not.toMatch(/earlier AMC|\/rules update/);
  expect(first.said).toContain("The signed list limits what the AI can read. It cannot save files here. Some files that usually hold secrets are open.");
  expect(first.said).not.toContain("./workspace/");
  initActionPolicy(at.project, withWorkingYes(defaultActionPolicy()));
  const now = await chat();
  expect(now.problems).toEqual([]);
  expect(now.said).not.toContain("/rules update");
  expect(now.said).toContain("Some files that usually hold secrets are open. On the page What an AI may do, under Secret files, choose Close them. amc up opens AMC.");
  initToolsConfig(at.project, startingToolsConfig());
  trustWorkspace(at.project, "command");
  const closed = await chat();
  expect(closed.problems).toEqual([]);
  expect(closed.said).not.toMatch(/usually hold secrets|\/rules update/);
});

test("the chat describes edits under a signed list that leaves out the write tool", async () => {
  enable();
  const { tools } = defaultToolsConfig();
  initToolsConfig(at.project, { tools: { ...tools, allowedTools: tools.allowedTools.filter(tool => tool.name !== "fs.write") } });
  trustWorkspace(at.project, "command");
  const status = await chat("/status");
  expect(status.problems).toEqual([]);
  expect(status.said).toMatch(/Your yes: .*\.\/workspace\/.*only tries out file changes.*Limits: .*commands/i);
  expect(status.said).not.toContain("cannot save files");
});
