import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { fence } from "./helpers/mockFence.js";
import { PASSWORD, everything, folder, listText, press, refused, removeFolders, sign, view } from "./helpers/aiRules.js";
import { loadVerifiedApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import * as policyFile from "../src/approvals/approvalPolicyEngine.js";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import * as managed from "../src/managed/managedFloor.js";
import { fencedCommandTool, startingToolsConfig } from "../src/setup/startingRules.js";
import type { ToolsConfig, ToolDefinition } from "../src/toolhub/toolsSchema.js";

const NEVER = ["(^|\\s)rm\\s+-rf(\\s|$)", "(^|\\s)sudo(\\s|$)", "(^|\\s)curl(\\s|$)", "(^|\\s)wget(\\s|$)"];
const bashOf = (dir: string): ToolDefinition | undefined => (YAML.parse(listText(dir)) as ToolsConfig).tools.allowedTools.find(({ name }) => name === "bash");
const ownYesFor = (dir: string) => loadVerifiedApprovalPolicy(dir).policy?.approvalPolicy.actionClasses.WRITE_HIGH?.ownYesFor;
const owner = (dir: string): string => initUsersConfig({ workspace: dir, username: "ana", password: PASSWORD }).owner.userId;
const second = (dir: string) => addUser({ workspace: dir, username: "ben", roles: ["OWNER"], password: "a long password for ben" });

beforeEach(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "commands-on"); Object.assign(fence, { there: true, commands: [], end: {} }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); removeFolders(); });

test("one step switches commands on inside the fence, and the own yes is enough when the owner ticks it", async () => {
  const dir = folder();
  owner(dir);
  const { rows, commands } = await view(dir);
  expect(rows.find(({ id }) => id === "commands")).toMatchObject({ on: false, action: { commands: true, label: "Let agents run commands" } });
  expect(commands).toMatchObject({ state: "off", refusal: null, ownYes: { on: false, refusal: null, ask: false } });
  expect(commands!.about.join(" ")).toMatch(/inside a fence.*\.env.*These never run: rm -rf, sudo, curl, wget\..*in a day\./s);

  const before = everything(dir), seen = await press(dir, { commands: true, ownYes: true });
  expect(everything(dir)).toEqual(before);
  expect(seen.data!.words.join(" ")).toBe("Switched on: Run a command. It runs inside the fence. Switched on: Run a command in the background, such as a server. It runs inside the fence. Your own yes is enough to run a command in a chat. A question waits 15 minutes.");
  expect(seen.data!.weaker).toEqual(["Agents may use one more tool: Run a command. Commands can change files in this folder.", "Agents may also run a command in the background, such as a server.", "One yes is enough for a command, and it may be yours. Until now two people had to say yes."]);
  // Each point needs its own tick, before anything is signed.
  expect((await press(dir, { commands: true, ownYes: true }, { approve: seen.data!.digest, confirmed: seen.data!.weaker.slice(0, 1) })).code).toBe("CONFIRM_WEAKER");
  expect(bashOf(dir)).toBeUndefined();

  await sign(dir, { commands: true, ownYes: true });
  expect(bashOf(dir)).toMatchObject({ actionClass: "WRITE_HIGH", nativeSandbox: { kind: "os-native", writableDirectories: ["."] }, deny: { argvRegexDenylist: NEVER } });
  expect(ownYesFor(dir)).toEqual(["bash"]);
  expect(loadVerifiedApprovalPolicy(dir).policy!.approvalPolicy.actionClasses.WRITE_HIGH).toMatchObject({ requiredApprovals: 2, requireDistinctUsers: true });
  const after = await view(dir);
  expect(after.rows.find(({ id }) => id === "commands")).toMatchObject({ on: true, sentence: "Yes, after a yes from one person." });
  expect(after.commands).toMatchObject({ state: "on", ownYes: { on: true, ask: false } });
  expect((await press(dir, { commands: true, ownYes: false })).code).toBe("NOTHING_TO_CHANGE");
}, 60_000);

test("without the tick, two people have to say yes", async () => {
  const dir = folder();
  owner(dir);
  const signed = await sign(dir, { commands: true, ownYes: false });
  expect(signed.words).toEqual([expect.stringMatching(/^Switched on: Run a command\. Yes, after a yes from two people\./),
    expect.stringMatching(/^Switched on: Run a command in the background, such as a server\. Yes, after a yes from two people\./)]);
  expect(ownYesFor(dir)).toBeUndefined();
}, 60_000);

test("AMC says why it does not switch them on, and writes nothing", async () => {
  const dir = folder();
  expect(refused(await press(dir, { commands: true, ownYes: true }))).toEqual([409, "NOT_POSSIBLE", "Make your account first. Then AMC knows whose yes it is."]);
  owner(dir);
  second(dir);
  await view(dir);
  const before = everything(dir), two = "Two people work here, so two have to say yes.";
  expect((await view(dir)).commands!.ownYes.refusal).toBe(two);
  expect(refused(await press(dir, { commands: true, ownYes: true }))).toEqual([409, "NOT_POSSIBLE", two]);
  fence.there = false;
  expect(refused(await press(dir, { commands: true, ownYes: false }))).toEqual([409, "NOT_POSSIBLE", expect.stringMatching(/^Commands need a fence here, and AMC found none\./)]);
  const { rows, tools } = await view(dir);
  expect(rows.find(({ id }) => id === "commands")).toMatchObject({ on: false, action: null, sentence: expect.stringContaining("AMC found none.") });
  expect(tools.find(({ name }) => name === "bash")).toMatchObject({ on: false, action: null });
  expect(JSON.stringify(await view(dir))).not.toMatch(/unconfined/i);
  fence.there = true;
  vi.spyOn(managed, "managedFloorDenial").mockReturnValue("closed" as never);
  expect(refused(await press(dir, { commands: true, ownYes: false }))).toEqual([409, "NOT_POSSIBLE", "Your organisation does not allow commands on this computer."]);
  vi.restoreAllMocks();
  expect(everything(dir)).toEqual(before);
}, 60_000);

test("when the second step stops, commands are on and two people are still asked", async () => {
  const dir = folder();
  owner(dir);
  const change = { commands: true, ownYes: true }, seen = (await press(dir, change)).data!;
  vi.spyOn(policyFile, "captureApprovalPolicyPublication").mockImplementation(() => { throw new Error("the disk is full"); });
  const stopped = await press(dir, change, { approve: seen.digest, confirmed: seen.weaker, password: PASSWORD });
  expect(refused(stopped)).toEqual([409, "CHANGE_STOPPED", expect.stringMatching(/^Commands are on now, but your own yes is not enough yet/)]);
  expect([bashOf(dir)?.name, ownYesFor(dir)]).toEqual(["bash", undefined]);
}, 60_000);

test("a list with commands that change nothing here gets the folder, and other limits stay", async () => {
  const { nativeSandbox: _fence, ...plain } = fencedCommandTool(), list = startingToolsConfig();
  const dir = folder({ tools: { ...list.tools, allowedTools: [...list.tools.allowedTools, { ...plain, deny: { argvRegexDenylist: ["(^|\\s)make(\\s|$)"] } }] } });
  owner(dir);
  expect((await view(dir)).rows.find(({ id }) => id === "commands")).toMatchObject({ on: true, action: { commands: true, label: "Let commands change files here" }, sentence: expect.stringMatching(/A command can change no file here\.$/) });
  const signed = await sign(dir, { commands: true, ownYes: false });
  expect(signed.weaker.length).toBeGreaterThan(0);
  expect(bashOf(dir)).toMatchObject({ nativeSandbox: { writableDirectories: ["."] }, deny: { argvRegexDenylist: ["(^|\\s)make(\\s|$)"] } });
}, 60_000);

test("commands that come back have their last limits, inside the fence and without the internet", async () => {
  const list = startingToolsConfig(), line = { ...fencedCommandTool(), deny: { argvRegexDenylist: ["(^|\\s)make(\\s|$)"] },
    nativeSandbox: { kind: "os-native", writableDirectories: ["."], readDeny: ["private"], egress: { allowHosts: ["registry.npmjs.org"] } } } as ToolDefinition;
  const dir = folder({ tools: { ...list.tools, allowedTools: [...list.tools.allowedTools, line] } });
  owner(dir);
  await sign(dir, { names: ["bash"], on: false });
  expect(bashOf(dir)).toBeUndefined();
  await sign(dir, { commands: true, ownYes: false });
  expect(bashOf(dir)).toMatchObject({ deny: { argvRegexDenylist: ["(^|\\s)make(\\s|$)"] }, nativeSandbox: { readDeny: ["private"] } });
  expect(bashOf(dir)!.nativeSandbox).not.toHaveProperty("egress");
}, 60_000);
