/**
 * How each AI company publishes its list of models, which of those models can hold a chat, and which one AMC suggests.
 * Nothing here asks a company; companyRequest.ts does. The forms were read in the public documentation on 2026-12-23:
 * Anthropic platform.claude.com/docs/en/api/models/list; OpenAI developers.openai.com/api/reference/resources/models;
 * Google aistudio.google.com/api-reference/models/list-models; DeepSeek api-docs.deepseek.com/api/list-models;
 * Groq console.groq.com/docs/api-reference; Mistral docs.mistral.ai/api/endpoint/models;
 * OpenRouter openrouter.ai/docs/api/api-reference/models/get-models and .../docs/api/reference/limits (its key check);
 * xAI docs.grok.com/developers/rest-api-reference/inference/models; Ollama docs.ollama.com/api/tags.
 */
import { totalmem } from "node:os";
import { z } from "zod";
import { endsOf, MAX_LOCAL_WINDOW, rememberEnds, ROOM_FOR_A_CHAT, type ModelAbilities } from "./modelAbilities.js";
import { EFFORT_LEVELS } from "./reasoningParams.js";

type Row = Readonly<Record<string, unknown>>;
type Query = Readonly<Record<string, string>>;

/** One model as its company describes it; null where the company says nothing. */
export interface CompanyModel {
  readonly id: string;
  readonly name: string;
  /** Whether it looks at pictures. */
  readonly pictures: boolean | null;
  readonly maxOutput: number | null;
  /** How many tokens it reads at once. */
  readonly reads: number | null;
  /** The day on which its company switches it off, true when the company names no day; null: no end is announced. */
  readonly ends: string | true | null;
  /** Only for a model server on this computer: true when it says that the model runs elsewhere, null when it does not say. */
  readonly leaves?: boolean | null;
}

interface Facts {
  readonly name: string | null;
  readonly pictures: boolean | null;
  readonly maxOutput: number | null;
  readonly reads: number | null;
  readonly ends: string | true | null;
  /** How hard it can think, and whether it can answer without thinking. */
  readonly levels: ModelAbilities["levels"];
  readonly stops: boolean | null;
  /** The level it takes when nobody chooses. */
  readonly usual: ModelAbilities["usual"];
  readonly leaves: boolean | null;
  /** The higher, the newer: the day it came out, or the number in its name where the company gives no day. */
  readonly rank: number;
  /** False when the company's own facts say that it does not answer in text. */
  readonly chats: boolean;
  /** Stays in the list and is never suggested, like one with an end: it runs on another computer than the list says. */
  readonly passing: boolean;
  /** What `strongest` is matched with when it is not the model's own name. */
  readonly line: string | null;
}

export interface CompanyList {
  /** What `amc models list --protocol` takes for it, the usual one first; none for a model server on this computer. */
  readonly protocols: readonly string[];
  /** After the company's web address. The key check of a company whose list is open to everybody has its own path. */
  readonly path: string;
  readonly checkPath?: string;
  /** Asked on every page. */
  readonly query: Query;
  readonly headers: (key: string) => Readonly<Record<string, string>>;
  readonly rows: "data" | "models";
  /** The model's name in the row, when it is not `id`. */
  readonly idOf?: (row: Row) => unknown;
  /** What to ask for the next page; null on the last one. `seen` counts the rows of all pages so far. */
  readonly next: (answer: Row, seen: number) => Query | null;
  readonly facts: (row: Row) => Partial<Facts>;
  /** AMC suggests the newest model of the first line that the list holds. No line in the list: no suggestion. */
  readonly strongest: readonly RegExp[];
}

const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const at = (row: Row, ...keys: string[]): unknown => keys.reduce<unknown>((value, key) => isRow(value) ? value[key] : undefined, row);
const text = (value: unknown): string | null => typeof value === "string" && value.trim() !== "" ? value.trim() : null;
const count = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
const localSize = (value: unknown): number | null => typeof value === "number" && value <= MAX_LOCAL_WINDOW ? count(value) : null;
const flag = (value: unknown): boolean | null => typeof value === "boolean" ? value : null;
const has = (value: unknown, word: string): boolean | null => Array.isArray(value) ? value.includes(word) : null;
const day = (value: unknown): number => { const ms = Date.parse(text(value) ?? ""); return Number.isNaN(ms) ? 0 : Math.floor(ms / 1000); };
/** The day an end is announced for. A company that writes something else than a day still announced an end. */
const endOn = (value: unknown): string | true | null => {
  if (text(value) === null) return null;
  const at = day(value);
  return at === 0 ? true : new Date(at * 1000).toISOString().slice(0, 10);
};
const numberIn = (name: unknown): number => Number(/\d+(?:\.\d+)?/.exec(text(name) ?? "")?.[0] ?? 0);

const bearer = (key: string): Record<string, string> => ({ authorization: `Bearer ${key}` });
/** `capabilities.effort` of Anthropic: one entry with `supported` for each level, and null where a model has no such level. */
const claudeEffort = (row: Row): ModelAbilities["levels"] => {
  const effort = at(row, "capabilities", "effort");
  if (!isRow(effort) || flag(effort.supported) === null) return null;
  return effort.supported === true ? EFFORT_LEVELS.filter((level) => at(effort, level, "supported") === true) : [];
};
/** The words of a list for levels. "none" means that the model can stop. A word that AMC does not know is left out. */
const levelsIn = (value: unknown): Pick<ModelAbilities, "levels" | "stops"> => Array.isArray(value)
  ? { levels: EFFORT_LEVELS.filter((level) => level !== "off" && value.includes(level)), stops: value.includes("none") } : { levels: null, stops: null };
const usualIn = (value: unknown): ModelAbilities["usual"] => value === "none" ? "off" : EFFORT_LEVELS.find((level) => level !== "off" && level === value) ?? null;
/** OpenRouter: `supported_efforts` null means every level, and no such field means none. "none" is refused for a `mandatory` one. */
const openRouterEffort = (row: Row): Pick<ModelAbilities, "levels" | "stops" | "usual"> => {
  const thinks = row.reasoning;
  if (!isRow(thinks)) return { levels: has(row.supported_parameters, "reasoning") === false ? [] : null, stops: null, usual: null };
  const { levels } = thinks.supported_efforts === null ? { levels: EFFORT_LEVELS.filter((level) => level !== "off") } : levelsIn(thinks.supported_efforts ?? []);
  return { levels, stops: thinks.mandatory === true ? false : flag(thinks.mandatory) === false, usual: thinks.default_enabled === false ? "off" : usualIn(thinks.default_effort) };
};
/** `has_more` with the last row's name, under the parameter the company calls it by; null: its list has one page. */
const after = (parameter: string | null) => (answer: Row): Query | null => {
  if (answer.has_more !== true) return null;
  const last = text(answer.last_id);
  if (last === null || parameter === null) throw new Error("the list says there is more, but not where");
  return { [parameter]: last };
};
const onePage = after(null);

const chatDialect = ["openai-chat-completions"];
const openAiLike = { protocols: [], path: "/v1/models", query: {}, headers: bearer, rows: "data", next: onePage, facts: () => ({ leaves: null }), strongest: [/^/] } as const;
/**
 * Where a model of Ollama runs, by its own page about the list: `remote_model` and `remote_host` are there "if the model is
 * remote", and `format` names the kind of file on this disk. A name with "cloud" in it says nothing.
 */
const ollamaFacts = (row: Row): Partial<Facts> => {
  if (text(row.remote_model) !== null || text(row.remote_host) !== null) return { leaves: true, passing: true };
  return { leaves: text(at(row, "details", "format")) === null ? null : false };
};
/** Model servers on this computer: the first model that can chat is suggested, because the person put it there. */
const LOCAL_LISTS: Readonly<Record<string, CompanyList>> = {
  ollama: { ...openAiLike, path: "/api/tags", rows: "models", idOf: (row) => row.name, facts: ollamaFacts },
  lmstudio: openAiLike, vllm: { ...openAiLike, facts: (row) => ({ leaves: null, reads: localSize(row.max_model_len) }) }, llamacpp: openAiLike
};

const COMPANY_LISTS: Readonly<Record<string, CompanyList>> = {
  anthropic: { protocols: ["anthropic-messages"], path: "/v1/models", query: { limit: "1000" }, rows: "data", next: after("after_id"),
    headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
    facts: (row) => ({ name: text(row.display_name), rank: day(row.created_at), maxOutput: count(row.max_tokens),
      pictures: flag(at(row, "capabilities", "image_input", "supported")), ends: (text(row.lifecycle) ?? "active") !== "active" ? true : null, line: text(row.line),
      levels: claudeEffort(row), stops: flag(at(row, "capabilities", "thinking", "types", "disabled", "supported")) }),
    strongest: [/^opus$/, /^sonnet$/] },
  openai: { protocols: [...chatDialect, "openai-responses"], path: "/v1/models", query: {}, headers: bearer, rows: "data", next: after("after"),
    facts: (row) => ({ rank: count(row.created) ?? 0, ends: endOn(row.shutdown_date),
      chats: !/babbage|davinci|instruct|computer-use|deep-research/.test(text(row.id) ?? "") }),
    strongest: [/^gpt-\d+(?:\.\d+)?-astra$/, /^gpt-\d+(?:\.\d+)?-sol$/, /^gpt-\d+(?:\.\d+)?$/] },
  gemini: { protocols: ["gemini-generate-content"], path: "/v1beta/models", query: { pageSize: "1000" }, rows: "models", headers: (key) => ({ "x-goog-api-key": key }),
    idOf: (row) => text(row.name)?.replace(/^models\//, ""),
    next: (answer) => { const token = text(answer.nextPageToken); return token === null ? null : { pageToken: token }; },
    facts: (row) => ({ name: text(row.displayName), rank: numberIn(row.name), maxOutput: count(row.outputTokenLimit), reads: count(row.inputTokenLimit),
      chats: has(row.supportedGenerationMethods, "generateContent") !== false
        && !/nano-banana|omni|genie|robotics|computer-use|deep-research|antigravity|decision/.test(text(row.name) ?? "") }),
    strongest: [/^gemini-\d+(?:\.\d+)?-carbon$/, /^gemini-\d+(?:\.\d+)?-neon$/, /^gemini-\d+(?:\.\d+)?-flash$/] },
  deepseek: { protocols: ["deepseek-chat-completions"], path: "/models", query: {}, headers: bearer, rows: "data", next: onePage,
    facts: (row) => ({ name: text(row.name), rank: numberIn(row.id), maxOutput: count(row.max_output_tokens), pictures: has(row.input_modalities, "image"),
      chats: has(row.output_modalities, "text") !== false, levels: levelsIn(at(row, "effort", "supported_levels")).levels, usual: usualIn(at(row, "effort", "default_level")) }),
    strongest: [/^deepseek-v\d+(?:\.\d+)?-pro$/, /^deepseek-(?:v\d+(?:\.\d+)?-)?flash$/] },
  groq: { protocols: chatDialect, path: "/openai/v1/models", query: {}, headers: bearer, rows: "data", next: onePage,
    facts: (row) => ({ rank: count(row.created) ?? 0, chats: row.active !== false }),
    strongest: [/^openai\/gpt-oss-120b$/, /^llama-\d+(?:\.\d+)?-70b-versatile$/] },
  mistral: { protocols: chatDialect, path: "/v1/models", query: {}, headers: bearer, rows: "data", next: onePage,
    facts: (row) => ({ name: text(row.name), rank: day(row.released_at), pictures: flag(at(row, "capabilities", "vision")),
      chats: at(row, "capabilities", "completion_chat") !== false, ends: endOn(row.deprecation) ?? (row.archived === true ? true : null) }),
    strongest: [/^mistral-large-\d/, /^mistral-medium-\d/] },
  xai: { protocols: chatDialect, path: "/v1/language-models", query: {}, headers: bearer, rows: "models", next: onePage,
    facts: (row) => ({ rank: count(row.created) ?? 0, pictures: has(row.input_modalities, "image"), chats: has(row.output_modalities, "text") !== false,
      ...levelsIn(at(row, "capabilities", "reasoning_effort")), usual: usualIn(at(row, "capabilities", "default_reasoning_effort")) }),
    strongest: [/^grok-\d+(?:\.\d+)?$/] },
  openrouter: { protocols: chatDialect, path: "/api/v1/models", checkPath: "/api/v1/key", query: { limit: "200", output_modalities: "text" }, headers: bearer, rows: "data",
    // The next page is counted here. The address the answer offers for it is not followed: AMC asks fixed addresses only.
    next: (answer, seen) => text(at(answer, "links", "next")) === null ? null : { offset: String(seen) },
    facts: (row) => ({ name: text(row.name), rank: count(row.created) ?? 0, maxOutput: count(at(row, "top_provider", "max_completion_tokens")),
      pictures: has(at(row, "architecture", "input_modalities"), "image"), ends: endOn(row.expiration_date), reads: count(row.context_length), ...openRouterEffort(row),
      chats: has(at(row, "architecture", "input_modalities"), "text") !== false && has(at(row, "architecture", "output_modalities"), "text") !== false }),
    strongest: [/^anthropic\/claude-opus-\d+(?:\.\d+)?$/, /^openai\/gpt-\d+(?:\.\d+)?-astra$/, /^google\/gemini-\d+(?:\.\d+)?-carbon$/] }
};

const LISTS: ReadonlyMap<string, CompanyList> = new Map([...Object.entries(COMPANY_LISTS),
  ["openai-responses", { ...COMPANY_LISTS.openai!, protocols: ["openai-responses"] }], ...Object.entries(LOCAL_LISTS)]);

/** The end that a company named when AMC last read its list. Only a press reads a list, and what it said stays after a restart. */
export function keepEnds(providerId: string, models: readonly Pick<CompanyModel, "id" | "ends">[]): void {
  rememberEnds(providerId, models.flatMap(({ id, ends }) => ends === null ? [] : [[id, ends] as const]));
}
export function endOfModel(providerId: string, model: string): string | true | null {
  const ends = endsOf(providerId);
  return Object.hasOwn(ends, model) ? ends[model]! : null;
}

/** The list this company or local server publishes; null when AMC knows none (Together, Fireworks, Azure: the name is typed). */
export const companyListFor = (providerId: string): CompanyList | null => LISTS.get(providerId) ?? null;

export interface ListPage { readonly rows: readonly { readonly id: unknown; readonly row: Row }[]; readonly next: Query | null }

/** Reads one untrusted answer. It throws when the answer is no list; a model's name is checked by the caller. */
export function readListPage(list: CompanyList, answer: unknown, seen: number): ListPage {
  const body = z.record(z.string(), z.unknown()).parse(answer);
  const rows = z.array(z.record(z.string(), z.unknown())).max(5000).parse(body[list.rows]);
  return { rows: rows.map((row) => ({ id: list.idOf === undefined ? row.id : list.idOf(row), row })), next: list.next(body, seen + rows.length) };
}

/**
 * Words in the names of models that hold no chat in text, whatever their company says about them: search numbers,
 * speech, live sound, pictures, video, safety filters.
 */
const NO_CHAT = new RegExp("embed|minilm|whisper|moderation|transcri|(?:^|[-_./:])(?:bge|rerank(?:er)?|guard|safeguard|tts|stt|speech|audio|voice|"
  + "orpheus|realtime|live|dall-e|images?|imagen|imagine|video|sora|veo|lyria|ocr)(?:$|[-_./:])", "i");
const PREVIEW = /(?:^|[-_./:])(?:preview|exp|experimental|alpha|beta|free)(?:$|[-_./:\d])/i;

/** The models of a list that can chat, newest first, and the one AMC suggests: never a preview, never one that is about to end. */
export function chatModels(list: CompanyList, listed: readonly { readonly id: string; readonly row: Row }[]): { readonly models: readonly CompanyModel[]; readonly suggested: string | null;
  readonly abilities: readonly (ModelAbilities & { readonly id: string })[] } {
  const models = listed.map(({ id, row }) => ({ id, rank: 0, pictures: null, maxOutput: null, reads: null, ends: null, levels: null, stops: null, usual: null, chats: true, passing: false, line: null, ...list.facts(row) }))
    .filter((model) => model.chats && !NO_CHAT.test(model.id)).sort((left, right) => right.rank - left.rank);
  const settled = models.filter((model) => !model.passing && model.ends === null && !PREVIEW.test(model.id));
  const suggested = list.strongest.map((line) => settled.find((model) => line.test(model.line ?? model.id))).find((model) => model !== undefined);
  return { models: models.map(({ id, name, pictures, maxOutput, reads, ends, leaves }) => ({ id, name: name ?? id, pictures, maxOutput, reads, ends, leaves })), suggested: suggested?.id ?? null,
    abilities: models.map(({ id, levels, stops, usual, maxOutput, reads }) => ({ id, levels, stops, usual, longest: maxOutput, reads })) };
}

/** Nothing said about the thinking of a model. */
export const UNSAID = { levels: null, stops: null, usual: null, longest: null } as const;
/**
 * How much of a chat AMC asks Ollama to hold (`num_ctx` of each request). By itself Ollama holds 4,096 tokens on most
 * computers and drops the beginning of a longer chat without a word (docs.ollama.com/context-length, read 2026-12-29).
 * More takes more memory, so it is 1,024 tokens for each GB of it, from 8,192 to 65,536. A number in the model's own file
 * counts instead, and the person's own wins (`ai.memory-size`).
 * ponytail: goes by the memory of this computer, also for an Ollama on another one.
 */
export function ollamaHolds(answer: Row, gigabytes = totalmem() / 2 ** 30): number | null {
  const facts = answer.model_info, architecture = text(at(answer, "model_info", "general.architecture"));
  const most = isRow(facts) && architecture !== null ? localSize(facts[`${architecture}.context_length`]) : null;
  if (most === null || text(answer.remote_model) !== null || text(answer.remote_host) !== null) return most;
  const own = Number(/^\s*num_ctx\s+(\d+)\s*$/m.exec(text(answer.parameters) ?? "")?.[1] ?? 0);
  return Math.min(most, own >= ROOM_FOR_A_CHAT ? own : Math.min(65_536, Math.max(ROOM_FOR_A_CHAT, Math.round(gigabytes) * 1024)));
}

/**
 * What a model server on this computer says about one model: its thinking, whether it looks at pictures, and how much it
 * holds at once. Ollama: `POST /api/show`, `thinking` with `values` (yes, no or levels) and `default`, "vision" in
 * `capabilities`, and `model_info` (docs.ollama.com/api-reference/show-model-details). llama.cpp: `GET /props`,
 * `chat_template_caps`, `modalities` and `n_ctx` of the model that it holds (its server README). LM Studio:
 * `GET /api/v1/models`, beside each `key` its `capabilities.vision` and, once it is loaded, its `context_length`
 * (lmstudio.ai/docs/developer/rest/list). Read 2026-12-28 and 2026-12-29.
 */
export interface LocalAnswer {
  readonly path: string;
  /** The question for one model. Without it the program gives one answer for all. */
  readonly body?: (model: string) => Row;
  /** That one answer is only about the model that the program holds. */
  readonly holdsOne?: true;
  readonly says: (answer: Row, model: string) => ModelAbilities | null;
}
export const ONE_LOCAL_MODEL: Readonly<Record<string, LocalAnswer>> = {
  ollama: { path: "/api/show", body: (model) => ({ model }), says: (answer) => {
    const { thinking, capabilities } = answer, pictures = has(capabilities, "vision"), reads = ollamaHolds(answer);
    if (!isRow(thinking) || !Array.isArray(thinking.values)) return pictures === null && reads === null ? null : { ...UNSAID, pictures, reads };
    const { values } = thinking, { levels } = levelsIn(values), thinks = values.some((value) => value !== false);
    return { levels, stops: thinks && values.includes(false), usual: thinks ? thinking.default === false ? "off" : usualIn(thinking.default) : null, longest: null, pictures, reads };
  } },
  llamacpp: { path: "/props", holdsOne: true, says: (answer) => {
    const said = levelsIn(at(answer, "chat_template_caps", "reasoning_effort_levels")), pictures = flag(at(answer, "modalities", "vision"));
    const reads = localSize(at(answer, "default_generation_settings", "n_ctx"));
    return said.levels === null && pictures === null && reads === null ? null : { ...UNSAID, ...said, pictures, reads };
  } },
  lmstudio: { path: "/api/v1/models", says: ({ models }, model) => {
    const row = (Array.isArray(models) ? models : []).find((one) => at(one as Row, "key") === model) as Row, pictures = flag(at(row, "capabilities", "vision"));
    const loaded = at(row, "loaded_instances"), reads = localSize(at((Array.isArray(loaded) ? loaded[0] : undefined) as Row, "config", "context_length"));
    return pictures === null && reads === null ? null : { ...UNSAID, pictures, reads };
  } }
};
