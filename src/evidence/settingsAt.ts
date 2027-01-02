/**
 * How the settings of the workspace stood at the end of a day. It starts from the signed files of now and goes back through the
 * signed notes. Each note says which file it changed, which file came out, and when the file before it was signed. Where these do
 * not follow each other, somebody signed the file without a note, and AMC says "not known". It never guesses.
 */
import { keptView, signedFiles, type KeptSettingView } from "../settings/keptSettings.js";
import type { SettingValue } from "../settings/settingTypes.js";
import { daysBetween, SummaryDaysError } from "./daysSummary.js";
import { settingHistory, type SettingHistory } from "./settingChanges.js";

interface SettingThen extends Pick<KeptSettingView, "id" | "title" | "control" | "file"> {
  readonly value: SettingValue | null;
  readonly known: boolean;
}
export interface SettingsThen { readonly day: string; readonly settings: readonly SettingThen[]; readonly unread: number }

/** Whether the notes lead without a gap from the file of now to the file that stood at this moment. */
function follows(notes: SettingHistory["notes"], now: { readonly digest: string; readonly signedAt: number | null }, until: number): boolean {
  let { digest, signedAt } = now;
  for (const note of notes) {
    if (note.digest !== digest) return false;
    digest = note.previousDigest;
    signedAt = note.previousSignedAt ?? null;
  }
  return signedAt !== null && signedAt <= until;
}

export function settingsAt(workspace: string, day: string, roles: ReadonlySet<string>): SettingsThen {
  return { day, ...settingsThen(workspace, daysBetween(day, day).until, roles) };
}
function settingsThen(workspace: string, until: number, roles: ReadonlySet<string>): Omit<SettingsThen, "day"> {
  const { settings } = keptView(workspace), { notes, unread, since } = settingHistory(workspace, roles);
  if (since === null || since > until) throw new SummaryDaysError(`This workspace has no records from so long ago.${since === null ? "" : ` The first one is from ${new Date(since).toLocaleDateString("en-GB", { dateStyle: "long" })}.`}`);
  const later = notes.filter(({ at }) => at > until);
  // A file that nobody signed yet (`signedAt` 0) stood like this from the beginning. A note from before says that there was one.
  const lost = (file: string, now: { readonly signedAt: number | null }): boolean => now.signedAt === 0 && notes.some(note => note.file === file);
  const known = new Set([...signedFiles(workspace)].filter(([file, now]) => unread === 0 && !lost(file, now) && follows(later.filter(note => note.file === file), now, until)).map(([file]) => file));
  return { unread, settings: settings.map(({ id, title, control, file, value }) => {
    if (!known.has(file)) return { id, title, control, file, value: null, known: false };
    // The oldest of the later notes says what stood before it.
    const first = later.flatMap(({ changes }) => changes).filter(change => change.id === id).at(-1);
    return { id, title, control, file, value: first === undefined ? value : first.from ?? (control.kind === "switch" ? control.default : null), known: true };
  }) };
}
