/**
 * Which web sites the commands and the web tools of AIs reached or wanted to reach, read from the signed rows that AMC
 * wrote before each connection. The rows hold the name of a site and never a page of it. It only reads.
 */
import { evidenceWithOpenedMetadata } from "../../ledger/encryption/ledgerCipher.js";
import { readEventPayload } from "../../session/eventPayload.js";
import { loadListableSessionHistory, SessionHistoryRefused } from "../../session/sessionEventHistory.js";
import { openHistoryReader } from "../../session/sessionHistoryReader.js";
import { redactSecrets } from "../../shield/redaction/redactSecrets.js";
import type { EvidenceEvent } from "../../types.js";
import { sha256Hex } from "../../utils/hash.js";

const DAYS = 7, MOST = 200;
/** Who opened the connection: a command of an AI, a web tool of an AI, or a command that a person typed. */
type ReachedBy = "command" | "web-tool" | "person";
export interface ReachedSite {
  readonly site: string; readonly port: number; readonly by: ReachedBy;
  /** How often AMC let a connection through, and how often it stopped one. */
  readonly letThrough: number; readonly stopped: number;
  readonly firstAt: number; readonly lastAt: number;
  /** What happened, for the page and the terminal alike. */
  readonly what: string;
}
export interface ReachedList {
  /** False: a row was changed or is missing, and the list is only what stands there now. */
  readonly checked: boolean;
  readonly sentence: string;
  /** What this list cannot say, a sentence for each. */
  readonly gaps: readonly string[];
  /** The newest first, 200 at most. `more` counts the ones that are left out. */
  readonly sites: readonly ReachedSite[];
  readonly more: number;
  /** The sites that the signed rules allowed to commands, each time that this was different from the command before. */
  readonly allowed: readonly { readonly since: number; readonly sites: readonly string[] }[];
}
export class NoSuchChat extends Error { constructor() { super("AMC has no record of a chat with this number here."); this.name = "NoSuchChat"; } }

const CHANGED = "Somebody changed these rows, or some are missing. Do not rely on this list.";

/** The rows as they stand there, when they do not check out. */
function uncheckedRows(workspace: string): readonly EvidenceEvent[] {
  const { store } = openHistoryReader(workspace);
  try { return store.readAllEvents(); } finally { store.close(); }
}

function rowsOf(workspace: string, sessionId: string | undefined): { readonly rows: readonly EvidenceEvent[]; readonly checked: boolean } {
  try {
    const { history, unreadable } = loadListableSessionHistory(workspace);
    if (sessionId === undefined ? unreadable.length === 0 : !unreadable.some(one => one.sessionId === sessionId)) return { rows: history.events, checked: true };
  } catch (error) {
    // A locked vault, a store that AMC cannot read, or somebody who writes just now: that is no change of a row.
    if (!(error instanceof SessionHistoryRefused) || !["TAMPERED", "UNSEALED", "IDENTITY_MISMATCH", "MISSING"].includes(error.code)) throw error;
  }
  return { rows: uncheckedRows(workspace), checked: false };
}

/** A page that a person pasted (src/studio/openPage.ts), the test of a search service (src/tools/webSearchService.ts), and a branch that a person sent (src/toolhub/sendBranch.ts). */
const ASKED_BY_PERSON: readonly unknown[] = ["PAGE_ASKED", "SEARCH_TESTED", "BRANCH_SEND_INTENDED"];
/** What the row says. The rows of a chat say it in their signed notes, the rows of what a person did in their content. */
function said(workspace: string, row: EvidenceEvent): { readonly about: Record<string, unknown>; readonly whole: boolean } {
  try {
    const about = JSON.parse(evidenceWithOpenedMetadata(workspace, row).meta_json) as Record<string, unknown>;
    if ((about.auditType !== "NATIVE_SHELL_EGRESS" && !ASKED_BY_PERSON.includes(about.auditType)) || about.source !== "ops") return { about, whole: true };
    const payload = readEventPayload(workspace, row);
    if (payload.status === "pruned") return { about: {}, whole: true };
    return payload.status === "ok" && sha256Hex(payload.bytes) === row.payload_sha256 ? { about: JSON.parse(payload.bytes.toString("utf8")) as Record<string, unknown>, whole: true } : { about: {}, whole: false };
  } catch { return { about: {}, whole: false }; }
}

/** The site of a row that AMC wrote before a connection, or null when it is another row. */
function siteIn(about: Record<string, unknown>): { readonly site: string; readonly port: number; readonly by: ReachedBy; readonly through: boolean } | null {
  const web = about.auditType === "NATIVE_WEB_EGRESS";
  // "connected" is the second row of a connection that AMC let through already.
  if ((!web && about.auditType !== "NATIVE_SHELL_EGRESS") || about.reason === "connected" || typeof about.host !== "string" || typeof about.port !== "number") return null;
  // A command chooses the name that it asks for, so a name can carry a key out of this folder.
  return { site: redactSecrets(about.host, () => "(a key)").redacted.slice(0, 253), port: about.port, by: web ? "web-tool" : "personCommand" in about ? "person" : "command", through: about.decision === "allow" };
}
/** The same for one row out of all the records (leaves/wentOut.ts). It throws when AMC cannot read what the row says. */
export function siteOfRow(workspace: string, row: EvidenceEvent): Pick<NonNullable<ReturnType<typeof siteIn>>, "site" | "through"> | null {
  const { about, whole } = said(workspace, row);
  if (!whole) throw new Error("AMC cannot read this row now.");
  if (ASKED_BY_PERSON.includes(about.auditType)) return typeof about.host === "string" ? { site: about.host.slice(0, 253), through: about.decision === "allow" } : null;
  return siteIn(about);
}

const WHO: Record<ReachedBy, string> = { command: "a command of the AI", "web-tool": "a web tool of the AI", person: "a command of a person" };
const times = (n: number): string => n === 1 ? "once" : n === 2 ? "twice" : `${n.toLocaleString("en-US")} times`;
const what = ({ by, letThrough, stopped }: Pick<ReachedSite, "by" | "letThrough" | "stopped">): string =>
  `${[...(letThrough > 0 ? [`let through ${times(letThrough)}`] : []), ...(stopped > 0 ? [`stopped ${times(stopped)}`] : [])].join(", ").replace(/^./, letter => letter.toUpperCase())}. By ${WHO[by]}.`;
const count = (n: number, one: string, many: string): string => `${n === 1 ? "One" : n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export function reachedList(workspace: string, { sessionId, now = Date.now() }: { readonly sessionId?: string | undefined; readonly now?: number } = {}): ReachedList {
  const found = rowsOf(workspace, sessionId), after = now - DAYS * 86_400_000;
  const mine = found.rows.filter(row => sessionId === undefined ? row.ts >= after : row.session_id === sessionId);
  if (sessionId !== undefined && mine.length === 0) throw new NoSuchChat();
  const sites = new Map<string, ReachedSite>(), allowed: { since: number; sites: string[] }[] = [];
  let checked = found.checked, withoutNetwork = 0, outside = 0;
  for (const row of mine) {
    if (row.event_type !== "audit") continue;
    const { about, whole } = said(workspace, row);
    checked &&= whole;
    if (about.auditType === "NATIVE_SHELL_CONFINEMENT") {
      const limits = about.enforcement as { network?: unknown; allowHosts?: unknown } | null | undefined;
      if ("optInSource" in about || about.remote !== undefined) outside++;
      else if (about.confined === true && limits?.network === "denied") withoutNetwork++;
      if (about.confined !== true || !Array.isArray(limits?.allowHosts)) continue;
      const list = limits.allowHosts.filter(host => typeof host === "string").sort();
      if (allowed.at(-1)?.sites.join("\n") !== list.join("\n")) allowed.push({ since: row.ts, sites: list });
      continue;
    }
    const found = siteIn(about);
    if (found === null) continue;
    const { site, port, by, through } = found, key = `${by} ${site} ${port}`, last = sites.get(key);
    const letThrough = (last?.letThrough ?? 0) + (through ? 1 : 0), stopped = (last?.stopped ?? 0) + (through ? 0 : 1);
    sites.set(key, { site, port, by, letThrough, stopped, what: what({ by, letThrough, stopped }),
      firstAt: Math.min(last?.firstAt ?? row.ts, row.ts), lastAt: Math.max(last?.lastAt ?? row.ts, row.ts) });
  }
  const all = [...sites.values()].sort((a, b) => b.lastAt - a.lastAt), names = new Set(all.filter(one => one.letThrough > 0).map(one => one.site)).size;
  const stopped = all.reduce((sum, one) => sum + one.stopped, 0), when = sessionId === undefined ? `in the last ${DAYS} days` : "in this chat";
  const start = names > 0 ? `Commands and web tools reached ${names === 1 ? "one web site" : `${names.toLocaleString("en-US")} web sites`} ${when}.`
    : outside > 0 ? `AMC saw no web site ${when}.` : `Commands and web tools reached no web site ${when}.`;
  return { checked, sentence: checked ? `${start}${stopped > 0 ? ` AMC stopped ${stopped === 1 ? "one try" : `${stopped.toLocaleString("en-US")} tries`}.` : ""}` : CHANGED,
    gaps: [...(outside > 0 ? [`${count(outside, "command", "commands")} ran outside AMC's own fence. AMC does not know what ${outside === 1 ? "it" : "they"} reached.`] : []),
      ...(withoutNetwork > 0 ? [`${count(withoutNetwork, "command", "commands")} had no network at all, so AMC did not see what ${withoutNetwork === 1 ? "it" : "they"} wanted to reach.`] : [])],
    sites: all.slice(0, MOST), more: Math.max(0, all.length - MOST), allowed: allowed.slice(-20) };
}
