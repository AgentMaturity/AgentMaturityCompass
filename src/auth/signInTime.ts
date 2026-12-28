/**
 * How long a sign-in with a password lasts. A person chooses it in the settings. An owner can sign a rule for everybody,
 * from one hour to 30 days, and nobody stays signed in longer than the rule says. Without a rule it is eight hours at most.
 */
import { SettingsError, settingsOf } from "../settings/settingsStore.js";
import type { SettingValue } from "../settings/settingTypes.js";
import type { SettingsView } from "../settings/settingsView.js";
import { signInRule } from "./authApi.js";
import type { SessionPayload } from "./sessionTokens.js";
import type { SignInRule } from "./userSchema.js";

const HOUR = 3_600_000, USUAL_HOURS = 8;
const HOURS = "account.sign-in-hours";
const several = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;
const mostHours = (rule: SignInRule | undefined): number => rule?.hours ?? USUAL_HOURS;
const inWords = (hours: number): string => hours % 24 === 0 ? several(hours / 24, "day") : several(hours, "hour");
const aboveRule = (rule: SignInRule | undefined): string => `Your workspace allows ${inWords(mostHours(rule))} at most. An owner can change that under People and roles.`;
const LONG = " With a long time, choose Lock after too: AMC then locks when nobody is there.";

/** Every sign-in with a password keeps the rule, also one from a terminal that asks for its own time. */
export function withinRule(ttlMs: number | undefined, rule: SignInRule | undefined): number | undefined {
  return rule?.hours === undefined ? ttlMs : Math.min(ttlMs ?? USUAL_HOURS * HOUR, rule.hours * HOUR);
}

/** Whether a sign-in with a password is older than the rule allows now. So a shorter time also ends the sign-ins from before it. */
export function olderThanRule({ authentication, issuedTs }: Pick<SessionPayload, "authentication" | "issuedTs">, rule: SignInRule | undefined): boolean {
  return rule?.hours !== undefined && (authentication === "password" || authentication === "totp") && Date.now() - issuedTs > rule.hours * HOUR;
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
    : { ...one, offered: Object.keys(one.control.values).filter(hours => Number(hours) <= most), note: `${aboveRule(rule)}${most > 24 ? LONG : ""}` }) };
}
