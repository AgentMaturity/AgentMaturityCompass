/**
 * Who changed which setting of the workspace, from what to what, and when. changeKept (src/settings/keptSettings.ts) leaves a signed
 * note for each change, and this reads it back. A person's own settings are not signed and have no history.
 */
import { z } from "zod";
import { openLedger } from "../ledger/ledger.js";
import { readEventPayload } from "../session/eventPayload.js";
import type { SettingValue } from "../settings/settingTypes.js";
import type { EvidenceEvent } from "../types.js";
import { checkRecord } from "./recordCheck.js";
import { recordWindow } from "./recordDetail.js";
import { RecordReader } from "./recordList.js";
import { ownerOf, say, settingNote, titleOf, type SettingNote } from "./settingNote.js";

const undone = z.object({ file: z.string(), previousDigest: z.string() });
export interface SettingChange {
  readonly id: string; readonly title: string; readonly from: string; readonly to: string;
  readonly was: SettingValue | null; readonly is: SettingValue | null;
  readonly weaker: boolean; readonly at: number;
  /** The signed record of this change. */
  readonly record: string;
  readonly through: "terminal" | "browser";
  readonly who: string | null;
}
export interface SettingHistory {
  /** Newest first. */
  readonly changes: readonly SettingChange[];
  /** What each note says about its file, newest first. */
  readonly notes: readonly (Pick<SettingNote, "file" | "previousDigest" | "previousSignedAt" | "digest" | "changes"> & { readonly at: number })[];
  /** Notes that are there but do not pass their check. Nothing of them is shown. */
  readonly unread: number;
  /** When the first record of this workspace was made. Null while there is none. */
  readonly since: number | null;
}
/** `ops-…` is the name that appendOpsAuditEvent gives the session of its note. */
const NOTES = `SELECT rowid,* FROM evidence_events WHERE event_type='audit'
  AND (session_id GLOB 'ops-settings_changed-*' OR session_id GLOB 'ops-settings_not_changed-*') ORDER BY rowid`;

export function settingHistory(workspace: string, roles: ReadonlySet<string>): SettingHistory {
  const ledger = openLedger(workspace, { readonly: true, existingOnly: true });
  try {
    return ledger.db.transaction((): SettingHistory => {
      const reader = new RecordReader(ledger, roles), changes: { readonly key: string; readonly note: SettingHistory["notes"][number]; readonly rows: readonly SettingChange[] }[] = [];
      let unread = 0;
      for (const row of ledger.db.prepare(NOTES).all() as EvidenceEvent[]) {
        const window = recordWindow(reader, row.id), payload = readEventPayload(workspace, row, { maxBytes: 65536 });
        if (window === null || !checkRecord(reader, window).ok || payload.status !== "ok") { unread++; continue; }
        const words = payload.bytes.toString("utf8"), failed = row.session_id.startsWith("ops-settings_not_changed-");
        if (failed) {
          // The note before it said that the file changes now. It did not.
          const back = undone.safeParse(JSON.parse(words)), key = back.success ? `${back.data.file} ${back.data.previousDigest}` : "";
          const at = changes.map(change => change.key).lastIndexOf(key);
          if (at >= 0) changes.splice(at, 1);
          continue;
        }
        const read = settingNote(words);
        if (read === null) { unread++; continue; }
        const who = reader.canReadContent("SETTINGS_CHANGED") ? ownerOf(workspace, read) : null;
        changes.push({ key: `${read.file} ${read.previousDigest}`, note: { ...read, at: row.ts }, rows: read.changes.map(({ id, from, to, weaker }) => ({ id, title: titleOf(id), from: say(id, from), to: say(id, to),
          was: from, is: to, weaker, at: row.ts, record: row.id, through: read.through, who })) });
      }
      return { changes: changes.flatMap(({ rows }) => rows).reverse(), notes: changes.map(({ note }) => note).reverse(), unread,
        since: (ledger.db.prepare("SELECT MIN(ts) AS since FROM evidence_events").get() as { since: number | null }).since };
    })();
  } finally { ledger.close(); }
}
