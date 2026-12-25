import { fence } from "./helpers/mockFence.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { defaultActionPolicy, initActionPolicy, loadActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { handOver } from "../src/agent/handOver.js";
import { askUserTool, type AskUserAnswerer } from "../src/tools/builtin/askUserTool.js";
import { createNativeInteractiveAskUser } from "../src/setup/nativeInteractiveAskUser.js";
import * as rulesCli from "../src/rules/rulesCli.js";
import * as listChanges from "../src/rules/listChange.js";
import * as egress from "../src/residency/checkEgress.js";
import YAML from "yaml";
import { PASSWORD, everything, folder, listText, press, refused, removeFolders, sign, view } from "./helpers/aiRules.js";
import { loadVerifiedApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import * as policyFile from "../src/approvals/approvalPolicyEngine.js";
import { addUser, initUsersConfig } from "../src/auth/authApi.js";
import * as managed from "../src/managed/managedFloor.js";
import { fencedCommandTool, startingToolsConfig, withWorkingYes } from "../src/setup/startingRules.js";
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
  await view(dir); // sign in before comparing the files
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

const pages = "example.org";
const paper = { pages, ownYesWeb: true };

test.each(Array.from({ length: 8 }, (_, mask) => ({ addSite: !!(mask & 1), allowNetwork: !!(mask & 2), ownYesWeb: !!(mask & 4) })))(
  "the page signs just the selected changes %j", async ({ addSite, allowNetwork, ownYesWeb }) => {
    const dir = folder();
    owner(dir);
    if (!addSite) await sign(dir, { site: { name: pages, on: true, for: "pages" } });
    if (!allowNetwork) initActionPolicy(dir, withWorkingYes(defaultActionPolicy(), ["NETWORK_EXTERNAL"]));
    const change = { pages, ownYesWeb };
    if (!addSite && !allowNetwork && !ownYesWeb) {
      expect((await press(dir, change)).code).toBe("NOTHING_TO_CHANGE");
      return;
    }
    const signed = await sign(dir, change);
    expect(Boolean(signed.password)).toBe(ownYesWeb);
    expect(signed.weaker.some(point => point.includes("reaching the network counts for real"))).toBe(allowNetwork);
    expect((await view(dir)).sites).toMatchObject({ pages: expect.arrayContaining([pages]), ownYes: { on: ownYesWeb } });
    expect(loadActionPolicy(dir).actions.find(rule => rule.actionClass === "NETWORK_EXTERNAL")).toMatchObject({ allowExecute: true, executeOnApproval: true });
  }, 60_000);

test.each(["stale list", "wrong password", "missing confirmation"])("no site opens with %s", async reason => {
  const dir = folder();
  owner(dir);
  const seen = (await press(dir, paper)).data!;
  if (reason === "stale list") await sign(dir, { names: ["grep"], on: false });
  const before = listText(dir);
  const response = await press(dir, paper, { approve: seen.digest, password: reason === "wrong password" ? "not the password" : PASSWORD,
    confirmed: reason === "missing confirmation" ? seen.weaker.slice(1) : seen.weaker });
  expect(response.code).toBe(reason === "stale list" ? "RULES_CHANGED" : reason === "wrong password" ? "PASSWORD_WRONG" : "CONFIRM_WEAKER");
  expect(listText(dir)).toBe(before);
  expect((await view(dir)).sites?.ownYes.on).toBe(false);
}, 60_000);

test("when signing stops after adding the site the other approvals still count", async () => {
  const dir = folder();
  owner(dir);
  const seen = (await press(dir, paper)).data!;
  vi.spyOn(policyFile, "captureApprovalPolicyPublication").mockImplementation(() => { throw new Error("write stopped"); });
  const response = await press(dir, paper, { approve: seen.digest, confirmed: seen.weaker, password: PASSWORD });
  expect(response.code).toBe("CHANGE_STOPPED");
  expect((await view(dir)).sites).toMatchObject({ pages: expect.arrayContaining([pages]), ownYes: { on: false } });
}, 60_000);

const execution = (workspace: string, args: Record<string, unknown>) => ({
  token: "t", callId: "c", rootCallId: "c", name: "ask_user", agentId: "default", workspace,
  actionClass: "READ_ONLY" as const, requestedMode: "EXECUTE" as const, effectiveMode: "EXECUTE" as const, arguments: args, parentToken: null
});
async function onPage(dir: string, args: Record<string, unknown>, web = true) {
  const record = vi.fn();
  const result = await handOver(["command", "page"], web).tool(record).body(execution(dir, args));
  return { result, record };
}

test.each([{ question: "Which file?" }, { command: "make check" }, { page: "https://example.org/start" }])("the page records the exact question %j", async args => {
  const { record, result } = await onPage(folder(), args);
  expect(result.ok).toBe(true);
  const row = record.mock.calls[0]![0];
  expect(JSON.parse(row.payload).questions).toMatchObject([args]);
  expect(row.meta.need).toBe(args.command ? "command" : args.page ? "page" : undefined);
});

test.each(["organisation", "plan", "fence"])("the page leaves commands closed under the %s restriction", async kind => {
  const dir = folder();
  if (kind === "organisation") vi.spyOn(managed, "managedFloorDenial").mockReturnValue("closed" as never);
  if (kind === "plan") vi.spyOn(listChanges, "planFixesList").mockReturnValue(true);
  if (kind === "fence") fence.there = false;
  const { result, record } = await onPage(dir, { command: "make check" });
  expect(result.ok).toBe(false);
  expect(result.output).toContain(kind === "organisation" ? "organisation" : kind === "plan" ? "signed plan" : "fence");
  expect(record).not.toHaveBeenCalled();
});

test.each([
  ["http://example.org/", "only the name"], ["https://me:pw@example.org/", "password"], ["https://example.org:8443/", "only the name"],
  ["https://example.org/open", "open already"], ["https://example.org/closed", "where data may go"], ["https://example.org/narrow", "began without web pages"]
])("the AI gets the reason before anyone is asked about %s", async (page, reason) => {
  const dir = folder();
  if (page.endsWith("open") || page.endsWith("narrow")) await sign(dir, { site: { name: pages, for: "pages", on: true } });
  if (page.endsWith("closed")) vi.spyOn(egress, "networkToolRefused").mockReturnValue(true);
  const { result, record } = await onPage(dir, { page }, !page.endsWith("narrow"));
  expect(result).toMatchObject({ ok: false, output: expect.stringContaining(reason) });
  expect(record).not.toHaveBeenCalled();
});

test.each(["two people", "command", "page", "question"])("the terminal answers ask_user under the rule for %s", async kind => {
  const workspace = folder(), prompts: string[] = [], lines: string[] = [], opened = vi.fn();
  vi.spyOn(rulesCli, "personRefusal").mockReturnValue(null);
  if (kind === "command" || kind === "page") {
    const { approvalPolicy } = policyFile.defaultApprovalPolicy(), classes = approvalPolicy.actionClasses;
    const key = kind === "command" ? "WRITE_HIGH" : "NETWORK_EXTERNAL";
    policyFile.initApprovalPolicy(workspace, { approvalPolicy: { ...approvalPolicy, actionClasses: { ...classes,
      [key]: { ...classes[key], requiredApprovals: 1, requireDistinctUsers: false } } } });
  }
  const child = Object.assign(new EventEmitter(), { connected: true, send: vi.fn() }) as unknown as ChildProcess;
  const bridge = createNativeInteractiveAskUser({ child, workspace, opened, question: async prompt => {
    prompts.push(prompt);
    return kind === "question" ? "notes" : prompts.length === 1 ? "f" : "yes";
  }, log: line => lines.push(line), error: line => lines.push(line) });
  const answerer: AskUserAnswerer = q => new Promise(resolve => {
    child.send = message => { resolve((message as { answer: never }).answer); return true; };
    child.emit("message", { type: "amc/native-ask-user", v: 1, sessionId: q.sessionId, questionId: q.questionId });
  });
  try {
    const args = kind === "page" ? { page: "https://example.org/start" } : kind === "question" ? { question: "Which file?" } : { command: "make check" };
    const result = await askUserTool({ sessionId: "ask", record: () => undefined, needs: ["command", "page"], answerer }).body(execution(workspace, args));
    if (kind === "two people") {
      expect(prompts).toEqual([]);
      expect(result.output).toContain("Two people have to say yes");
      expect(bashOf(workspace)).toBeUndefined();
    } else if (kind === "question") expect(result.output).toContain("notes");
    else {
      expect(prompts).toEqual([expect.stringMatching(/^f /), expect.stringContaining("Sign this")]);
      expect(opened, lines.join(" ")).toHaveBeenCalledOnce();
      if (kind === "page") expect((await view(workspace)).sites?.pages).toContain(pages);
      else expect(bashOf(workspace)).toBeDefined();
    }
  } finally { bridge.close(); }
}, 60_000);

test.each([false, true])("the terminal offers to add a site only when the chat has the folder web tool (included %s)", async included => {
  const workspace = folder(), askUser = vi.fn(async () => null);
  await sign(workspace, { site: { name: pages, for: "pages", on: true } });
  const { agentToolset } = await import("../src/agent/agentToolset.js");
  const { loadVerifiedToolsConfigSnapshot } = await import("../src/toolhub/toolhubValidators.js");
  const { SessionService } = await import("../src/session/sessionService.js");
  const recorder = new SessionService(workspace);
  recorder.open({ sessionId: "narrow", agentId: "default", harnessVersion: "fixture", policyDigest: "test", compositionDigest: "test" });
  recorder.startTurn({ trigger: "user" });
  recorder.startStep();
  const tools = agentToolset({ workspace, recorder, agentId: "default", sessionId: "narrow", toolNames: included ? ["ask_user", "web_fetch"] : ["ask_user"], askUser,
    expectedToolsDigest: loadVerifiedToolsConfigSnapshot(workspace).digestSha256! });
  try {
    const result = await tools.seam.execute({ callId: "page", toolName: "ask_user", sessionId: "narrow", turn: 1, step: 1, parentToken: null,
      rawArguments: JSON.stringify({ page: "https://another.example.org/start" }), dispatch: "native", signal: new AbortController().signal });
    if (included) expect(askUser).toHaveBeenCalledOnce();
    else {
      expect(result.content).toContain("This chat began without web pages.");
      expect(askUser).not.toHaveBeenCalled();
    }
  } finally { tools.close(); recorder.disposeWithoutClosing(); }
});
