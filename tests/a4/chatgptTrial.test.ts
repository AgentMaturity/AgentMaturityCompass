import { afterEach, expect, test, vi } from "vitest";
vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
import { installLayer, removeLayer } from "../helpers/managedLayer.js";
import { chatgptAdapter } from "../../src/llm/providers/chatgptAdapter.js";
import { responsesImageStream } from "../fixtures/nativeResponsesImageStream.js";
import { openAgentSession } from "../../src/agent/agentSession.js";
import { acpRouteFor } from "../../src/acp/acpStdioMain.js";
import { paramsFor } from "../../src/cli-agent-options.js";
import { LocalCredentialsService } from "../../src/credentials/localCredentialsService.js";
import { AdapterRegistry } from "../../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../../src/llm/adapter/llmRuntime.js";
import type { HttpRequest } from "../../src/llm/adapter/transport.js";
import { okStream } from "../helpers/llmStubUpstream.js";
import { audioCleanup, audioWorkspace } from "../fixtures/nativeSignedAudio.js";

afterEach(async () => { removeLayer(); await audioCleanup(); });
const model = "gpt-test", token = "test-example-token-fixture", instructions = "List only facts in the example.";
const trial = (workspace: string) => ({ workspace, agentId: "default", providerId: "chatgpt", model,
  systemPrompt: instructions, trialReview: "c".repeat(64), steeringTaskId: "a".repeat(64), tools: "none" as const,
  initiator: "LOCAL_USER:test", maxSteps: 1, maxTokens: 1024, maxRetries: "0", credentialsMode: "operator-only" as const });
const text = { type: "message", role: "assistant", phase: "final_answer", status: "completed", id: "a",
  content: [{ type: "output_text", text: "A draft for review." }] };
const reason = { type: "reasoning", id: "r", summary: [] };
const frames = [
  { type: "response.created", response: { id: "resp" } },
  { type: "response.output_item.added", item: reason, output_index: 0 },
  { type: "response.output_item.done", item: reason, output_index: 0 },
  { type: "response.output_item.added", item: { ...text, status: "in_progress", content: [] }, output_index: 1 },
  { type: "response.output_text.delta", item_id: "a", output_index: 1, content_index: 0, delta: "A draft for review." },
  { type: "response.output_item.done", item: text, output_index: 1 },
  { type: "response.completed", response: { id: "resp", output: [reason, text], status: "completed",
    usage: { input_tokens: 80, output_tokens: 20, output_tokens_details: { reasoning_tokens: 9 } } } }
];
const sse = (values: Array<Record<string,unknown>>) => okStream(values.map((value, sequence_number) =>
  ({ event: String(value.type), data: JSON.stringify({ ...value, sequence_number }) })));

test.each([false,true])("a reviewed ChatGPT trial sends one signed input to the public endpoint (managed policy %s)", async managed => {
  const root = audioWorkspace();
  const selected = acpRouteFor(trial(root));
  if ("error" in selected) throw new Error(selected.error);
  const registry = new AdapterRegistry();
  registry.register(selected);
  const store = new LocalCredentialsService({ env: { AMC_CHATGPT_ACCESS_TOKEN: token, OPENAI_API_KEY: "unrelated" },
    projectDir: null, workspace: null, watch: false, includeDotenv: false });
  const requests: HttpRequest[] = [];
  const session = openAgentSession({ workspace: root, agentId: "default", tools: "none", fixedContext: true, maxSteps: 1,
    route: { providerId: "chatgpt", model, params: paramsFor("chatgpt", 1024) }, systemPrompt: instructions,
    harnessVersion: "chatgpt-example", compositionDigest: "trial", policyDigest: "trial",
    makeLlm: writer => new LlmRuntime({ session: writer, registry, credentials: store, transport: async request => {
      requests.push({ ...request, headers: { ...request.headers }, body: Buffer.from(request.body) });
      return sse(frames);
    } }) });
  try {
    if (managed) installLayer({ models: { allow: [{ provider: "chatgpt", origins: ["https://api.openai.com"], models: ["gpt-*"] }] } });
    const reply = await session.prompt("Fictional input.");
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, text: "A draft for review.", turnEndReason: "complete" });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "POST", url: "https://api.openai.com/v1/responses",
      headers: { authorization: "Bearer " + token } });
    expect(JSON.parse(requests[0]!.body.toString("utf8"))).toEqual({ model, instructions,
      input: [{ role: "user", content: "Fictional input." }], store: false, stream: true });
    expect(JSON.stringify(reply)).not.toContain(token);
  } finally { await session.close(); await store.close(); }
}, 50_000);

test("A ChatGPT trial requires review and refuses incomplete, inconsistent and tool-bearing streams", async () => {
  const init = trial("fixture");
  for (const changed of [{ trialReview: undefined }, { tools: "workspace" as const }, { baseUrl: "https://example.invalid" },
    { credential: "OPENAI_API_KEY" }, { maxRetries: "1" }]) expect(acpRouteFor({ ...init, ...changed })).toHaveProperty("error");
  const selection = acpRouteFor(init);
  if ("error" in selection) throw new Error(selection.error);
  const collect = async (rows: Array<Record<string,unknown>>) => {
    const chunks = [];
    for await (const chunk of selection.adapter.decode(sse(rows))) chunks.push(chunk);
    return chunks;
  };
  for (const extra of [
    { type: "response.output_text.done", item_id: "a", output_index: 1, content_index: 0, text: "Changed" },
    { type: "response.content_part.done", item_id: "a", output_index: 1, content_index: 0, part: { type: "output_text", text: "Changed" } }
  ]) await expect(collect([...frames.slice(0,5), extra, ...frames.slice(5)])).rejects.toThrow();
  await expect(collect(frames.map(f => f.delta ? { ...f, item_id: "other" } : f))).rejects.toThrow();
  await expect(collect(frames.map(f => f.item === text ? { ...f, item: { ...text, content: [{ type: "output_text", text: "Changed" }] } } : f))).rejects.toThrow();
  await expect(collect(frames.slice(0,-1))).rejects.toThrow();
  await expect(collect([...frames.slice(0,-1), { type: "response.incomplete" }])).rejects.toThrow();
  await expect(collect([{ type: "response.output_item.added", item: { type: "function_call" } }, ...frames])).rejects.toThrow();
  await expect(collect(frames.map(f => f.delta ? { ...f, delta: "Different." } : f))).rejects.toThrow();
  await expect(collect([{ type: "response.completed", response: { status: "completed", output: [text, { type: "web_search_call" }] } }])).rejects.toThrow();
});

test("personal plan chat continues with the prior answer and phase, without the prior thinking item", async () => {
  const workspace = audioWorkspace();
  const route = acpRouteFor(trial(workspace));
  if ("error" in route) throw new Error(route.error);
  const registry = new AdapterRegistry();
  registry.register({ ...route, adapter: chatgptAdapter });
  const credentials = new LocalCredentialsService({ env: { AMC_CHATGPT_ACCESS_TOKEN: token }, projectDir: null, workspace: null, watch: false, includeDotenv: false });
  const requests: string[] = [];
  const session = openAgentSession({ workspace, agentId: "default", tools: "none", maxSteps: 2,
    route: { providerId: "chatgpt", model, params: paramsFor("chatgpt", 1024) }, systemPrompt: instructions,
    harnessVersion: "chatgpt-chat", compositionDigest: "chat", policyDigest: "chat",
    makeLlm: writer => new LlmRuntime({ session: writer, registry, credentials, transport: async request => {
      requests.push(request.body.toString());
      return responsesImageStream({ text: "Answer", phase: "final_answer", reasoning: "opaque" });
    } }) });
  try {
    for (const q of ["First", "Next"]) expect(await session.prompt(q)).toMatchObject({ ok: true, text: "Answer" });
    expect(requests).toHaveLength(2);
    expect(requests[1]).not.toContain("encrypted_content");
    expect(JSON.parse(requests[1]!).input).toContainEqual({ role: "assistant", content: "Answer", phase: "final_answer" });
  } finally { await session.close(); await credentials.close(); }
}, 60_000);
