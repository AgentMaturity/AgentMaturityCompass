/**
 * The signed note that changeKept (src/settings/keptSettings.ts) leaves when an owner changes a setting of the workspace, in words.
 */
import { z } from "zod";
import { listVerifiedUsers } from "../auth/authApi.js";
import { keptSetting } from "../settings/keptSettings.js";
import { inWords, storedValue, type SettingValue } from "../settings/settingTypes.js";

const value = storedValue.nullable().optional().transform(one => one ?? null);
const note = z.object({ ownerUserId: z.string().nullable(), through: z.enum(["terminal", "browser"]), file: z.string(), previousDigest: z.string(),
  previousSignedAt: z.number().nullish(), digest: z.string().optional(),
  changes: z.array(z.object({ id: z.string().max(80), from: value, to: value, weaker: z.boolean() })).min(1).max(100) });
export type SettingNote = z.infer<typeof note>;

/** The words of a value, also of a setting that this AMC no longer has. */
export const say = (id: string, one: SettingValue | null): string => inWords(keptSetting(id)?.control ?? { kind: "text", default: "", longest: 0 }, one);
export const titleOf = (id: string): string => keptSetting(id)?.title ?? id;

export function settingNote(words: string): SettingNote | null {
  try { return note.parse(JSON.parse(words)); } catch { return null; }
}
export const changesInWords = ({ changes }: SettingNote): readonly { readonly name: string; readonly value: string }[] =>
  changes.map(({ id, from, to, weaker }) => ({ name: titleOf(id), value: `From ${say(id, from)} to ${say(id, to)}${weaker ? ". This made AMC less strict" : ""}` }));

/** The name of the owner who signed in. Null for a change in a terminal, where the key store says who may sign and no account does. */
export function ownerOf(workspace: string, { ownerUserId }: SettingNote): string | null {
  if (ownerUserId === null) return null;
  try { return listVerifiedUsers(workspace).users.find(({ userId }) => userId === ownerUserId)?.username ?? null; } catch { return null; }
}
