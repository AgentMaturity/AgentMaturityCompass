/** Small readers at their edges: a value that is missing, unreadable or from somebody else. */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { openAgentSession } from "../src/agent/agentSession.js";
import type { PreStepInput } from "../src/agent/loopTypes.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { KeyProgramError } from "../src/credentials/keyProgram.js";
import { applyUpstreamAuth, envCredentialResolver } from "../src/gateway/upstreamAuth.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { parseToolSchemas } from "../src/llm/request/requestSources.js";
import { canonicalToolSchemaBytes } from "../src/llm/request/requestSpec.js";
import { formatSimulationMarkdown, formatStressText } from "../src/mirofish/format.js";
import { PromptAssemblyRegistry } from "../src/prompt/assembly/promptRegistry.js";
import { ContextPluginHost } from "../src/prompt/context/contextHost.js";
import { createContextPreStep } from "../src/prompt/context/contextPreStep.js";
import type { PromptPack } from "../src/prompt/promptPackSchema.js";
import { renderNorthstarSystemPrompt } from "../src/prompt/promptTemplates.js";
import { OVERFLOW_DECISION_AUDIT } from "../src/session/overflowRetryRule.js";
import { sha256Hex } from "../src/utils/hash.js";
import { initWorkspace } from "../src/workspace.js";
import { FixedCredentials, LOOP_MODEL, LOOP_PROVIDER, scriptedAdapter, silentTransport, textStep } from "./helpers/agentLoopHarness.js";

const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })); });

const LOCKED = "1Password is locked.";

test("a password program that gives no key ends the question with its reason, and nothing goes out", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-no-key-"))), transport = vi.fn(silentTransport), credentials = new FixedCredentials();
  dirs.push(root);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "made-up-words-of-a-test");
  initWorkspace({ workspacePath: root, agentId: "default", trustBoundaryMode: "isolated" });
  vi.spyOn(credentials, "resolve").mockImplementation(() => { throw new KeyProgramError(LOCKED); });
  const registry = new AdapterRegistry();
  registry.register({ providerId: LOOP_PROVIDER, adapter: scriptedAdapter([textStep("never")]), baseUrl: "https://api.anthropic.invalid",
    credentialRef: credentialRef("AMC_LOOP_TEST_KEY"), models: [LOOP_MODEL] });
  const session = openAgentSession({ workspace: root, agentId: "default", tools: "workspace", trustWorkspace: true, systemPrompt: "s", harnessVersion: "2.0.0",
    compositionDigest: "edges", policyDigest: "edges", route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 64 } },
    makeLlm: own => new LlmRuntime({ session: own, registry, credentials, transport }) });
  try {
    expect(await session.prompt("hello")).toMatchObject({ ok: false });
    expect(JSON.stringify(session.readEvents())).toContain(LOCKED);
    expect(transport).not.toHaveBeenCalled();
  } finally { await session.close(); }
}, 60_000);

test("the gateway names a password program that gives no key, and passes any other fault on", () => {
  const url = new URL("http://127.0.0.1/v1"), headers: Record<string, string> = {}, auth = { type: "bearer_env", env: "MADE_UP" } as const;
  expect(applyUpstreamAuth(url, headers, { type: "none" }, () => null)).toEqual({ ok: true });
  expect(applyUpstreamAuth(url, headers, auth, envCredentialResolver({ MADE_UP: " words " }))).toEqual({ ok: true });
  expect(headers).toEqual({ authorization: "Bearer words" });
  expect(applyUpstreamAuth(url, headers, auth, () => { throw new KeyProgramError(LOCKED); })).toEqual({ ok: false, error: `no API key for MADE_UP: ${LOCKED}` });
  expect(() => applyUpstreamAuth(url, headers, auth, () => { throw new Error("another fault"); })).toThrow("another fault");
});

test("a recorded list of tools is read only in the exact form that AMC writes", () => {
  const tools = [{ name: "ls", description: "List a folder.", parameters: { type: "object" } }], bytes = canonicalToolSchemaBytes(tools);
  expect(parseToolSchemas(bytes)).toEqual(tools);
  for (const text of ["{", "{}", "[null]", "[{\"name\":\"ls\"}]", ` ${bytes.toString()}`]) expect(parseToolSchemas(Buffer.from(text)), text).toBeNull();
});

test("a simulation lists what failed, and a stress test without a limit says so", () => {
  const result = { scenarioName: "made-up", iterations: 1, seed: 1, timestamp: 0, layerScores: [], questionScores: [], overallMean: 1,
    overallCi95: [1, 1] as const, governanceGatePassed: false, governanceFailures: ["Errors above the limit"] };
  expect(formatSimulationMarkdown(result)).toContain("## Governance Failures\n\n- Errors above the limit");
  expect(formatStressText({ scenarioName: "made-up", breakingPoints: [], timestamp: 0 })).toContain("No governance breaking points found");
});

test("the instruction of an agent names the points that it has to improve", () => {
  const pack = {
    agent: { agentType: "code-agent", riskTier: "LOW" }, allowlists: { providers: [], models: [], tools: [], highRiskTools: [] },
    northstar: { mission: { summary: "Answer.", sources: [] }, outputContract: { schemaId: "made-up" }, recurrence: { cadenceHours: 24, selfReflectionChecklist: [] } },
    checkpoints: { topTransformTasks: [{ taskId: "T-1", title: "Keep the record", why: "two answers had none", evidenceToVerify: [] }] }
  } as unknown as PromptPack;
  for (const providerTemplateId of ["openai_northstar_v1", "openai_northstar_v3"])
    expect(renderNorthstarSystemPrompt({ pack, provider: "openai", providerTemplateId })).toContain("- T-1: Keep the record (two answers had none)");
});

test("notes of the folder that the refused step had go in once, also with a row of another chat behind them", async () => {
  let desk = "Desk unchanged.";
  const seam = createContextPreStep({ registry: new PromptAssemblyRegistry(), host: new ContextPluginHost([{ name: "fixture:desk", order: 1, collect: async () => desk }]) });
  const row = (session_id: string, event_type: string, meta: object): object => ({ session_id, event_type, meta_json: JSON.stringify(meta) });
  const enter = async (step: number, rows: readonly object[], messages: readonly { text: string }[]): Promise<string[]> => {
    const input = { turn: 1, step, messages, signal: new AbortController().signal, contextSession: { sessionId: "mine", readEvents: () => rows } } as unknown as PreStepInput;
    const decision = await seam.preStep(input, async () => ({ kind: "enter", messages: input.messages }));
    return decision.kind === "enter" ? decision.messages.map(one => one.text) : [];
  };
  try {
    const [question, notes] = await enter(1, [], [{ text: "What is on the desk?" }]);
    expect([question, notes]).toEqual(["What is on the desk?", expect.stringContaining("Desk unchanged.")]);
    const rows = [
      row("mine", "audit", { turn: 1, step: 1, auditType: "NATIVE_COMPOSITION_PROVENANCE", phase: "context-delivery", payloadSha256: sha256Hex(notes!) }),
      row("mine", "audit", { turn: 1, step: 1, auditType: OVERFLOW_DECISION_AUDIT, decision: "retry" }), row("other", "user/message", {})
    ];
    expect(await enter(2, rows, [])).toEqual([]);
    desk = "Desk changed.";
    expect(await enter(2, rows, [])).toEqual([expect.stringContaining("Desk changed.")]);
    desk = "";
    expect(await enter(2, rows, [])).toEqual([expect.stringContaining("has been cleared")]);
  } finally { seam.dispose(); }
});
