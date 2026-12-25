/**
 * How long a sign-in with a password lasts. A person chooses it in the settings. An owner can sign a rule for everybody,
 * and nobody stays signed in longer than the rule says. Without a rule it is eight hours at most.
 */
import { SettingsError, settingsOf } from "../settings/settingsStore.js";
import type { SettingValue } from "../settings/settingTypes.js";
import type { SettingsView } from "../settings/settingsView.js";
import { signInRule } from "./authApi.js";
import type { SignInRule } from "./userSchema.js";

const HOUR = 3_600_000, USUAL_HOURS = 8;
const HOURS = "account.sign-in-hours";
const mostHours = (rule: SignInRule | undefined): number => rule?.hours ?? USUAL_HOURS;
const inWords = (hours: number): string => hours === 24 ? "1 day" : hours === 1 ? "1 hour" : `${hours} hours`;
const aboveRule = (rule: SignInRule | undefined): string => `Your workspace allows ${inWords(mostHours(rule))} at most. An owner can change that.`;

/** Every sign-in with a password keeps the rule, also one from a terminal that asks for its own time. */
export function withinRule(ttlMs: number | undefined, rule: SignInRule | undefined): number | undefined {
  return rule?.hours === undefined ? ttlMs : Math.min(ttlMs ?? USUAL_HOURS * HOUR, rule.hours * HOUR);
}

/** The time for a sign-in of this person in a browser. */
export function ownSignInMs(workspace: string, userId: string): number {
  return Math.min(Number(settingsOf(userId).get(HOURS)), mostHours(signInRule(workspace))) * HOUR;
}

/** Says no before anything is saved, when the person wants longer than the rule. */
export function assertHoursAllowed(workspace: string, values: Readonly<Record<string, SettingValue | null>>): void {
  const wanted = values[HOURS];
  if (typeof wanted !== "string") return;
  const rule = signInRule(workspace);
  if (Number(wanted) > mostHours(rule)) throw new SettingsError("ABOVE_RULE", 409, `${aboveRule(rule)} Nothing changed.`);
}

/** The settings of the account say what the rule allows. Without a password of this folder they have no meaning, so they are left out. */
export function withAccountRule(workspace: string, withPassword: boolean, view: SettingsView): SettingsView {
  if (!withPassword) return { ...view, settings: view.settings.filter(({ group }) => group !== "account") };
  const rule = signInRule(workspace), most = mostHours(rule);
  return { ...view, settings: view.settings.map(one => one.id !== HOURS || one.control.kind !== "choice" ? one
    : { ...one, offered: Object.keys(one.control.values).filter(hours => Number(hours) <= most), ...(rule?.hours !== undefined && { note: aboveRule(rule) }) }) };
}
