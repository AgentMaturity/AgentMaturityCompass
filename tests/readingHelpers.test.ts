/** Helpers of a chat with a folder: which chats may have them, what the AI then sees, and what a helper can do. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { agentToolset } from "../src/agent/agentToolset.js";
import { NATIVE_DELEGATION_CAPABILITIES } from "../src/agent/nativeToolCapabilities.js";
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

test("the program of a chat learns about helpers only from the signed record of that chat", () => {
  const principalId = "session:LOCAL_USER:me", clientRequestId = "3f0c2a52-6d1f-4c0a-9a53-0f3c5f1d2b77";
  const workspace = folder(), taskId = nativeTaskId(principalId, clientRequestId), now = Date.now(), store = new NativeTaskDescriptors(workspace);
  mkdirSync(store.directory, { recursive: true });
  const program = { workspace, steeringTaskId: taskId, tools: "workspace", approvalMode: "default" };
  const write = (settings: Record<string, boolean | number | string>) => store.write({ kind: "amc/studio-native-task/v1", taskId, principalId, agentId: "default", demo: false,
    sessionId: null, provider: "stub", model: null, tools: "workspace", toolsDigest: "b".repeat(64), approvalMode: "default", settings, maxSteps: 4, maxTokens: 256, createdAt: now, updatedAt: now,
    revision: 1, pendingTurn: true, closed: false, submissions: [{ clientRequestId, bodyHash: "c".repeat(64), revision: 1 }] });
  write({ "chat.effort": "high" });
  expect(helpersOfProgram(program)).toBeNull();
  write({ "chat.helpers": true, "chat.helpers.at-once": 2 });
  expect(helpersOfProgram(program)).toMatchObject({ atOnce: 2, minutes: 5 });
  expect(helpersOfProgram(program)!.refusal()).toBeNull();
  for (const other of [{ steeringTaskId: undefined }, { tools: "none" }, { trialReview: "a" }, { detachedTask: taskId }]) expect(helpersOfProgram({ ...program, ...other })).toBeNull();
});
