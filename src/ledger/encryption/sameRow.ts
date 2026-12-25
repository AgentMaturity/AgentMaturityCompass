import { createHash } from "node:crypto";
import type { EvidenceEvent } from "../../types.js";

/**
 * The hash of a row is a pure function of the row's own bytes, and AMC checks the same rows again at every request, every
 * action and every look at a chat. This remembers, in the memory of this program and never in a file, which rows had the
 * right hash, and whether their metadata is encrypted. Every row is still read and looked up each time. One changed byte
 * in any column gives another mark, so the hash is calculated again. The caller still checks the chain and the signature.
 */
const right = new Map<string, boolean>();
const MAX_ROWS = 200_000;

const parsedRows = new WeakMap<object, { readonly json: string; readonly value: unknown }>();

/** The metadata of a row that was read, parsed once for all the checks of one look. Nobody may change it. Throws like JSON.parse. */
export function rowMetadata(row: Pick<EvidenceEvent, "meta_json">): unknown {
  const known = parsedRows.get(row);
  if (known?.json === row.meta_json) return known.value;
  const value = Object.freeze(JSON.parse(row.meta_json) as unknown);
  parsedRows.set(row, { json: row.meta_json, value });
  return value;
}

/** SHA-256 over every column with its name, kind and length. Null for a row that such text could not name exactly. */
export function rowMark(row: EvidenceEvent): string | null {
  let text = "";
  for (const [name, value] of Object.entries(row) as [string, unknown][]) {
    if (value === null || value === undefined) { text += `${name}\0-\0`; continue; }
    if (typeof value !== "string" && typeof value !== "number") return null;
    const words = String(value);
    text += `${name}\0${typeof value}\0${words.length}\0${words}`;
  }
  // Half of a surrogate pair has no bytes of its own in UTF-8, so two different texts could get the same mark.
  if ((text as { isWellFormed?: () => boolean }).isWellFormed?.() !== true) return null;
  return createHash("sha256").update(text).digest("base64");
}

/** Undefined when this program has not seen exactly this row with the right hash. Otherwise whether its metadata is clear. */
export const knownRight = (mark: string | null): boolean | undefined => mark === null ? undefined : right.get(mark);

export function rememberRight(mark: string | null, clearMetadata: boolean): void {
  if (mark === null) return;
  // ponytail: emptied when full, like the memory for signatures (keys/algorithmPolicy.ts); oldest-first if one program ever cycles past it.
  if (right.size >= MAX_ROWS) right.clear();
  right.set(mark, clearMetadata);
}
