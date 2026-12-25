/**
 * What an organisation gives everybody on this computer to begin with: `person.startSettings` in its managed policy
 * (docs/MANAGED_POLICY.md). Such a value stands where AMC's own one stands, and a person may change it. It never makes AMC
 * less careful than AMC is by itself. What does not count is left out and named by `amc doctor`; nothing stops for it.
 */
import type { ManagedState } from "../managed/managedPolicy.js";
import { isSettingId, settingAt } from "./register.js";
import { valueSchema, type SettingValue } from "./settingTypes.js";
import { isOwnWay } from "../you/ownWay.js";

export type StartValues = Readonly<Record<string, SettingValue>>;
export const ORGANISATION_BEGAN = "Your organisation chose this to begin with. You can change it.";

/** Settings where one direction is less careful, with the values that are not. One may stand here before this AMC has it. */
const AS_CAREFUL: Readonly<Record<string, readonly SettingValue[]>> = {
  "account.sign-in-hours": ["1", "4"], "privacy.lock-after": ["5", "15", "60"], "limit.notice": ["50"], "start.folder": [],
  "list.put-away-after": ["30", "90", "365"], "chat.max-tokens": ["short", "medium"], "chat.shorten": ["early", "late"],
  "messages.needs-me": [], "chat.helpers.at-once": [], "chat.helpers.minutes": []
};
/** Lists that only close something: each line more is more careful. */
const ONLY_CLOSES: readonly string[] = ["code.hidden-words", "web.never-sites", "web.only-sites"];
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A setting that says what to know before a change, or that is about privacy or rules, takes only its own value, a smaller number, a limit where AMC has none, a list that only closes, or a value above. */
function lessCareful(id: string, value: SettingValue): boolean {
  const { careful, control, group } = settingAt(id as Parameters<typeof settingAt>[0]);
  if (same(value, control.default) || ONLY_CLOSES.includes(id) || (careful === undefined && group !== "privacy" && group !== "rules" && !Object.hasOwn(AS_CAREFUL, id))) return false;
  if (control.kind === "number") return control.default !== null && Number(value) > control.default;
  return !(AS_CAREFUL[id] ?? []).some(one => same(one, value));
}

export const NOT_A_SETTING = "this AMC has no such setting", UNUSABLE_VALUE = "this AMC cannot use the value";
/** Why a value does not count, or null. */
function whyNot(id: string, value: SettingValue): string | null {
  if (!isSettingId(id) || settingAt(id).once) return NOT_A_SETTING;
  if (!valueSchema(settingAt(id).control).safeParse(value).success || isOwnWay(id, value)) return UNUSABLE_VALUE;
  return lessCareful(id, value) ? "a start value cannot make AMC less careful" : null;
}

const given = (managed: ManagedState): StartValues => managed.state === "active" ? managed.policy.floor.person?.startSettings ?? {} : {};

/** The start values that count here. */
export const startValues = (managed: ManagedState): StartValues => Object.fromEntries(Object.entries(given(managed)).filter(([id, value]) => whyNot(id, value) === null));

/** The others, each with the reason. */
export const startValuesLeftOut = (managed: ManagedState): readonly string[] =>
  Object.entries(given(managed)).flatMap(([id, value]) => { const why = whyNot(id, value); return why === null ? [] : [`${id} (${why})`]; });
