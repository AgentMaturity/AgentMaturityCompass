import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { assertNoDuplicateJsonKeys, canonicalize } from "../utils/json.js";

const documentKey =
  /^retrieval\.documents\.(0|[1-9][0-9]{0,5})\.document\.(id|content|score|metadata)$/;
const maximumRows = 32;
export const retrievalRankPolicy = sha256Hex(
  canonicalize({
    version: 1,
    keys: documentKey.source,
    fields: ["rank", "score"],
    maxRows: maximumRows,
    order: "ascending-source-index-plus-one",
    conflictingScore: "null",
    score: "finite-double-or-safe-integer",
    identity: "event-and-position",
    content: "omit",
  })
);
export const structuredRetrievalAttribute = "gen_ai.retrieval.documents";
const maxJsonBytes = 64 * 1024;
const maxFields = 64;
export const structuredRetrievalRankPolicy = sha256Hex(canonicalize({
  version: 2, legacyPolicy: retrievalRankPolicy, attribute: structuredRetrievalAttribute,
  kinds: ["openinference.span.kind=RETRIEVER", "gen_ai.operation.name=retrieval"], disagreeingKind: "omit",
  formats: ["otlp-array-of-key-value-lists", "json-string-array-of-objects"], sourceOrder: "array-position-plus-one",
  maxRows: maximumRows, maxJsonBytes, maxFields, field: "score", missingOrAmbiguousScore: "null",
  malformedElement: "skip-position", structuredTakesPrecedence: true, content: "omit",
}));
export type RetrievalRankMode = boolean | "structured";
export const retrievalRankSchema = z.strictObject({
  policySha256: z.enum([retrievalRankPolicy, structuredRetrievalRankPolicy]),
  truncated: z.boolean(),
  documents: z
    .array(
      z.strictObject({
        rank: z.number().int().min(1).max(1000000),
        score: z.number().finite().nullable(),
      })
    )
    .max(maximumRows),
});

function readScore(value: unknown): number | null {
  if (!value || typeof value !== "object") return null;
  if (
    "doubleValue" in value &&
    typeof value.doubleValue === "number" &&
    Number.isFinite(value.doubleValue)
  )
    return value.doubleValue;
  if ("intValue" in value) {
    const n = value.intValue;
    if (
      typeof n !== "number" &&
      !(typeof n === "string" && /^-?\d{1,16}$/.test(n))
    )
      return null;
    if (Number.isSafeInteger(Number(n))) return Number(n);
  }
  return null;
}

/** Read a source position and its numeric score. Document ids, bodies and metadata never enter the result. */
export function collectRetrievalRanks(attributes: readonly unknown[]) {
  const rows = new Map<number, { seen: boolean; score: number | null }>();
  for (const raw of attributes) {
    if (
      !raw ||
      typeof raw !== "object" ||
      !("key" in raw) ||
      typeof raw.key !== "string"
    )
      continue;
    const match = documentKey.exec(raw.key);
    if (!match) continue;
    const rank = Number(match[1]) + 1;
    const row = rows.get(rank) ?? { seen: false, score: null };
    if (match[2] === "score") {
      const incoming = readScore("value" in raw ? raw.value : undefined);
      row.score = row.seen && incoming !== row.score ? null : incoming;
      row.seen = true;
    }
    rows.set(rank, row);
  }
  const ordered = [...rows.keys()].sort((a, b) => a - b);
  return {
    policySha256: retrievalRankPolicy,
    truncated: ordered.length > maximumRows,
    documents: ordered
      .slice(0, maximumRows)
      .map((rank) => ({ rank, score: rows.get(rank)!.score })),
  };
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function onlyField(value: unknown, key: string): unknown {
  return object(value) && Object.keys(value).length === 1 ? value[key] : undefined;
}

/** Accept an explicit retrieval operation. Ambiguous or disagreeing markers never admit documents. */
export function isStructuredRetriever(attributes: readonly unknown[]): boolean {
  let matched = false;
  for (const attribute of attributes) {
    if (!object(attribute)) continue;
    const required = attribute.key === "openinference.span.kind" ? "RETRIEVER"
      : attribute.key === "gen_ai.operation.name" ? "retrieval" : undefined;
    if (!required) continue;
    if (onlyField(attribute.value, "stringValue") !== required) return false;
    matched = true;
  }
  return matched;
}

function structuredDocuments(value: unknown): { rows: unknown[]; wire: boolean } | null {
  const array = onlyField(value, "arrayValue");
  if (object(array) && Array.isArray(array.values)) return { rows: array.values, wire: true };
  const json = onlyField(value, "stringValue");
  if (typeof json !== "string" || json.length > maxJsonBytes || Buffer.byteLength(json) > maxJsonBytes) return null;
  try {
    const rows: unknown = JSON.parse(json);
    if (!Array.isArray(rows)) return null;
    assertNoDuplicateJsonKeys(json);
    return { rows, wire: false };
  } catch { return null; }
}

// Undefined skips an invalid array element; null preserves a real document's position with an unavailable score.
function structuredScore(entry: unknown, wire: boolean): number | null | undefined {
  if (!object(entry)) return undefined;
  if (!wire) {
    const score = entry.score;
    return typeof score === "number" && Number.isFinite(score) && (!Number.isInteger(score) || Number.isSafeInteger(score)) ? score : null;
  }
  const list = onlyField(entry, "kvlistValue");
  if (!object(list)) return undefined;
  if (list.values === undefined) return null;
  if (!Array.isArray(list.values)) return undefined;
  if (list.values.length > maxFields) return null;
  let seen = false;
  let score: number | null = null;
  for (const field of list.values) {
    if (!object(field) || field.key !== "score") continue;
    if (seen) return null;
    seen = true;
    if (object(field.value) && Object.keys(field.value).length === 1) score = readScore(field.value);
    if (score !== null && Number.isInteger(score) && !Number.isSafeInteger(score)) score = null;
  }
  return score;
}

export function collectStructuredRetrievalRanks(attributes: readonly unknown[]) {
  const matches = attributes.filter(attribute => object(attribute) && attribute.key === structuredRetrievalAttribute);
  if (!matches.length) return { ...collectRetrievalRanks(attributes), policySha256: structuredRetrievalRankPolicy };
  const source = matches.length === 1 && object(matches[0]) ? structuredDocuments(matches[0].value) : null;
  const documents: { rank: number; score: number | null }[] = [];
  if (source) {
    const limit = Math.min(source.rows.length, maximumRows);
    for (let i = 0; i < limit; i++) {
      const score = structuredScore(source.rows[i], source.wire);
      if (score !== undefined) documents.push({ rank: i + 1, score });
    }
  }
  return { policySha256: structuredRetrievalRankPolicy, truncated: !!source && source.rows.length > maximumRows, documents };
}

export function retrievalRankTable(
  value: z.infer<typeof retrievalRankSchema>
): string {
  const rows = value.documents
    .map(
      ({ rank, score }) =>
        '<tr><th scope="row">' +
        rank +
        "</th><td>" +
        (score ?? "Unavailable") +
        "</td></tr>"
    )
    .join("");
  if (value.policySha256 === structuredRetrievalRankPolicy && !rows) {
    return value.truncated
      ? "<p>No usable document positions in the first 32 source positions.</p>"
      : "<p>No usable document positions are available.</p>";
  }
  return rows
    ? '<table><caption>Retrieved documents in source order</caption><thead><tr><th scope="col">Return rank</th><th scope="col">Reported score</th></tr></thead><tbody>' +
        rows +
        "</tbody></table>" +
        (value.truncated
          ? value.policySha256 === structuredRetrievalRankPolicy
            ? "<p>Showing up to 32 source positions.</p>"
            : "<p>Showing the first 32 reported positions.</p>"
          : "")
    : "<p>No document positions were reported.</p>";
}
