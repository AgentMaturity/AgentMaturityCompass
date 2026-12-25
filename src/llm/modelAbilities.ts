/**
 * What an AI company's own list, or a model server on this computer, says about its models: the levels of thinking and the
 * longest answer.
 *
 * AMC asks for a list only after a person pressed something (./companyRequest.ts). What it said then stays in one small
 * file in the AMC home, so a new model works right on its first day, also after a restart. The file holds names of
 * models, levels and numbers. It is not signed, because it decides only what AMC offers: when it is missing or damaged,
 * AMC goes by its own tables, and the company checks every request anyway.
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
  /** The most tokens of one answer; null where the company says nothing. */
  readonly longest: number | null;
}

const MAX_BYTES = 4_194_304, MAX_MODELS = 5000;
// A word that AMC does not know as a level is left out, and the rest of the row counts.
const levels = z.array(z.unknown()).transform(words => EFFORT_LEVELS.filter(level => level !== "off" && words.includes(level)));
const abilities = z.object({ levels: levels.nullable(), stops: z.boolean().nullable(), usual: z.enum(EFFORT_LEVELS).nullable().catch(null), longest: z.number().int().positive().nullable() });
const fileSchema = z.object({ version: z.literal(1), companies: z.record(z.string(), z.record(z.string(), abilities)) });
type Companies = z.infer<typeof fileSchema>["companies"];

const filePath = (): string => join(resolveAmcHome(), "state", "model-abilities.json");
/** Both ways to OpenAI reach the same models. */
const companyOf = (provider: string): string => provider === "openai-responses" ? "openai" : provider;

let last: { readonly path: string; readonly changed: number; readonly companies: Companies } | null = null;

function companies(): Companies {
  const path = filePath();
  let changed: number;
  try {
    const { mtimeMs, size } = statSync(path);
    if (size > MAX_BYTES) return {};
    changed = mtimeMs;
  } catch { return {}; } // no list was read yet
  if (last?.path === path && last.changed === changed) return last.companies;
  let read: Companies = {};
  try { read = fileSchema.parse(JSON.parse(readFileSync(path, "utf8"))).companies; } catch { /* damaged: AMC's own tables count */ }
  last = { path, changed, companies: read };
  return read;
}

/** What the company said about this model when its list was last read, or null. */
export function abilitiesOf(provider: string, model: string): ModelAbilities | null {
  const all = companies(), company = companyOf(provider);
  const models = Object.hasOwn(all, company) ? all[company]! : {};
  return Object.hasOwn(models, model) ? models[model]! : null;
}

/** Keeps what a list said. The newest list replaces the one before of the same company. */
export function rememberAbilities(provider: string, listed: readonly (ModelAbilities & { readonly id: string })[]): void {
  const said = listed.filter(({ levels: named, stops, usual, longest }) => [named, stops, usual, longest].some(fact => fact !== null)).slice(0, MAX_MODELS);
  if (said.length > 0) write(provider, Object.fromEntries(said.map(({ id, levels: named, stops, usual, longest }) => [id, { levels: named, stops, usual, longest }])));
}

/** Keeps what a model server on this computer said about one model, beside what it said about the others. */
export function rememberOne(provider: string, model: string, said: ModelAbilities): void {
  if (isDeepStrictEqual(abilitiesOf(provider, model), said)) return;
  const others = Object.entries(companies()[companyOf(provider)] ?? {}).filter(([id]) => id !== model);
  write(provider, Object.fromEntries([...others.slice(1 - MAX_MODELS), [model, said]]));
}

function write(provider: string, models: Readonly<Record<string, ModelAbilities>>): void {
  try { writeFileAtomic(filePath(), JSON.stringify({ version: 1, companies: { ...companies(), [companyOf(provider)]: models } }), 0o600); }
  catch { /* A home that takes no file: the list still opens, and AMC goes by its own tables. */ }
}
