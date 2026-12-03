import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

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
export const retrievalRankSchema = z.strictObject({
  policySha256: z.literal(retrievalRankPolicy),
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
  return rows
    ? '<table><caption>Retrieved documents in source order</caption><thead><tr><th scope="col">Return rank</th><th scope="col">Reported score</th></tr></thead><tbody>' +
        rows +
        "</tbody></table>" +
        (value.truncated
          ? "<p>Showing the first 32 reported positions.</p>"
          : "")
    : "<p>No document positions were reported.</p>";
}
