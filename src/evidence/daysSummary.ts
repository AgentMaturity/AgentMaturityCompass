/**
 * What happened on some days, for one page that a person can hand to somebody without AMC (docs/EVIDENCE_SUMMARY.md). It holds what
 * the records say that a person decided, what AMC refused and what changed. It never holds a word of a chat, and it always shows what an
 * auditor may see, also when an owner makes it, because it leaves the workspace.
 */
import { eventMeta } from "../claims/evidenceProvenance.js";
import { openLedger } from "../ledger/ledger.js";
import { wentOut, type WentOut } from "../leaves/wentOut.js";
import { checkRecord } from "./recordCheck.js";
import { recordWindow } from "./recordDetail.js";
import { RecordReader, columns, grouped, opened, typeOf, type RecordDescription, type Summary } from "./recordList.js";
import { kindOf } from "./recordWords.js";
import { settingHistory, type SettingChange } from "./settingChanges.js";

const DAY = 86_400_000, MOST_DAYS = 92, MOST = 300, READER = new Set(["AUDITOR"]);

export interface SummaryLine extends Pick<RecordDescription, "id" | "at" | "sentence" | "who" | "agentName" | "strength" | "fingerprint"> { readonly fits: boolean }
export interface SummaryPart { readonly lines: readonly SummaryLine[]; readonly more: number }
export interface DaysSummary {
  readonly from: string; readonly to: string; readonly since: number; readonly until: number; readonly madeAt: number;
  readonly counts: { readonly records: number; readonly chats: number; readonly questions: number; readonly tools: number };
  readonly decided: SummaryPart; readonly refused: SummaryPart; readonly changed: SummaryPart;
  readonly settings: readonly SettingChange[];
  /** Notes about settings, of any day, that do not pass their check. */
  readonly settingsUnread: number;
  readonly went: WentOut;
}
export class SummaryDaysError extends Error {}

/** Both days count, in the time zone of this computer. Today ends now. */
export function daysBetween(from: string, to: string, now = Date.now()): { readonly since: number; readonly until: number } {
  const at = (day: string): Date => {
    const [year, month, date] = (/^\d{4}-\d{2}-\d{2}$/.test(day) ? day.split("-") : []).map(Number), found = new Date(year ?? NaN, (month ?? 0) - 1, date);
    if (Number.isNaN(found.getTime()) || found.getDate() !== date || found.getMonth() !== (month ?? 0) - 1) throw new SummaryDaysError("Write a day like 2026-12-01.");
    return found;
  };
  const since = at(from).getTime(), last = at(to), until = Math.min(now, new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1).getTime() - 1);
  if (since > last.getTime()) throw new SummaryDaysError("The first day is after the last day.");
  if (since > now) throw new SummaryDaysError("These days have not come yet.");
  if (until - since > MOST_DAYS * DAY) throw new SummaryDaysError(`Choose at most ${MOST_DAYS} days.`);
  return { since, until };
}

const refusal = (type: string): boolean => type.endsWith("_DENIED") || type.endsWith("_REFUSED") || type.endsWith("_BLOCKED");

export function daysSummary(workspace: string, from: string, to: string, now = Date.now()): DaysSummary {
  const { since, until } = daysBetween(from, to, now), ledger = openLedger(workspace, { readonly: true, existingOnly: true });
  try {
    ledger.db.pragma("busy_timeout = 100");
    return ledger.db.transaction((): DaysSummary => {
      const reader = new RecordReader(ledger, READER), counts = { records: 0, chats: 0, questions: 0, tools: 0 }, kept: Summary[] = [];
      // ponytail: one pass over all rows of these days. Read it in parts when a workspace has millions of them.
      for (const item of ledger.db.prepare(`SELECT ${columns} FROM evidence_events WHERE ts>=? AND ts<=? ORDER BY rowid DESC`).iterate(since, until)) {
        const row = opened(workspace, item as Summary), type = typeOf(row), kind = kindOf(type, eventMeta(row));
        counts.records++;
        if (type === "session/open") counts.chats++;
        if (type === "request/header") counts.questions++;
        if (type === "tool/call") counts.tools++;
        if (kind === "decision" || kind === "change" || refusal(type)) kept.push(row);
      }
      const parts = { decided: [] as RecordDescription[], refused: [] as RecordDescription[], changed: [] as RecordDescription[] };
      for (const group of grouped(kept)) {
        const row = group.find(one => refusal(typeOf(one))) ?? group[0]!, record = reader.describe(row);
        // The values of a setting stand in a table of their own.
        if (record.type === "SETTINGS_CHANGED") continue;
        parts[refusal(record.type) ? "refused" : record.kind === "decision" ? "decided" : "changed"].push(record);
      }
      const checked = (records: readonly RecordDescription[]): SummaryPart => ({ more: Math.max(0, records.length - MOST),
        lines: records.slice(0, MOST).map(({ id, at, sentence, who, agentName, strength, fingerprint }) => {
          const window = recordWindow(reader, id);
          return { id, at, sentence, who, agentName, strength, fingerprint, fits: window !== null && checkRecord(reader, window).ok };
        }) });
      const history = settingHistory(workspace, READER);
      return { from, to, since, until, madeAt: now, counts, decided: checked(parts.decided), refused: checked(parts.refused), changed: checked(parts.changed),
        settings: history.changes.filter(({ at }) => at >= since && at <= until), settingsUnread: history.unread, went: wentOut(workspace, since, until) };
    })();
  } finally { ledger.close(); }
}
