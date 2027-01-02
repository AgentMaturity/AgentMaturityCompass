/** Helpers of a chat with a folder: which chats may have them, what the AI then sees, and what a helper can do. */
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { agentToolset } from "../src/agent/agentToolset.js";
import { NATIVE_DELEGATION_CAPABILITIES } from "../src/agent/nativeToolCapabilities.js";
import * as native from "../src/acp/acpNativeSession.js";
import { startAcpStdio } from "../src/acp/acpStdioMain.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { chatChoices } from "../src/settings/chatSettings.js";
import { settingsFrom } from "../src/settings/settingsStore.js";
import { sha256Hex } from "../src/utils/hash.js";
import { providerToolWireName } from "../src/llm/request/providerToolNames.js";
import { activateKillSwitch } from "../src/runtime/killSwitch.js";
import { readApprovalAnswerMeta, readApprovalRequestMeta } from "../src/session/approvalEventMeta.js";
import { helpersOfProgram, helpersRefusal } from "../src/studio/helpersOfChat.js";
import { nativeTaskId, NativeTaskDescriptors } from "../src/studio/nativeTaskDescriptors.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { initToolsConfig, loadVerifiedToolsConfigSnapshot } from "../src/toolhub/toolhubValidators.js";
import { textStep, toolStep, toolStepMulti } from "./helpers/agentLoopHarness.js";
import { ALL, ask, chat, cleanUp, folder, helpers, rows } from "./helpers/chatWithHelpers.js";

afterEach(cleanUp);

describe("what the AI of a chat sees", () => {
  test("no helpers when nobody switched them on, although the signed list has them", async () => {
    const { session, sent } = await chat(folder(), [[textStep("done")]]);
    await session.prompt("Hello"); await session.close();
    expect([...sent[0]!.tools].sort().join()).not.toMatch(/delegate|workflow/);
  });

  test("the switch adds that one tool beside the fixed list of the chat", async () => {
    const { session, sent } = await chat(folder(), [[textStep("done")]], { helpers: helpers() });
    await session.prompt("Hello"); await session.close();
    const names = sent[0]!.tools.join();
    expect(names).toMatch(/delegate/);
    expect(names).not.toMatch(/workflow|delegate_continue/);
  });

  test("a tool counts beside the list only when its owner also mounted it", () => {
    const workspace = folder(), expectedToolsDigest = loadVerifiedToolsConfigSnapshot(workspace).digestSha256!;
    const names = (more: Partial<Parameters<typeof agentToolset>[0]>) =>
      agentToolset({ workspace, agentId: "default", sessionId: "a-session", toolNames: ["fs.read"], expectedToolsDigest, ...more }).registry.catalog("default").map(tool => tool.name);
    expect(names({})).toEqual(["fs.read"]);
    expect(names({ chosenBesideList: ["fs.write", "delegate"] })).toEqual(["fs.read"]);
    expect(names({ chosenBesideList: ["grep"], additionalCapabilities: NATIVE_DELEGATION_CAPABILITIES.slice(0, 1) })).toEqual(["fs.read"]);
  });
});

describe("a helper", () => {
  test("reads a file with the chat's words, sees no tool that writes, and its answer comes back as a step", async () => {
    const workspace = folder(), { session, sent } = await chat(workspace, [
      [toolStepMulti([ask("Read in.txt and say what it holds.")]), textStep("It holds words.")],
      [toolStep("r", "fs.read", '{"path":"in.txt"}'), textStep("The file holds the words of the file.")]
    ], { helpers: helpers() });
    await session.prompt("Look into in.txt with a helper."); await session.close();
    const helper = sent.filter(({ who }) => who === 1);
    expect(helper).toHaveLength(2);
    expect(helper[0]!.tools.map(name => name.replace("_", ".")).sort()).toEqual(["fs.read", "glob", "grep", "ls"]);
    expect(helper[0]!.body).toContain("Words of the persona.");
    expect(helper[1]!.body).toContain("the words of the file");
    expect(sent.filter(({ who }) => who === 0)[1]!.body).toContain("The file holds the words of the file.");
    // The helper has a record of its own, with everything that it read.
    const own = new Set(rows(workspace).filter(row => row.event_type === "tool/result" || row.event_type === "request/header").map(row => row.session_id));
    expect(own.size).toBe(2);
    // It works under the control of its chat, for example the one that ends an endless loop. A helper without that leaves this note.
    expect(rows(workspace, "the-chat").filter(row => row.meta_json.includes("delegation/hook-control"))).toEqual([]);
  });

  test.each(["provider", "refuse"])("has no tool that its chat lacks with %s checks", async mode => {
    const workspace = folder();
    const { session, sent } = await chat(workspace, [
      [toolStepMulti([ask("Search.")]), textStep("ok")], [toolStep("g", "grep", '{"pattern":"words"}'), textStep("no luck")]
    ], { helpers: helpers(), toolNames: ["fs.read"], ...(mode === "provider" ? { providerNames: true as const } : { approvalMode: "refuse" as const }) });
    await session.prompt("Go"); await session.close();
    const helper = sent.filter(({ who }) => who === 1);
    expect(helper[0]!.tools).toEqual([mode === "provider" ? providerToolWireName("fs.read") : "fs.read"]);
    expect(helper[1]!.body).not.toContain("the words of the file");
    const approvals = rows(workspace).filter(row => row.event_type.startsWith("approval/"));
    if (mode === "provider") {
      expect(helper[1]!.body).toContain("is not available in this session");
      expect(approvals).toEqual([]);
    } else {
      expect(helper[1]!.body).toContain("Nobody is here to say yes, so AMC did not do this step.");
      expect(approvals.map(row => row.event_type)).toEqual(["approval/request", "approval/answer"]);
      const request = readApprovalRequestMeta(approvals[0]!.meta_json);
      expect(request).toMatchObject({ toolName: "grep" });
      expect(readApprovalAnswerMeta(approvals[1]!.meta_json)).toMatchObject({
        approvalId: request!.approvalId, answer: "unavailable", approvalRequestId: null
      });
    }
  });

  test("works beside another one, and the one that is too many hears the limit", async () => {
    let arrived = 0, open!: () => void;
    const both = new Promise<void>(done => { open = done; });
    const { session, sent } = await chat(folder(), [
      [toolStepMulti([ask("One.", "one"), ask("Two.", "two"), ask("Three.", "three")]), textStep("ok")], [textStep("found it")]
    ], { helpers: helpers({ atOnce: 2 }), wait: async () => { if (++arrived === 2) open(); await both; } });
    await session.prompt("Go"); await session.close();
    expect(arrived).toBe(2);
    expect(sent.filter(({ who }) => who === 0)[1]!.body).toContain("maxActiveChildren=2");
  });

  test("ends when a person stops the chat", async () => {
    const workspace = folder();
    let started!: () => void;
    const begun = new Promise<void>(done => { started = done; });
    const { session } = await chat(workspace, [[toolStepMulti([ask("Take long.")]), textStep("unreachable")], [textStep("unreachable")]],
      { helpers: helpers(), wait: async () => { started(); await new Promise(done => { setTimeout(done, 200); }); } });
    const answer = session.prompt("Go");
    await begun; session.cancel({ kind: "user" }, "a-person"); await answer; await session.close();
    const ends = rows(workspace).filter(row => row.event_type === "turn/end" && row.session_id !== "the-chat").map(row => (JSON.parse(row.meta_json) as { reason: string }).reason);
    expect(ends).toEqual(["cancelled"]);
  });

  test("ends when somebody stops every agent", async () => {
    const workspace = folder();
    let stopped: Promise<unknown> | undefined;
    const { session, sent } = await chat(workspace, [[toolStepMulti([ask("Read.")]), textStep("ok")], [toolStep("r", "fs.read", '{"path":"in.txt"}'), textStep("I read it.")]],
      { helpers: helpers(), wait: async () => { await (stopped ??= activateKillSwitch({ workspace, issuedBy: "owner", scope: { kind: "workspace", id: "*" }, mode: "stop_all", reason: "a test", incidentId: null })); } });
    await session.prompt("Go").catch(() => undefined); await session.close();
    expect(stopped).toBeDefined();
    expect(sent.map(({ body }) => body).join()).not.toContain("the words of the file");
  });

  test("does not start when the rules of the workspace changed under the open chat", async () => {
    const { session, sent } = await chat(folder(), [[toolStepMulti([ask("Read.")]), textStep("ok")]], { helpers: helpers({ refusal: () => "This workspace controls the version of its agents. Helpers cannot work here yet." }) });
    await session.prompt("Go"); await session.close();
    expect(sent.every(({ who }) => who === 0)).toBe(true);
  });
});

describe("which chats can have helpers", () => {
  const mode = { toolNames: ALL };
  test("a chat with a folder that reads without asking", () => { expect(helpersRefusal(folder(), mode, ALL)).toBeNull(); });

  test("every other one hears why not", () => {
    const workspace = folder();
    expect(helpersRefusal(workspace, { ...mode, detached: true }, ALL)).toBe("Background work cannot use helpers yet.");
    expect(helpersRefusal(workspace, { ...mode, toolNames: ["fs.read"] }, ALL)).toBe("This agent has a fixed list of tools. Helpers are not on it.");
    vi.stubEnv("AMC_NO_SIGN", "1");
    expect(helpersRefusal(workspace, mode, ALL)).toBe("AMC runs without signatures, so it cannot keep a record of a helper.");
    vi.stubEnv("AMC_NO_SIGN", undefined);
    writeFileSync(join(workspace, ".amc", "update-policy.yaml"), "schema: amc.a4-update-policy/v2\n");
    expect(helpersRefusal(workspace, mode, ALL)).toBe("This workspace controls the version of its agents. Helpers cannot work here yet.");
  });

  test("a folder whose signed list does not name them, and one that keeps a text record", () => {
    const workspace = folder(), config = startingToolsConfig();
    initToolsConfig(workspace, { ...config, tools: { ...config.tools, allowedTools: config.tools.allowedTools.filter(tool => tool.name !== "delegate") } });
    expect(helpersRefusal(workspace, mode, ALL)).toBe("Helpers are not in the signed tool list of this folder. An owner adds delegate to .amc/tools.yaml and runs: amc tools sign.");
    vi.stubEnv("AMC_SESSION_STORE", "jsonl");
    expect(helpersRefusal(workspace, mode, ALL)).toBe("This workspace keeps one record at a time. Helpers need the usual store.");
  });
});

function signedChat(provider: "stub" | "ollama" = "stub", model: string | null = null) {
  const principalId = "session:LOCAL_USER:me", clientRequestId = "3f0c2a52-6d1f-4c0a-9a53-0f3c5f1d2b77";
  const workspace = folder(), taskId = nativeTaskId(principalId, clientRequestId), now = Date.now(), store = new NativeTaskDescriptors(workspace);
  mkdirSync(store.directory, { recursive: true });
  const program = { workspace, steeringTaskId: taskId, tools: "workspace", approvalMode: "default" };
  const write = (settings: Record<string, boolean | number | string>) => store.write({ kind: "amc/studio-native-task/v1", taskId, principalId, agentId: "default", demo: false,
    sessionId: null, provider, model, tools: "workspace", toolsDigest: "b".repeat(64), approvalMode: "default", settings, maxSteps: 4, maxTokens: 256, createdAt: now, updatedAt: now,
    revision: 1, pendingTurn: true, closed: false, submissions: [{ clientRequestId, bodyHash: "c".repeat(64), revision: 1 }] });
  return { write, program, taskId };
}

test("the program of a chat learns about helpers only from the signed record of that chat", () => {
  const { write, program, taskId } = signedChat();
  write({ "chat.effort": "high" });
  expect(helpersOfProgram(program)).toBeNull();
  write({ "chat.helpers": true, "chat.helpers.at-once": 2 });
  expect(helpersOfProgram(program)).toMatchObject({ atOnce: 2, minutes: 5 });
  expect(helpersOfProgram(program)!.refusal()).toBeNull();
  for (const other of [{ steeringTaskId: undefined }, { tools: "none" }, { trialReview: "a" }, { detachedTask: taskId }]) expect(helpersOfProgram({ ...program, ...other })).toBeNull();
});

test("the owner's signed highest level applies to a helper too", () => {
  const workspace = folder(), policy = loadOpsPolicy(workspace);
  writeFileSync(opsPolicyPath(workspace), JSON.stringify({ ...policy, opsPolicy: { ...policy.opsPolicy, ais: { highestThinking: "low" } } }));
  signOpsPolicy(workspace);
  const here = { workspace, provider: "anthropic", model: "claude-opus-5", tools: "workspace" };
  const options = (level: string) => chatChoices(here, settingsFrom({ "chat.helpers": true }, {}), { "chat.helpers.effort": level });
  expect(options("low").find(row => row.id === "chat.helpers.effort")).toMatchObject({ offered: ["chat", "off", "low"], value: "low" });
  expect(() => options("medium")).toThrow('The owner of this workspace allows at most "A little"');
});

/** Open through ACP and inspect what goes into the session before any model request. */
async function openChat(level?: string) {
  const model = "gpt-oss:20b", { write, program } = signedChat("ollama", model);
  write({ "chat.helpers": true, "chat.effort": "off", "chat.temperature": 0.7, ...(level ? { "chat.helpers.effort": level } : {}) });
  const stdin = new EventEmitter(), frames: { id: number; error?: unknown }[] = [];
  const handle = startAcpStdio({ workspace: program.workspace, steeringTaskId: program.steeringTaskId, sdkSteering: "denied",
    agentId: "default", providerId: "ollama", model, systemPrompt: "Read", tools: "workspace", maxTokens: 256, maxSteps: 4, thinking: "disabled",
    credentialsMode: "operator-only", credentialsHome: program.workspace, stdin, stderr: { write: () => true },
    stdout: { write: bytes => { frames.push(JSON.parse(bytes.toString()) as typeof frames[number]); return true; } } });
  const start = vi.spyOn(native, "prepareAcpNativeSession");
  const call = async (id: number, method: string, params: object) => {
    stdin.emit("data", Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"));
    await vi.waitFor(() => expect(frames.some(frame => frame.id === id)).toBe(true), { timeout: 15_000 });
    expect(frames.find(frame => frame.id === id)?.error).toBeUndefined();
  };
  try {
    await call(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
    await call(2, "session/new", { cwd: program.workspace, mcpServers: [] });
    expect(start).toHaveBeenCalledOnce();
    return start.mock.calls[0]![0];
  } finally { start.mockRestore(); await handle.close(); }
}

test("an older chat without a helper level keeps its composition and policy fingerprints", async () => {
  const { session, helpers } = await openChat();
  const limits = { atOnce: 3, minutes: 5 };
  expect(helpers).toMatchObject(limits);
  expect(helpers?.params).toBeUndefined();
  expect(session.compositionDigest).toBe(sha256Hex(JSON.stringify({ surface: "acp-native", provider: "ollama", model: "gpt-oss:20b",
    tools: "workspace", maxTokens: 256, maxSteps: 4, helpers: limits, mcp: null })));
  expect(session.policyDigest).toBe(sha256Hex(JSON.stringify({ tools: "workspace",
    signedTools: loadVerifiedToolsConfigSnapshot(session.workspace).digestSha256, helpers: limits, mcp: null })));
});

test.each(["high", "off"])("a helper at %s takes the chat temperature only when both think alike", async level => {
  const { session, helpers } = await openChat(level);
  expect(session.route.params).toMatchObject({ think: false, options: { temperature: 0.7 } });
  expect(helpers?.params?.think).toBe(level === "off" ? false : "high");
  if (level === "off") expect(helpers?.params).toMatchObject({ options: { temperature: 0.7 } });
  else expect(helpers?.params).not.toHaveProperty("options.temperature");
});

describe("search in a helper chat", () => {
  test.each(["yes", "own", "no", "read", "private", "parent"])("checks the words and the answer for %s", async choice => {
    const { permitAgentActions } = await import("./helpers/actionPolicyFixtures.js");
    const { decideApprovalForIntent } = await import("../src/approvals/approvalEngine.js");
    const { listApprovalInbox } = await import("../src/approvals/approvalInbox.js");
    const workspace = folder(), tools = startingToolsConfig().tools;
    permitAgentActions(workspace, "default");
    const own = choice === "own", host = own ? "search.example.org" : "api.openai.com";
    initToolsConfig(workspace, { tools: { ...tools, allowedTools: [...tools.allowedTools,
      { name: "web_search", actionClass: "NETWORK_EXTERNAL", allow: { hostAllowlist: [host] } }] } });
    const search = vi.fn(async () => [{ title: "Library", snippet: "Opens at nine", url: "https://library.example.org/" }]);
    const secret = "sk-ant-api03-" + "a1B2".repeat(12), privateWords = choice === "private" || choice === "parent";
    const query = privateWords ? "Invoices for " + secret : "Library hours";
    const steps = [toolStep("search", "web_search", JSON.stringify({ query })), textStep("done")];
    const { session, sent } = await chat(workspace, choice === "parent" ? [steps] :
      [[toolStepMulti([ask("Find the hours")]), textStep("thanks")], steps], {
      helpers: helpers({ may: choice === "read" ? "read" : "chat" }), toolNames: ["fs.read", "web_search"],
      webSearchProvider: { id: own ? "searxng" : "openai", origin: "https://" + host, search },
      ...(privateWords || choice === "read" ? { approvalMode: "refuse" as const } : {})
    });
    const yes = choice === "yes" || own;
    let over = false;
    const prompt = session.prompt("Look it up").finally(() => { over = true; });
    try {
      if (yes || choice === "no") {
        while (!over) {
          const [pending] = listApprovalInbox({ workspace, agentId: "default", status: "PENDING" });
          if (pending) {
            expect(pending.request.toolName).toBe("web_search");
            for (const username of yes ? ["robin", "sam"] : ["robin"]) {
              decideApprovalForIntent({ workspace, agentId: "default", approvalId: pending.request.approvalRequestId,
                decision: yes ? "APPROVED" : "DENIED", mode: "EXECUTE", reason: "library hours", username,
                userId: username, userRoles: ["OWNER"], reviewerAuthentication: "authenticated" });
            }
            break;
          }
          await new Promise(resolve => setTimeout(resolve, 30));
        }
      }
      await prompt;
    } finally { await session.close(); }
    const reply = sent.filter(row => row.who === (choice === "parent" ? 0 : 1));
    const approvals = rows(workspace).filter(row => row.event_type.startsWith("approval/"));
    expect(search).toHaveBeenCalledTimes(yes ? 1 : 0);
    if (privateWords) {
      expect(approvals).toEqual([]);
      const results = rows(workspace).filter(row => row.event_type === "tool/result");
      expect(results.length).toBeGreaterThan(0);
      expect(JSON.stringify(results)).not.toContain(secret);
      expect(reply[1]!.body).toContain("looks like a key or a password");
    } else if (choice === "read") {
      expect(reply[0]!.tools).toEqual(["fs.read"]);
      expect(reply[1]!.body).not.toContain("Opens at nine");
    } else {
      expect(approvals.map(row => row.event_type)).toEqual(["approval/request", "approval/answer"]);
      expect(approvals[0]!.session_id).not.toBe("the-chat");
      expect(readApprovalAnswerMeta(approvals[1]!.meta_json)?.answer).toBe(yes ? "allow" : "deny");
      if (yes) {
        expect(search).toHaveBeenCalledWith(expect.objectContaining({ query }));
        expect(reply[1]!.body).toContain("Opens at nine");
      }
    }
  }, 120_000);

  test("amc usage counts the requests of the chat and its helper", async () => {
    const { Command } = await import("commander"), { registerUsageCommand } = await import("../src/cli-usage-commands.js");
    const workspace = folder(), cwd = process.cwd();
    const { session, sent } = await chat(workspace, [[toolStepMulti([ask("Find the hours")]), textStep("thanks")], [textStep("nine")]], { helpers: helpers() });
    await session.prompt("Ask"); await session.close();
    expect(sent.map(row => row.who)).toEqual([0, 1, 0]);
    const program = new Command().exitOverride(), output: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation(line => { output.push(String(line)); });
    try {
      process.chdir(workspace);
      registerUsageCommand(program);
      await program.parseAsync(["usage", "--json"], { from: "user" });
      expect(JSON.parse(output.join("\n"))).toMatchObject({ totals: { requests: 3 } });
    } finally { process.chdir(cwd); log.mockRestore(); }
  });
});

test("the AI knows where to read files and which branch its copy uses", async () => {
  const workspace = folder(), top = join(workspace, ".agents/copies/garden");
  mkdirSync(top, { recursive: true });
  writeFileSync(join(top, ".git"), "fixture");
  const { session, sent } = await chat(workspace, [[textStep("OK")]], { folderCopy: "garden" });
  await session.prompt("Where are we?"); await session.close();
  expect(sent[0]!.body).toContain("named garden, on the Git branch amc/garden");
  expect(sent[0]!.body).toContain("Name files from the top of the project");
});
