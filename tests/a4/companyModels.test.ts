/**
 * The models a person can pick from, and the one AMC suggests: `{"action":"models"}` against a stand-in that answers in
 * the form each company documents (read 2026-12-23; the pages are named in src/llm/companyModels.ts). The model names are
 * examples from those pages, not a promise that a company offers them.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { chatMaxTokens } from "../../src/llm/chatOutputLimit.js";
import { paramsFor } from "../../src/cli-agent-options.js";
import { ollamaHolds } from "../../src/llm/companyModels.js";
import { learnLocalModel } from "../../src/llm/companyRequest.js";
import { abilitiesOf, littleRoom } from "../../src/llm/modelAbilities.js";
import { AI_COMPANIES, companyKeyName, type AiCompanyId } from "../../src/llm/aiCompanies.js";
import { activateKillSwitch } from "../../src/runtime/killSwitch.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { a4, a4Workspace, refusal, type A4Workspace } from "./a4Harness.js";
import { companyStandIn, type Asked, type CompanyStandIn } from "./companyStandIn.js";

let companies: CompanyStandIn, key: string;
beforeEach(async () => {
  vi.setSystemTime(new Date("2026-12-25T12:00:00Z"));
  key = randomBytes(24).toString("hex");
  for (const { id } of AI_COMPANIES) vi.stubEnv(companyKeyName(id), undefined);
  companies = await companyStandIn();
});
afterEach(async () => { vi.useRealTimers(); await companies.close(); vi.unstubAllGlobals(); cleanupGovernanceFixtures(); });

const models = (f: A4Workspace, provider: string) =>
  a4(f.workspace, f.owner, "POST", "/api/v1/a4/connections/keys", { action: "models", provider }, { local: true });
/** Asks with a key from the environment, so no test needs to save one first. */
async function list(provider: AiCompanyId, answer: (asked: Asked) => unknown) {
  vi.stubEnv(companyKeyName(provider), key);
  companies.answer = (asked) => ({ body: answer(asked) });
  const reply = await models(a4Workspace({ solo: true }), provider);
  expect([reply.status, reply.body.error]).toEqual([200, undefined]);
  return reply.body.data as { models: { id: string; name: string; pictures: boolean | null; maxOutput: number | null; ends: string | true | null }[]; suggested: string | null; complete: boolean };
}
/** What a list says about a model when its company says nothing more. */
const plain = { reads: null, ends: null, cost: null };
const ends = (data: { models: { id: string; ends: string | true | null }[] }) => Object.fromEntries(data.models.filter((model) => model.ends !== null).map(({ id, ends: end }) => [id, end]));
const ids = (data: { models: { id: string }[] }) => data.models.map(({ id }) => id);
const day = (text: string) => Math.floor(Date.parse(text) / 1000);

test("Anthropic: every page, with its own names and facts; the newest Opus is suggested, never one that is about to end", async () => {
  const claude = (id: string, line: string, created: string, more: object = {}) => ({ type: "model", id, display_name: `Claude ${id.slice(7)}`, line, created_at: `${created}T00:00:00Z`,
    lifecycle: "active", max_tokens: 64000, capabilities: { image_input: { supported: true } }, ...more });
  const data = await list("anthropic", ({ path }) => path.includes("after_id")
    ? { data: [claude("claude-opus-5-5", "opus", "2026-08-01"), claude("claude-instant", "haiku", "2023-01-01", { capabilities: {}, max_tokens: null })], has_more: false }
    : { data: [claude("claude-opus-6-0", "opus", "2026-12-01", { lifecycle: "deprecated" }), claude("claude-sonnet-5-6", "sonnet", "2026-11-01"), claude("claude-opus-5-6", "opus", "2026-10-01")],
      has_more: true, last_id: "claude-opus-5-6" });
  expect(companies.asked.map(({ origin, method, path }) => [origin, method, path])).toEqual([
    ["https://api.anthropic.com", "GET", "/v1/models?limit=1000"], ["https://api.anthropic.com", "GET", "/v1/models?limit=1000&after_id=claude-opus-5-6"]]);
  for (const { headers } of companies.asked) expect([headers["x-api-key"], headers["anthropic-version"], headers.authorization]).toEqual([key, "2023-06-01", undefined]);
  expect(ids(data)).toEqual(["claude-opus-6-0", "claude-sonnet-5-6", "claude-opus-5-6", "claude-opus-5-5", "claude-instant"]);
  expect(data.models[1]).toEqual({ id: "claude-sonnet-5-6", name: "Claude sonnet-5-6", pictures: true, maxOutput: 64000, ends: null, reads: 1_000_000,
    cost: { reads: 2, writes: 10, longAnswer: 1.4, more: null, asOf: "2026-12-24", source: "https://platform.claude.com/docs/en/about-claude/pricing" } });
  expect(data.models[4]).toEqual({ id: "claude-instant", name: "Claude instant", pictures: null, maxOutput: null, ...plain });
  expect(ends(data)).toEqual({ "claude-opus-6-0": true });
  expect(data.models[3]).toMatchObject({ id: "claude-opus-5-5", reads: 1_000_000, cost: { reads: 4, writes: 20 } });
  expect([data.suggested, data.complete]).toEqual(["claude-opus-5-6", true]);
});

test("OpenAI: speech, pictures, search numbers and old completion models stay out; a preview is offered and never suggested", async () => {
  const gpt = (id: string, created: string, shutdown_date: string | null = null) => ({ id, object: "model", owned_by: "openai", created: day(created), shutdown_date });
  const data = await list("openai", () => ({ object: "list", data: [gpt("gpt-4o", "2024-05-01", "2027-01-14"), gpt("gpt-6.2-sol", "2026-09-01"), gpt("gpt-6.3-astra", "2026-11-01"),
    gpt("gpt-6.1-astra", "2026-12-01", "2027-02-01"), gpt("gpt-6.4-astra-preview", "2026-12-10"), ...["text-embedding-3-large", "gpt-image-2", "gpt-live-1", "gpt-realtime-2", "gpt-audio-1.5",
      "gpt-4o-transcribe", "tts-1-hd", "whisper-1", "omni-moderation-latest", "babbage-002", "davinci-002", "gpt-3.5-turbo-instruct", "sora-2", "dall-e-3", "gpt-5.4-mini-tts"].map((id) => gpt(id, "2026-12-15"))] }));
  expect(companies.asked.map(({ origin, path, headers }) => [origin, path, headers.authorization])).toEqual([["https://api.openai.com", "/v1/models", `Bearer ${key}`]]);
  expect(ids(data)).toEqual(["gpt-6.4-astra-preview", "gpt-6.1-astra", "gpt-6.3-astra", "gpt-6.2-sol", "gpt-4o"]);
  expect(data.models[2]).toEqual({ id: "gpt-6.3-astra", name: "gpt-6.3-astra", pictures: null, maxOutput: null, ends: null, reads: 1_050_000,
    cost: { reads: 8, writes: 40, longAnswer: 5.6, more: "long", asOf: "2026-12-25", source: "https://developers.openai.com/api/docs/models/gpt-6.3-astra" } });
  expect(ends(data)).toEqual({ "gpt-6.1-astra": "2027-02-01", "gpt-4o": "2027-01-14" });
  expect(data.suggested).toBe("gpt-6.3-astra");
});

test("Google: the next page is asked with its token, and only models that answer a chat are offered", async () => {
  const gemini = (name: string, methods: string[] = ["generateContent", "countTokens"]) => ({ name: `models/${name}`, displayName: name.toUpperCase(), inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: methods });
  const data = await list("gemini", ({ path }) => path.includes("pageToken")
    ? { models: [gemini("gemini-4-carbon"), gemini("gemini-3-carbon"), gemini("gemini-embedding-001", ["embedContent"])] }
    : { models: [gemini("gemini-4.5-carbon-preview"), gemini("gemini-3.8-flash"), gemini("gemini-4-flash-image"), gemini("gemini-3.8-flash-tts"), gemini("gemini-4-flash-live"), gemini("nano-banana-3"),
      gemini("gemini-robotics-2"), gemini("deep-research-pro"), gemini("veo-4", ["predictLongRunning"])], nextPageToken: "a/b+c=" });
  expect(companies.asked.map(({ origin, path }) => origin + path)).toEqual(["https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&pageToken=a%2Fb%2Bc%3D"]);
  for (const { headers, path } of companies.asked) { expect(headers["x-goog-api-key"]).toBe(key); expect(path).not.toContain(key); }
  expect(ids(data)).toEqual(["gemini-4.5-carbon-preview", "gemini-4-carbon", "gemini-3.8-flash", "gemini-3-carbon"]);
  expect(data.models[1]).toEqual({ id: "gemini-4-carbon", name: "GEMINI-4-CARBON", pictures: null, maxOutput: 65536, ends: null, reads: 1_048_576,
    cost: { reads: 4, writes: 20, longAnswer: 2.8, more: null, asOf: "2026-12-25", source: "https://aistudio.google.com/docs/pricing#gemini-4-carbon" } });
  expect(data.suggested).toBe("gemini-4-carbon");
});

test.each<[AiCompanyId, string, object, string[], string, object]>([
  ["deepseek", "https://api.deepseek.com/models", { object: "list", data: [
    { id: "deepseek-flash", object: "model", name: "DeepSeek-V4.1-Flash", max_output_tokens: 393216, input_modalities: ["text", "image"], output_modalities: ["text"] },
    { id: "deepseek-v4-pro", object: "model", name: "DeepSeek-V4-Pro", max_output_tokens: 393216, input_modalities: ["text"], output_modalities: ["text"] }, { id: "deepseek-v3-pro", object: "model" }] },
    ["deepseek-v4-pro", "deepseek-v3-pro", "deepseek-flash"], "deepseek-v4-pro", { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", pictures: false, maxOutput: 393216, reads: 1_000_000, ends: null, cost: expect.objectContaining({ more: "busy" }) }],
  ["groq", "https://api.groq.com/openai/v1/models", { object: "list", data: [
    { id: "llama-3.3-70b-versatile", created: day("2024-12-06"), active: true }, { id: "openai/gpt-oss-120b", created: day("2025-08-05"), active: true }, { id: "old-model", created: 1, active: false },
    ...["whisper-large-v3", "meta-llama/llama-prompt-guard-2-22m", "openai/gpt-oss-safeguard-20b", "canopylabs/orpheus-v1-english"].map((id) => ({ id, created: day("2026-01-01"), active: true }))] },
    ["openai/gpt-oss-120b", "llama-3.3-70b-versatile"], "openai/gpt-oss-120b", { id: "openai/gpt-oss-120b", name: "openai/gpt-oss-120b", pictures: null, maxOutput: null, ...plain }],
  ["mistral", "https://api.mistral.ai/v1/models", { object: "list", data: [
    { id: "mistral-large-4-0", name: "Mistral Large 4", released_at: "2026-10-01", deprecation: null, capabilities: { completion_chat: true, vision: true } },
    { id: "mistral-large-2", name: "Mistral Large 2", released_at: "2026-11-01", deprecation: "2027-01-01T00:00:00Z", capabilities: { completion_chat: true, vision: false } },
    { id: "mistral-large-latest", released_at: "2026-12-01", deprecation: null, capabilities: { completion_chat: true, vision: true } },
    { id: "mistral-embed", capabilities: { completion_chat: false } }, { id: "voxtral-mini", capabilities: { completion_chat: false, audio: true } }] },
    ["mistral-large-latest", "mistral-large-2", "mistral-large-4-0"], "mistral-large-4-0", { id: "mistral-large-latest", name: "mistral-large-latest", pictures: true, maxOutput: null, ...plain }],
  ["xai", "https://api.grok.com/v1/language-models", { models: [
    { id: "grok-4.20-0309", created: day("2026-03-09"), input_modalities: ["text"], output_modalities: ["text"] },
    { id: "grok-4.7", created: day("2026-11-20"), input_modalities: ["text", "image"], output_modalities: ["text"] },
    { id: "grok-imagine", created: day("2026-12-01"), input_modalities: ["text"], output_modalities: ["image"] }] },
    ["grok-4.7", "grok-4.20-0309"], "grok-4.7", { id: "grok-4.7", name: "grok-4.7", pictures: true, maxOutput: null, ...plain }]
])("%s: its own address, the models that can chat, and the newest strong one", async (provider, address, answer, offered, suggested, first) => {
  const data = await list(provider, () => answer);
  expect(companies.asked.map(({ origin, path, headers }) => [origin + path, headers.authorization])).toEqual([[address, `Bearer ${key}`]]);
  expect(ids(data)).toEqual(offered);
  expect(data.models[0]).toEqual(first);
  expect([data.suggested, data.complete]).toEqual([suggested, true]);
  expect(ends(data)).toEqual(provider === "mistral" ? { "mistral-large-2": "2027-01-01" } : {});
});

test("OpenRouter: pages are counted by AMC, and the address the answer offers for the next one is not followed", async () => {
  const model = (id: string, created: string, more: object = {}) => ({ id, name: `Name of ${id}`, created: day(created), expiration_date: null, context_length: 200000,
    architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] }, top_provider: { max_completion_tokens: 128000 }, ...more });
  const data = await list("openrouter", ({ path }) => path.includes("offset=")
    ? { data: [model("google/gemini-4-carbon", "2026-12-01")], links: { next: null }, total_count: 5 }
    : { data: [model("anthropic/claude-opus-5.6", "2026-10-01"), model("anthropic/claude-opus-5.5", "2026-11-01", { expiration_date: "2027-01-01" }), model("some/model:free", "2026-12-05"),
      model("draw/pictures", "2026-12-09", { architecture: { input_modalities: ["text"], output_modalities: ["image"] } })], links: { next: "https://example.org/api/v1/models?offset=4" }, total_count: 5 });
  expect(companies.asked.map(({ origin, path }) => origin + path)).toEqual(["https://openrouter.ai/api/v1/models?limit=200&output_modalities=text",
    "https://openrouter.ai/api/v1/models?limit=200&output_modalities=text&offset=4"]);
  expect(ids(data)).toEqual(["some/model:free", "google/gemini-4-carbon", "anthropic/claude-opus-5.5", "anthropic/claude-opus-5.6"]);
  expect(data.models[3]).toEqual({ id: "anthropic/claude-opus-5.6", name: "Name of anthropic/claude-opus-5.6", pictures: true, maxOutput: 128000, ...plain, reads: 200_000 });
  expect(ends(data)).toEqual({ "anthropic/claude-opus-5.5": "2027-01-01" });
  expect(data.suggested).toBe("anthropic/claude-opus-5.6");
});

test("a model server on this computer needs no key, says which model runs elsewhere, and suggests one that can chat and runs here", async () => {
  const f = a4Workspace({ solo: true });
  // Ollama's own words (docs.ollama.com/api/tags): both remote fields are there "if the model is remote", `format` names the file on this disk.
  companies.answer = ({ path }) => ({ body: path === "/api/tags" ? { models: [{ name: "nomic-embed-text:latest", details: { format: "gguf" } }, { name: "big:671b", remote_host: "https://ollama.com", details: { format: "gguf" } },
    { name: "other:120b", remote_model: "gpt-oss:120b" }, { name: "my-cloud-notes:latest", details: { format: "gguf" } }, { name: "unsaid:latest", details: { format: "" } }] }
    : { data: [{ id: "text-embedding-nomic-embed-text-v1.5" }, { id: "qwen3-4b" }, { id: "gemma-4" }] } });
  const model = (id: string, leaves: boolean | null, pictures: false | null) => ({ id, name: id, pictures, maxOutput: null, ...plain, leaves });
  expect((await models(f, "ollama")).body.data).toEqual({ models: [model("big:671b", true, null), model("other:120b", true, null), model("my-cloud-notes:latest", false, null),
    model("unsaid:latest", null, null)], suggested: "my-cloud-notes:latest", complete: true });
  expect((await models(f, "lmstudio")).body.data).toEqual({ models: [model("qwen3-4b", null, null), model("gemma-4", null, null)], suggested: "qwen3-4b", complete: true });
  await models(f, "vllm"); await models(f, "llamacpp");
  expect(companies.asked.map(({ origin, path }) => origin + path)).toEqual(["http://127.0.0.1:11434/api/tags", ...Array(2).fill("http://127.0.0.1:11434/api/show"), "http://127.0.0.1:1234/v1/models", "http://127.0.0.1:1234/api/v1/models", "http://127.0.0.1:8000/v1/models", "http://127.0.0.1:9931/v1/models"]);
  for (const { headers } of companies.asked) expect([headers.authorization, headers["x-api-key"]]).toEqual([undefined, undefined]);
  companies.answer = () => "offline";
  const down = await models(f, "lmstudio");
  expect(refusal(down)).toEqual([409, "A4_MODELS_UNAVAILABLE"]);
  expect(down.body.error).toBe("A4_MODELS_UNAVAILABLE: LM Studio does not answer on this computer at http://127.0.0.1:1234. Start it and try again, or type the name of the model.");
});

test("a list AMC could not read to the end says so, and never loops", async () => {
  const page = ({ path }: Asked) => { const from = Number(/after_id=m-(\d+)/.exec(path)?.[1] ?? 0); return { data: [{ id: `m-${from + 1}` }], has_more: true, last_id: `m-${from + 1}` }; };
  const long = await list("anthropic", page);
  expect([ids(long).length, long.complete, long.suggested]).toEqual([10, false, null]);
  expect(companies.asked).toHaveLength(10);
  companies.answer = (asked) => asked.path.includes("after_id") ? { status: 500 } : { body: page(asked) };
  const reply = await models(a4Workspace({ solo: true }), "anthropic");
  expect(reply.body.data).toMatchObject({ models: [{ id: "m-1" }], complete: false });
});

test("names AMC's chats would not take, and any text that repeats the key, are not shown", async () => {
  const data = await list("anthropic", () => ({ data: [{ id: "good-1", display_name: `Hello ${key}` }, { id: "good-2", display_name: "Turned \u202e around" }, { id: `m-${key}` }, { id: "two words" },
    { id: "http://example.org" }, { id: "../up" }, { id: 7 }, {}, { id: "good-1" }], has_more: false }));
  expect(data).toEqual({ models: ["good-1", "good-2"].map((id) => ({ id, name: id, pictures: null, maxOutput: null, ...plain })), suggested: null, complete: true });
});

test("without a list the person learns why and what to do", async () => {
  const f = a4Workspace({ solo: true }), said = async (provider: AiCompanyId) => { const reply = await models(f, provider); return [reply.status, reply.body.error]; };
  expect(await said("openai")).toEqual([409, "A4_KEY_MISSING: No key from OpenAI is saved yet. Paste one first."]);
  for (const { id } of AI_COMPANIES) vi.stubEnv(companyKeyName(id), key);
  const g = a4Workspace({ solo: true }), told = async (provider: AiCompanyId) => { const reply = await models(g, provider); return [reply.status, reply.body.error]; };
  expect(await told("together")).toEqual([409, "A4_MODELS_UNAVAILABLE: AMC has no list of models for Together. Type the name of the model as Together writes it."]);
  expect(companies.asked).toEqual([]);
  const refused = (name: string) => [422, `A4_KEY_REFUSED: ${name} did not accept this key. Copy it again from your ${name} account, or make a new one.`];
  expect(await told("openai")).toEqual(refused("OpenAI")); // the stand-in answers 401
  companies.answer = () => ({ status: 400, body: { error: { details: [{ reason: "API_KEY_INVALID" }] } } }); // what Google and xAI answer to a wrong key
  expect([await told("gemini"), await told("xai")]).toEqual([refused("Google"), refused("xAI")]);
  expect((await told("groq"))[0]).toBe(409);
  const unread = [409, "A4_MODELS_UNAVAILABLE: AMC could not read the list of models from Groq. Try again in a few minutes, or type the name of the model."];
  for (const answer of ["offline", { status: 500 }, { status: 302 }, { text: "<html>" }, { body: { data: "none" } }, { text: `"${"x".repeat(1_100_000)}"` }] as const) {
    companies.answer = () => answer;
    expect(await told("groq")).toEqual(unread);
  }
  companies.answer = () => ({ body: { data: [{ id: "whisper-large-v3" }] } });
  expect(await told("groq")).toEqual([409, "A4_MODELS_UNAVAILABLE: Groq lists no model that can chat. Check your Groq account, or type the name of the model."]);
  const asked = companies.asked.length;
  await activateKillSwitch({ workspace: g.workspace, issuedBy: g.owner.userId, scope: { kind: "provider", id: "groq" }, mode: "stop_all", reason: "list test fixture", incidentId: "list-1" });
  expect(await told("groq")).toEqual([403, "KILL_SWITCH_ACTIVE: An emergency stop (kill switch) is on in this workspace, so nothing was sent to Groq."]);
  expect(companies.asked).toHaveLength(asked);
});

test("a Gemini list limits one answer to a quarter of the input window", async () => {
  const id = "gemini-9-flash";
  const data = await list("gemini", () => ({ models: [{ name: "models/" + id, inputTokenLimit: 24000, outputTokenLimit: 12000, supportedGenerationMethods: ["generateContent"] }] }));
  expect(data.models).toMatchObject([{ id, reads: 24000, maxOutput: 12000 }]);
  expect(chatMaxTokens("gemini", id)).toBe(6000);
});

test("a company can announce a model end without a readable day", async () => {
  const data = await list("openai", () => ({ data: [{ id: "gpt-8-preview", shutdown_date: "later" }] }));
  expect(ends(data)).toEqual({ "gpt-8-preview": true });
});

test("Ollama reports picture support once per local model including an unknown answer", async () => {
  const f = a4Workspace({ solo: true });
  companies.answer = ({ path, body }) => ({ body: path === "/api/tags" ? { models: [
    { name: "visual", details: { format: "gguf" } }, { name: "silent", details: { format: "gguf" } }, { name: "away", remote_model: "remote" }
  ] } : body.includes("visual") ? { capabilities: ["vision"] } : {} });
  for (let i = 0; i < 2; i++) expect((await models(f, "ollama")).status).toBe(200);
  const requests = companies.asked.filter(one => one.path === "/api/show");
  expect(requests).toHaveLength(2);
  expect(requests.every(one => !one.body.includes("away"))).toBe(true);
  expect(abilitiesOf("ollama", "visual")).toMatchObject({ pictures: true, levels: null });
  expect(abilitiesOf("ollama", "silent")?.pictures).toBeNull();
});

test("LM Studio can report picture support after an earlier version had no answer", async () => {
  const f = a4Workspace({ solo: true });
  let fresh = false;
  companies.answer = ({ path }) => path === "/v1/models" ? { body: { data: [{ id: "local-vision" }] } }
    : fresh ? { body: { models: [{ key: "local-vision", capabilities: { vision: true } }] } } : { status: 404 };
  expect((await models(f, "lmstudio")).body.data).toMatchObject({ models: [{ pictures: null }] });
  fresh = true;
  expect((await models(f, "lmstudio")).body.data).toMatchObject({ models: [{ pictures: true }] });
  expect(companies.asked.filter(one => one.path === "/api/v1/models")).toHaveLength(2);
});

test("only a local address gets the question about the size of an Ollama model", async () => {
  const { workspace } = a4Workspace({ solo: true });
  for (const address of ["https://elsewhere.example", "http://127.0.0.1:51247/?extra", "http://127.0.0.1:51247/"]) {
    await learnLocalModel(workspace, "ollama", "small", address);
  }
  expect(companies.asked.map(({ origin, path }) => origin + path)).toEqual(["http://127.0.0.1:51247/api/show"]);
});

test("each program on this computer says how much of a chat it holds, and AMC asks Ollama for that much", async () => {
  const f = a4Workspace({ solo: true });
  companies.answer = ({ path }) => ({ body: path === "/api/tags" ? { models: [{ name: "short", details: { format: "gguf" } }] }
    : path === "/api/show" ? { model_info: { "general.architecture": "made-up", "made-up.context_length": 9000 } }
    : path === "/api/v1/models" ? { models: [{ key: "loaded", loaded_instances: [{ config: { context_length: 4096 } }] }] }
    : { data: [{ id: "loaded", max_model_len: 9000 }] } });
  for (const provider of ["ollama", "lmstudio", "vllm"]) expect((await models(f, provider)).status).toBe(200);
  expect([abilitiesOf("ollama", "short")?.reads, abilitiesOf("lmstudio", "loaded")?.reads, abilitiesOf("vllm", "loaded")?.reads]).toEqual([9000, 4096, 9000]);
  expect(paramsFor("ollama", 500, { model: "short" })).toMatchObject({ options: { num_ctx: 9000 } });
  expect(paramsFor("ollama", 500, { model: "short", contextWindow: "32000" })).toMatchObject({ options: { num_ctx: 32_000 } });
  expect(paramsFor("ollama", 500, { model: "nobody-asked" }).options).toEqual({ num_predict: 500 });
  expect(littleRoom("lmstudio", "loaded")).toContain("4,096 tokens");
  expect([littleRoom("ollama", "short"), littleRoom("vllm", "loaded"), littleRoom("lmstudio", "nobody-asked")]).toEqual([null, null, null]);
});

test("Ollama holds more on a computer with more memory, never more than the model can, and a number in the model's own file counts", () => {
  const says = (most: number, more = {}) => ({ model_info: { "general.architecture": "made-up", "made-up.context_length": most }, ...more });
  expect([4, 8, 16, 36, 128].map((gigabytes) => ollamaHolds(says(131_072), gigabytes))).toEqual([8192, 8192, 16_384, 36_864, 65_536]);
  expect(ollamaHolds(says(4096), 64)).toBe(4096);
  expect(ollamaHolds(says(131_072, { parameters: "temperature 0.7\nnum_ctx                        24000\nstop \"x\"" }), 64)).toBe(24_000);
  expect(ollamaHolds(says(131_072, { parameters: "num_ctx 2048" }), 16)).toBe(16_384);
  expect(ollamaHolds(says(131_072, { remote_model: "made-up:120b" }), 16)).toBe(131_072);
  expect(ollamaHolds({}, 64)).toBeNull();
});

test("one list asks about at most 32 models and can retry a busy program", async () => {
  const f = a4Workspace({ solo: true });
  companies.answer = ({ path }) => path === "/api/tags" ? { body: { models: Array.from({ length: 34 }, (_, i) => ({ name: "test-local-" + i })) } } : { status: 503 };
  expect((await models(f, "ollama")).status).toBe(200);
  expect(companies.asked.filter(one => one.path === "/api/show")).toHaveLength(32);
  expect(abilitiesOf("ollama", "test-local-0")).toBeNull();
});

test("local program discovery separates an empty list from an unavailable program", async () => {
  const f = a4Workspace({ solo: true });
  companies.answer = ({ path, origin }) => path === "/api/tags" ? { body: { models: [{ name: "local-chat" }] } }
    : origin.endsWith(":1234") ? { body: { data: [] } } : "offline";
  const path = "/api/v1/a4/connections/keys", input = { action: "programs" };
  const reply = await a4(f.workspace, f.owner, "POST", path, input, { local: true });
  expect(reply.body.data?.programs).toEqual(expect.arrayContaining([
    expect.objectContaining({ provider: "ollama", models: [expect.objectContaining({ id: "local-chat" })] }),
    expect.objectContaining({ provider: "lmstudio", models: [] }),
    expect.objectContaining({ provider: "vllm", models: null })
  ]));
  expect(companies.asked).toHaveLength(4);
  expect((await a4(f.workspace, f.owner, "POST", path, input, { local: false })).status).toBe(403);
  expect(companies.asked).toHaveLength(4);
});
