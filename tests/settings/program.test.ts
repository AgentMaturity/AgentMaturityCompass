/** How Studio starts the program of a chat: from the signed record of the chat, with its settings as options. */
import { expect, test } from "vitest";
import { NATIVE_DETACHED_TASK_ENV, NATIVE_TASK_INITIATOR_ENV, NATIVE_TASK_SYSTEM_PROMPT_ENV } from "../../src/acp/acpRuntimeContracts.js";
import type { AMCNativeClientOptions } from "../../src/sdk/nativeAgentClient.js";
import type { NativeTaskDescriptor } from "../../src/studio/nativeTaskDescriptors.js";
import { chatProgram, type ChatProgram } from "../../src/studio/nativeTaskLaunch.js";
import { PERSON } from "./home.js";

const CLAUDE = { provider: "anthropic", model: "claude-opus-5" } as const, SAMPLE = { provider: "stub", model: null } as const;
const task = (more: Partial<NativeTaskDescriptor> = {}): NativeTaskDescriptor => ({ kind: "amc/studio-native-task/v1", taskId: "task", principalId: `session:LOCAL_USER:${PERSON}`, agentId: "default", demo: false, sessionId: null,
  ...CLAUDE, tools: "none", toolsDigest: null, maxSteps: 4, maxTokens: 900, createdAt: 1, updatedAt: 1, revision: 1, pendingTurn: true, closed: false, submissions: [], ...more });
const launch = (more: Partial<NativeTaskDescriptor> = {}, setup: Partial<ChatProgram> = {}): AMCNativeClientOptions =>
  chatProgram({ workspace: "/work", command: ["amc"], task: task(more), environment: { HOME: "/home" }, systemPrompt: null, unconfinedShell: false, monthUsd: null, ...setup });

test("from the record alone, with the name of the key and never the key", () => {
  expect(launch()).toEqual({ workspace: "/work", command: ["amc"], env: { HOME: "/home", [NATIVE_TASK_INITIATOR_ENV]: `LOCAL_USER:${PERSON}` }, ...CLAUDE, agentId: "default", tools: "none",
    credential: "ANTHROPIC_API_KEY", credentialsMode: "operator-only", maxSteps: 4, maxTokens: 900, inputBytes: 12 * 1024 * 1024, maxRetries: 5, retryMaxProviderDelayMs: 60_000 });
  for (const name of ["model", "credential"]) expect(launch(SAMPLE)).not.toHaveProperty(name);
  expect(launch({ principalId: "bootstrap-admin" }).env).toMatchObject({ [NATIVE_TASK_INITIATOR_ENV]: "bootstrap-admin" });
});

test("with the settings that the record holds, and nothing for one that has its default", () => {
  expect(launch({ settings: { "chat.effort": "high" } })).toEqual({ ...launch(), reasoningEffort: "high" });
  expect(launch({ provider: "deepseek", model: "deepseek-chat", settings: { "chat.effort": "off" } })).toMatchObject({ thinking: "disabled" });
  expect(launch({ settings: { "chat.effort": "auto" } })).toEqual(launch());
  expect(launch({ settings: { "chat.command-time": 5, "chat.command-output": "32" } })).toEqual({ ...launch(), commandMinutes: 5, commandOutputKb: 32 });
  expect(launch({ settings: { "chat.gone": 1 } })).toEqual(launch()); // an AMC that knew more settings wrote it
});

test("with the tools, the checks, the instructions and the lease of the chat", () => {
  const validation = { configSha256: "2".repeat(64), checkIds: ["one"] };
  expect(launch({ tools: "workspace", toolsDigest: "1".repeat(64), toolNames: ["fs.read"], validation }, { validationConfig: "/checks.yaml", leaseToken: "lease", systemPrompt: "Be kind." })).toMatchObject({
    tools: "workspace", expectedToolsDigest: "1".repeat(64), toolNames: ["fs.read"], approveTools: "WRITE_HIGH", approveRisk: "high", leaseToken: "lease",
    validationConfig: "/checks.yaml", validationConfigSha256: validation.configSha256, validate: ["one"], env: { [NATIVE_TASK_SYSTEM_PROMPT_ENV]: "Be kind." } });
  expect(launch({ validation })).not.toHaveProperty("validationConfig");
  expect(launch({ detached: true }).env).toMatchObject({ [NATIVE_DETACHED_TASK_ENV]: "task" });
});

test("asks an AI only once where a second try could cost or repeat something", () => {
  const tries = (more: Partial<NativeTaskDescriptor>, unconfinedShell = true) => { const { maxRetries, allowUnconfinedShell } = launch(more, { unconfinedShell }); return [maxRetries, allowUnconfinedShell]; };
  for (const once of [{ tools: "web" }, { detached: true }, { provider: "chatgpt" }] as const) expect(tries(once), JSON.stringify(once)).toEqual([0, undefined]);
  expect([tries({}), tries({}, false)]).toEqual([[5, true], [5, undefined]]);
});
