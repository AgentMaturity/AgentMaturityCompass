import { fence } from "./helpers/mockFence.js";
import { checkToolsetReadiness } from "../src/agent/toolsetReadiness.js";
import { rules as chatRules } from "../src/setup/chat-commands/rules.js";
import { status as chatStatus } from "../src/setup/chat-commands/status.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { shortStatus } from "../src/setup/starterStatus.js";
import type { ChatRoute } from "../src/setup/nativeChatRoute.js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { defaultActionPolicy, initActionPolicy, loadActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { handOver } from "../src/agent/handOver.js";
import { askUserTool, type AskUserAnswerer } from "../src/tools/builtin/askUserTool.js";
import { createNativeInteractiveAskUser } from "../src/setup/nativeInteractiveAskUser.js";
import * as plans from "../src/catalog/compiler/activate.js";
import { rulesNow } from "../src/rules/commandsOn.js";
import { ownYesRefusal, ownYesReturns } from "../src/rules/ownYes.js";
import { ownYesWay, signNeed } from "../src/rules/alwaysHere.js";
import { NativeTaskDescriptors } from "../src/studio/nativeTaskDescriptors.js";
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
  if (kind === "two people") { owner(workspace); second(workspace); }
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
      expect(result.output).toContain("Two people work here, so two have to say yes.");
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

test.each(["new", "owner", "two", "reader", "organisation", "plan", "no fence", "unverified"] as const)(
  "the terminal checks whose yes can count for commands (%s)", kind => {
    const dir = folder();
    if (kind !== "new") owner(dir);
    if (kind === "two") second(dir);
    const here = rulesNow(dir);
    const rules = kind === "reader" ? { ...here, people: [{ userId: "ana", username: "ana", roles: ["VIEWER" as const] }] }
      : kind === "unverified" ? { ...here, approvals: null }
      : kind === "organisation" ? { ...here, organisation: { state: "active", policy: { floor: { approvalQuorum: { minApprovals: { WRITE_HIGH: 2 } } } } } as unknown as typeof here.organisation }
      : here;
    if (kind === "plan") vi.spyOn(plans, "loadActiveCompiledPolicy").mockReturnValue({
      runtimePolicy: { approvals: { WRITE_HIGH: { requiredApprovals: 2 } } }
    } as ReturnType<typeof plans.loadActiveCompiledPolicy>);
    const reason = ownYesRefusal(rules, "commands", kind !== "no fence", true);
    const reasons = { new: null, owner: null, two: "Two people work here", reader: "Only an owner", organisation: "Your organisation asks two",
      plan: "A signed plan asks two", "no fence": "Commands need a fence", unverified: "could not check the rules" };
    if (reasons[kind] === null) expect(reason).toBeNull();
    else expect(reason).toContain(reasons[kind]);
  });

test.each([true, false])("one terminal answer covers the tools and approval rules (yes %s)", async yes => {
  const dir = folder(), confirm = vi.fn(async () => yes), before = everything(dir);
  vi.spyOn(rulesCli, "personRefusal").mockReturnValue(null);
  expect(await signNeed(dir, {}, vi.fn(), confirm)).toBe(yes);
  expect(confirm).toHaveBeenCalledExactlyOnceWith("Sign this for this folder?");
  if (!yes) expect(everything(dir)).toEqual(before);
  else {
    expect((await view(dir)).commands).toMatchObject({ state: "on", ownYes: { on: true } });
    expect(ownYesFor(dir)).toEqual(["bash"]);
  }
});

test("the terminal keeps a signed yes when web tools return", async () => {
  const dir = folder();
  vi.spyOn(rulesCli, "personRefusal").mockReturnValue(null);
  expect(await signNeed(dir, { page: "https://example.org" }, vi.fn(), async () => true)).toBe(true);
  const rules = rulesNow(dir), after = rules.tools!;
  const before = { tools: { ...after.tools, allowedTools: after.tools.allowedTools.filter(tool => !["web_fetch", "web_search"].includes(tool.name)) } };
  expect(ownYesReturns(rules, before, after)).toEqual({ ends: [], stays: ["web"] });
});

test.each(["owner", "signed", "two", "nobody", "other tool", "no fence", "unverified"])(
  "the terminal suggests a personal approval only to a sole owner who can enable it (%s)", async kind => {
    const tools = startingToolsConfig().tools;
    const dir = folder({ tools: { ...tools, allowedTools: [...tools.allowedTools, fencedCommandTool()] } });
    vi.spyOn(rulesCli, "personRefusal").mockReturnValue(null);
    if (kind !== "nobody") owner(dir);
    if (kind === "signed") await sign(dir, { ownYes: "on" });
    if (kind === "two") second(dir);
    if (kind === "no fence") fence.there = false;
    if (kind === "unverified") vi.spyOn(policyFile, "loadVerifiedApprovalPolicy").mockImplementation(() => { throw new Error("unreadable"); });
    const suggestion = ownYesWay(dir, kind === "other tool" ? "fs.read" : "bash");
    if (kind === "owner") expect(suggestion).toContain("Make my own yes enough");
    else expect(suggestion).toBeNull();
  });

test.each([[1, "1 open chat began under the old rules. If it"], [2, "2 open chats began under the old rules. If one"],
  [null, "Open chats may stop here, because the list of tools changes. If one"]] as const)(
  "the rule preview explains how to continue affected chats (count %s)", async (count, lead) => {
    const dir = folder(), list = vi.spyOn(NativeTaskDescriptors.prototype, "list");
    if (count === null) list.mockImplementation(() => { throw new Error("unreadable"); });
    else list.mockReturnValue(Array.from({ length: count }, () => ({ tools: "workspace", toolsDigest: rulesNow(dir).toolsDigest })) as ReturnType<NativeTaskDescriptors["list"]>);
    const result = await press(dir, { commands: true, ownYes: false });
    expect(result.data?.also).toContain(lead + " does not go on by itself, open it and press “Go on under the new rules”. When AMC cannot copy a chat, you can still read it.");
  });

async function inChat(workspace: string, command: typeof chatRules, switches: string[] = []): Promise<string> {
  const lines: string[] = [], say = (line: string): void => { lines.push(line); };
  const route = { provider: "stub", model: "fixture", tools: "workspace", approvalMode: "default", guide: { agentId: "default" }, options: { workspace }, maxSteps: "2", maxTokens: "256" } as ChatRoute;
  const status = () => shortStatus({ facts: { workspace, route, typedTools: "workspace", preset: null, delegate: false, unconfined: false,
    extensions: [], checks: [], plan: null, sessionId: "chat", forkFrom: null, folderCopy: undefined }, toolset: checkToolsetReadiness(workspace),
    summary: { sessionId: "chat", driverStatus: "idle", assistantText: ["Done"], endings: [{ reason: "complete" }] },
    context: { promptTokens: 125, windowTokens: null }, commands: { resume: "amc chat --continue", check: "amc session check" } });
  await command.run("", { workspace, switches: () => switches, log: say, say, own: { status } } as unknown as ChatCommandView);
  return lines.join("\n");
}

test.each(["off", "on", "list"])("status and rules agree when the command setting is %s", async mode => {
  const list = startingToolsConfig(), command = fencedCommandTool();
  const dir = mode === "off" ? folder() : folder({ tools: { ...list.tools, allowedTools: [...list.tools.allowedTools,
    mode === "on" ? command : { ...command, allow: { ...command.allow, commands: ["git status"] } }] } });
  const status = await inChat(dir, chatStatus), rules = await inChat(dir, chatRules);
  expect(status).toContain("ai.memory-size");
  expect(status).toContain(mode === "off" ? "Commands are off in this folder." : "Commands run inside a fence of your computer.");
  expect(rules).toMatch(mode === "off" ? /Run commands +No. Commands are off in this folder/ : /Run commands +Yes/);
  expect(rules.includes("Only what begins with this may run: git status")).toBe(mode === "list");
});

test.each(["allowed", "off", "this chat"])("rules explain helper access when the choice is %s", async mode => {
  const list = startingToolsConfig(), dir = mode === "off" ? folder({ tools: { ...list.tools,
    allowedTools: list.tools.allowedTools.filter(tool => tool.name !== "delegate") } }) : folder();
  const rules = await inChat(dir, chatRules, [mode === "allowed" ? "--delegate" : "--no-delegate"]);
  expect(rules).toMatch(mode === "allowed" ? /Ask helpers +Yes/ : mode === "off" ? /Ask helpers +No. An AI does its work alone here./
    : /Ask helpers +No. This chat began without helpers. Only \/goal uses them here./);
  expect(rules.includes("amc chat --set chat.helpers=on")).toBe(mode === "this chat");
});

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { staysOffHere } from "../src/rules/alwaysHere.js";

test.each(["regulated", "two owners"])("the terminal names the page for a folder beside the project with %s", async kind => {
  const dir = folder(), path = folder();
  vi.spyOn(rulesCli, "personRefusal").mockReturnValue(null);
  if (kind === "two owners") { owner(dir); second(dir); }
  else mkdirSync(join(dir, "amc-control-plans", "regulated-starter"), { recursive: true });
  const before = everything(dir);
  expect(await staysOffHere(dir, { folder: { path, agent: "default" } })).toContain("What an AI may do");
  expect(everything(dir)).toEqual(before);
});

test("the owner signs commands and looking around in one request", async () => {
  const dir = folder();
  owner(dir);
  policyFile.initApprovalPolicy(dir, policyFile.defaultApprovalPolicy());
  await sign(dir, { commands: true, ownYes: true, looking: true });
  expect((await view(dir)).commands).toMatchObject({ state: "on", ownYes: { on: true } });
  expect(listText(dir)).toMatch(/looking: true/);
  const { otherRows } = await import("../src/approvals/standing/list.js");
  expect(otherRows(dir, { userId: null, owner: true, authSource: "LOCAL_USER" })).toContainEqual({
    id: null, covers: "rule", until: null,
    words: "Runs without a question in every chat here, because a signed rule says so: commands that only look. An owner takes one out under What an AI may do."
  });
});

test("one signature covers looking around and the owner's yes", async () => {
  const dir = folder();
  owner(dir);
  policyFile.initApprovalPolicy(dir);
  expect((await view(dir)).commands?.oneYes).toBe(false);
  const without = await press(dir, { commands: true, ownYes: false, looking: true });
  expect(without.error).toContain("Two people have to say yes");
  expect(bashOf(dir)).toBeUndefined();
  const paper = await sign(dir, { commands: true, ownYes: true, looking: true });
  expect(paper.weaker.join(" ")).toContain("Commands that only look run without asking you");
  expect(paper.weaker.join(" ")).toContain("One yes is enough for a command");
  expect(bashOf(dir)?.questions).toEqual({ looking: true });
  expect(ownYesFor(dir)).toEqual(["bash"]);
});

test.each(["regulated", "named", "unverified"] as const)("the terminal leaves commands, sites and goals to the owner under %s rules", async mode => {
  const dir = folder();
  vi.spyOn(rulesCli, "personRefusal").mockReturnValue(null);
  if (mode === "regulated") {
    const { applyStarterProfile } = await import("../src/setup/starterProfiles.js");
    applyStarterProfile(dir, "regulated", { username: "ana", password: PASSWORD });
  } else if (mode === "named") {
    vi.spyOn(plans, "loadActiveCompiledPolicy").mockReturnValue({
      runtimePolicy: { approvals: {}, toolPipeline: { guards: [{ id: "identity-binding", params: { requirePrincipal: true } }] } }
    } as unknown as ReturnType<typeof plans.loadActiveCompiledPolicy>);
  } else vi.spyOn(plans, "loadActiveCompiledPolicy").mockImplementation(() => { throw new Error("cannot verify plan"); });
  const confirm = vi.fn(async () => true), before = listText(dir);
  for (const need of [{}, { page: "https://example.org" }, { goal: { check: "sh check.sh" } }]) {
    await expect(signNeed(dir, need, vi.fn(), confirm)).rejects.toThrow(/rules of this folder less strict|could not check the signed plan|signed plan asks two/);
  }
  expect(confirm).not.toHaveBeenCalled();
  expect(listText(dir)).toBe(before);
});

test.each([["y", true], ["l", "looking"], ["", false], ["x", false]] as const)(
  "the first command opens only what the person signs with %j", async (key, expected) => {
    const dir = folder(), before = everything(dir);
    vi.spyOn(rulesCli, "personRefusal").mockReturnValue(null);
    const choose = vi.fn(async () => key), confirm = vi.fn(async () => false), say = vi.fn();
    expect(await signNeed(dir, {}, say, confirm, choose)).toBe(expected);
    expect(choose).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("l lets the AI look around too"));
    expect(say).toHaveBeenCalledWith(expect.stringContaining("Commands that only look run without asking you"));
    expect(confirm).not.toHaveBeenCalled();
    if (!expected) expect(everything(dir)).toEqual(before);
    else {
      expect((await view(dir)).commands?.state).toBe("on");
      expect(bashOf(dir)?.questions?.looking === true).toBe(key === "l");
    }
  });

test.each(["page", "folder", "goal"])("the paper for a %s has just the one offer", async kind => {
  const dir = folder(), before = everything(dir);
  vi.spyOn(rulesCli, "personRefusal").mockReturnValue(null);
  const choose = vi.fn(async () => "l"), confirm = vi.fn(async () => false);
  const need = kind === "folder" ? { folder: { path: folder(), agent: "default" } }
    : kind === "goal" ? { goal: { check: "sh check.sh" } } : { page: "https://example.org" };
  expect(await signNeed(dir, need, vi.fn(), confirm, choose)).toBe(false);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(choose).not.toHaveBeenCalled();
  expect(everything(dir)).toEqual(before);
});

test.each(["two owners", "organisation", "regulated"])("the terminal follows the folder rules before offering to look around (%s)", async kind => {
  const dir = folder();
  vi.spyOn(rulesCli, "personRefusal").mockReturnValue(null);
  if (kind === "two owners") { owner(dir); second(dir); }
  if (kind === "organisation") vi.spyOn(managed, "managedFloorDenial").mockReturnValue("closed");
  if (kind === "regulated") mkdirSync(join(dir, "amc-control-plans", "regulated-starter"), { recursive: true });
  const choose = vi.fn(async () => "l"), before = everything(dir);
  await expect(signNeed(dir, {}, vi.fn(), async () => true, choose)).rejects.toThrow(/Two people|organisation|rules of this folder less strict/);
  expect(choose).not.toHaveBeenCalled();
  expect(everything(dir)).toEqual(before);
});

test("a rule requiring a person for every command leaves the regular signature available", async () => {
  const dir = folder(), choose = vi.fn(async () => "l"), confirm = vi.fn(async () => true);
  vi.spyOn(rulesCli, "personRefusal").mockReturnValue(null);
  vi.spyOn(managed, "managedApprovalRequirement").mockReturnValue("the organisation requires a person");
  expect(await signNeed(dir, {}, vi.fn(), confirm, choose)).toBe(true);
  expect(confirm).toHaveBeenCalledExactlyOnceWith("Sign this for this folder?");
  expect(choose).not.toHaveBeenCalled();
  expect(bashOf(dir)?.nativeSandbox?.kind).toBe("os-native");
  expect(bashOf(dir)?.questions?.looking).toBeUndefined();
});
