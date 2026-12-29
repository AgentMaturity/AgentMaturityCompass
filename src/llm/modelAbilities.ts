/**
 * What an AI company's own list, or a model server on this computer, says about its models: the levels of thinking, the
 * longest answer, how much a model reads at once, and the day on which it ends.
 *
 * AMC asks for a list only after a person pressed something (./companyRequest.ts). What it said then stays in one small
 * file in the AMC home, so a new model works right on its first day, also after a restart. The file holds names of
 * models, levels, numbers, and which local ones look at pictures. It is not signed, because it decides only what AMC
 * offers: when it is missing or damaged, AMC goes by its own tables, and the company checks every request anyway.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { writeFileAtomic } from "../utils/fs.js";
import { EFFORT_LEVELS, type Effort } from "./reasoningParams.js";

export interface ModelAbilities {
  /** The levels that the model takes, without "off"; null where the company says nothing. */
  readonly levels: readonly Effort[] | null;
  /** Whether the model can answer without thinking; null where the company says nothing. */
  readonly stops: boolean | null;
  /** The level it takes when nobody chooses; null where the company says nothing. */
  readonly usual: Effort | null;
  /** How many tokens it reads at once, where the list of its company says it. */
  readonly reads?: number | null;
  /** The most tokens of one answer; null where the company says nothing. */
  readonly longest: number | null;
  /** Whether it looks at pictures, only from a program on this computer. A company says it in its list each time. */
  readonly pictures?: boolean | null;
}

const MAX_BYTES = 4_194_304, MAX_MODELS = 5000;
// A word that AMC does not know as a level is left out, and the rest of the row counts.
const levels = z.array(z.unknown()).transform(words => EFFORT_LEVELS.filter(level => level !== "off" && words.includes(level)));
const abilities = z.object({ levels: levels.nullable(), stops: z.boolean().nullable(), usual: z.enum(EFFORT_LEVELS).nullable().catch(null), longest: z.number().int().positive().nullable(), reads: z.number().int().positive().nullish(), pictures: z.boolean().nullable().optional() });
/** The day on which a company switches a model off; true when it names no day that AMC can read. */
const end = z.union([z.literal(true), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).catch(true);
type End = z.infer<typeof end>;
const fileSchema = z.object({ version: z.literal(1), companies: z.record(z.string(), z.record(z.string(), abilities)), ends: z.record(z.string(), z.record(z.string(), end)).default({}) });
type Kept = Pick<z.infer<typeof fileSchema>, "companies" | "ends">;
const NOTHING: Kept = { companies: {}, ends: {} };

const filePath = (): string => join(resolveAmcHome(), "state", "model-abilities.json");
/** Both ways to OpenAI reach the same models. */
const companyOf = (provider: string): string => provider === "openai-responses" ? "openai" : provider;

let last: { readonly path: string; readonly changed: number; readonly read: Kept } | null = null;

function kept(): Kept {
  const path = filePath();
  let changed: number;
  try {
    const { mtimeMs, size } = statSync(path);
    if (size > MAX_BYTES) return NOTHING;
    changed = mtimeMs;
  } catch { return NOTHING; } // no list was read yet
  if (last?.path === path && last.changed === changed) return last.read;
  let read = NOTHING;
  try { read = fileSchema.parse(JSON.parse(readFileSync(path, "utf8"))); } catch { /* damaged: AMC's own tables count */ }
  last = { path, changed, read };
  return read;
}
const companies = (): Kept["companies"] => kept().companies;

/** What the company said about this model when its list was last read, or null. */
export function abilitiesOf(provider: string, model: string): ModelAbilities | null {
  const all = companies(), company = companyOf(provider);
  const models = Object.hasOwn(all, company) ? all[company]! : {};
  return Object.hasOwn(models, model) ? models[model]! : null;
}

/** These programs end an answer where their memory ends. Everybody else refuses a question that does not fit beside the room for its answer. */
export const CUT_THE_ANSWER: readonly string[] = ["ollama", "lmstudio", "llamacpp"];
/** AMC's own words and tools take about 3,000 tokens, so a chat needs at least this much. In less, AMC would shorten it after every answer. */
export const ROOM_FOR_A_CHAT = 8192;
/** Upper bound of ai.memory-size, also for a cached answer from a model server. */
export const MAX_LOCAL_WINDOW = 10_000_000;
export interface OllamaWindow {
  readonly model?: string | undefined;
  readonly contextWindow?: string | undefined;
  readonly compaction?: { readonly contextWindowTokens?: number | null | undefined } | undefined;
}

/** The size that this chat began with, else the one that the server reports: an older chat without a size forgets its beginning in silence otherwise. */
export function ollamaWindow(options: OllamaWindow): number {
  const chosen = options.contextWindow ?? options.compaction?.contextWindowTokens;
  if (chosen !== undefined && chosen !== null) return Number(chosen);
  const reads = abilitiesOf("ollama", options.model ?? "")?.reads ?? 0;
  return reads <= MAX_LOCAL_WINDOW ? reads : 0;
}

const MORE_ROOM: Readonly<Record<string, string>> = {
  ollama: "Choose a model that can hold more.",
  lmstudio: "In LM Studio, load the model again with a context length of 16384 or more.",
  vllm: "Start vLLM again with --max-model-len 16384 or more.",
  llamacpp: "Start llama-server again with --ctx-size 16384 or more."
};
/** What a person reads when a program on this computer holds too little of a chat; null when it holds enough or does not say. */
export function littleRoom(provider: string, model: string): string | null {
  const reads = Object.hasOwn(MORE_ROOM, provider) ? abilitiesOf(provider, model)?.reads ?? null : null;
  return reads === null || reads >= ROOM_FOR_A_CHAT ? null
    : `This AI holds only ${reads.toLocaleString("en-US")} tokens at once now, and AMC's own words and tools take about 3,000 of them. ${MORE_ROOM[provider]}`;
}

/** Keeps what a list said. The newest list replaces the one before of the same company. */
export function rememberAbilities(provider: string, listed: readonly (ModelAbilities & { readonly id: string })[]): void {
  const said = listed.filter(({ levels: named, stops, usual, longest, reads = null }) => [named, stops, usual, longest, reads].some(fact => fact !== null)).slice(0, MAX_MODELS);
  if (said.length > 0) write(provider, Object.fromEntries(said.map(({ id, levels: named, stops, usual, longest, reads }) => [id, { levels: named, stops, usual, longest, ...(reads && { reads }) }])));
}

/** Keeps what a model server on this computer said about some models, beside what it said about the others. */
export function rememberSome(provider: string, said: ReadonlyMap<string, ModelAbilities>): void {
  const news = [...said].filter(([id, one]) => !isDeepStrictEqual(abilitiesOf(provider, id), one));
  if (news.length === 0) return;
  const others = Object.entries(companies()[companyOf(provider)] ?? {}).filter(([id]) => !news.some(([name]) => name === id));
  write(provider, Object.fromEntries([...others, ...news].slice(-MAX_MODELS)));
}
export const rememberOne = (provider: string, model: string, said: ModelAbilities): void => rememberSome(provider, new Map([[model, said]]));

/** Every model of this company that ends, as its newest list says. */
export function endsOf(provider: string): Readonly<Record<string, End>> {
  const { ends } = kept(), company = companyOf(provider);
  return Object.hasOwn(ends, company) ? ends[company]! : {};
}

/** Keeps the ends that the newest list of this company names. One that it no longer names goes. */
export function rememberEnds(provider: string, ends: readonly (readonly [string, End])[]): void {
  const named = Object.fromEntries(ends.slice(0, MAX_MODELS));
  if (!isDeepStrictEqual(endsOf(provider), named)) save({ ...kept(), ends: { ...kept().ends, [companyOf(provider)]: named } });
}

const write = (provider: string, models: Readonly<Record<string, ModelAbilities>>): void => save({ ...kept(), companies: { ...companies(), [companyOf(provider)]: models } });

function save(next: { readonly companies: Readonly<Record<string, Readonly<Record<string, ModelAbilities>>>>; readonly ends: Kept["ends"] }): void {
  try { writeFileAtomic(filePath(), JSON.stringify({ version: 1, companies: next.companies, ends: next.ends }), 0o600); }
  catch { /* A home that takes no file: the list still opens, and AMC goes by its own tables. */ }
}
