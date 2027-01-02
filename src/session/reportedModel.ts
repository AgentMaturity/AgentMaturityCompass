/**
 * The name of the model that a provider gave with its answer.
 *
 * It is the provider's own word and untrusted text. AMC records it beside the model that was asked and never says that it
 * is true. The settlement row holds one name, two joined by ", " when one answer named two, or null when the provider gave
 * none. A row without the field is older than this, or its provider gave a name that AMC does not write down.
 */
import type { EvidenceEvent } from "../types.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { displayEvidenceIdentifier } from "./evidenceIdentifier.js";
import { parseRequestHeaderMeta } from "./requestHeaderMeta.js";

const NAMES = 2, TRIES = 16;

/** Listens to one answer. `forbidden` says whether a name holds the key of this request. */
export class ReportedModel {
  private readonly names: string[] = [];
  private last: unknown;
  private tries = 0;

  constructor(private readonly forbidden: (name: string) => boolean) {}

  hear(name: unknown): void {
    // A provider repeats the name in every piece of an answer.
    if (name === this.last || this.names.length === NAMES || this.tries === TRIES) return;
    this.last = name;
    this.tries++;
    const safe = displayEvidenceIdentifier(name);
    if (safe !== null && !this.names.includes(safe) && !this.forbidden(safe) && secretRegions(safe).length === 0) this.names.push(safe);
  }

  /** undefined: the provider gave a name that AMC does not write down. */
  get value(): string | null | undefined {
    return this.names.length > 0 ? this.names.join(", ") : this.tries > 0 ? undefined : null;
  }
}

/** What a recorded row says; undefined for a row without it, and for anything that AMC did not write like this. */
export function readReportedModel(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" && value.split(", ", NAMES + 1).length <= NAMES
    && value.split(", ").every((name) => displayEvidenceIdentifier(name) !== null) ? value : undefined;
}

export interface AnsweredModel {
  readonly providerId: string;
  readonly asked: string;
  readonly answered: string | null;
  readonly requests: number;
}

/** Each pair of asked and answered model once, for the requests whose row says it. */
export function modelsAnswered(rows: readonly EvidenceEvent[]): AnsweredModel[] {
  const asked = new Map<string, { readonly providerId: string; readonly model: string }>(), pairs = new Map<string, AnsweredModel>();
  for (const row of rows) {
    if (row.event_type === "request/header") {
      const header = parseRequestHeaderMeta(row.meta_json);
      if (header) asked.set(row.id, header);
      continue;
    }
    if (row.event_type !== "request/response" && row.event_type !== "request/failure") continue;
    let meta: { headerEventId?: unknown; reportedModel?: unknown };
    try { meta = JSON.parse(row.meta_json) as typeof meta; } catch { continue; } // The chain checks report an unreadable row.
    const answered = readReportedModel(meta?.reportedModel), header = asked.get(String(meta?.headerEventId));
    const providerId = displayEvidenceIdentifier(header?.providerId), model = displayEvidenceIdentifier(header?.model);
    if (answered === undefined || providerId === null || model === null) continue;
    const key = JSON.stringify([providerId, model, answered]);
    pairs.set(key, { providerId, asked: model, answered, requests: (pairs.get(key)?.requests ?? 0) + 1 });
  }
  return [...pairs.values()];
}
