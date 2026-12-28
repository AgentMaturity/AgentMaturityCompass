/**
 * What a person reads when the record of a folder does not check out: what is wrong, in which chat, and one next step. The checks
 * name an entry by its number only. This places a finding and never excuses one: what stands in no chat counts for all of them.
 */
import type { EvidenceEvent } from "../types.js";

/** The entry is not the one that AMC signed. */
const CHANGED = /^(?:Missing blob file for event (\S+)|Event (\S+) (?:event_hash mismatch|writer signature invalid|payload hash mismatch|payload authentication failed|metadata authentication failed))$/;
/** The entries of one chat do not follow each other. */
const GAP = /^Event (\S+) session (?:sequence mismatch \(expected \d+, found \d+\)|chain mismatch)$/;
/** An entry does not follow the one before it, and the one before can belong to another chat. */
const CHAIN = /^Event \S+ previous hash mismatch$/;
/** This computer saw other entries here before (ledgerHeadAnchor.ts). */
const SHORTER = /^This machine recorded .+; the store now ends at \d+: /, OTHER = /^This machine recorded .+, but the store holds different evidence at that position: /;

const CHANGED_WORDS = ["is not the same as when AMC signed it", "are not the same as when AMC signed them"] as const;
const GAP_WORDS = ["is missing, or somebody put one in", "are missing, or somebody put some in"] as const;
const NAMES = 3;

export const RECORD_BROKEN_FIRST = "The record of this folder does not check out. AMC sends nothing to an AI until that is solved. To see what is wrong and what you can do, type";
/** For somebody at the shell. */
export const RECORD_DOES_NOT_CHECK_OUT = `${RECORD_BROKEN_FIRST}: amc session check`;
export const FAULT_STEP = "Next: amc verify --repair shows the entry and what you can do. It changes nothing by itself.";
const OLDER_COPY = 'Did you bring back an older copy yourself? Then type: amc session accept-head --reason "I brought back an older copy"';

interface FaultPlace {
  /** The name of a chat that this person may see, or null. */
  readonly named: (sessionId: string) => string | null;
  /** The chat whose record is checked. */
  readonly own?: string | undefined;
  /** What the check found about the end of the record (ledgerHeadAnchor.ts). */
  readonly end?: string | undefined;
}

/** One sentence that says what is wrong, and one next step. Without a finding the check stopped before it could name an entry. */
export function faultWords(findings: readonly string[], events: readonly Pick<EvidenceEvent, "id" | "session_id">[], { named, own, end }: FaultPlace): readonly [what: string, next: string] {
  if (findings.length === 0) return ["AMC cannot read a part of it, or a part does not fit the rest.", FAULT_STEP];
  const session = new Map(events.map(row => [row.id, row.session_id]));
  const chatsWith = (pattern: RegExp): ReadonlySet<string> => new Set(findings.flatMap(finding => {
    const [, first, second] = pattern.exec(finding) ?? [];
    return session.get(first ?? second ?? "") ?? [];
  }));
  const found = [[chatsWith(CHANGED), CHANGED_WORDS], [chatsWith(GAP), GAP_WORDS]] as const;
  for (const [chats, [is]] of found) if (own !== undefined && chats.has(own)) return [`An entry of this record ${is}.`, FAULT_STEP];
  for (const [chats, [is, are]] of found) {
    if (chats.size === 0) continue;
    const names = [...chats].flatMap(id => named(id) ?? []), more = chats.size - Math.min(names.length, NAMES);
    if (names.length === 0) return [`An entry that belongs to no chat of yours ${is}.`, FAULT_STEP];
    if (chats.size === 1) return [`An entry of ${own === undefined ? "one" : "another"} chat ${is}: ${names[0]}.`, FAULT_STEP];
    return [`Entries of these chats ${are}: ${names.slice(0, NAMES).join(", ")}${more > 0 ? ` and ${more} more` : ""}.`, FAULT_STEP];
  }
  if (findings.some(finding => CHAIN.test(finding))) return ["An entry is missing, or somebody put one in. AMC cannot tell in which chat.", FAULT_STEP];
  // An older copy can be older than the yes for the copy before it. Then that yes is gone too, and the check names it first.
  const says = (status: string, finds: RegExp): boolean => end === status || (end === "unaccepted-move" && findings.some(finding => finds.test(finding)));
  if (says("store-shorter", SHORTER)) return ["The newest entries are gone. This computer saw more entries here before.", OLDER_COPY];
  if (says("store-different", OTHER)) return ["These are not the entries that this computer saw here before.", OLDER_COPY];
  return ["AMC found something in it that does not fit together.", FAULT_STEP];
}
