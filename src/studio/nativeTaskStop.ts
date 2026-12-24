/**
 * A chat that stops at a price or at a number of tokens that its person chose, and how it goes on. The engine counts over
 * the whole chat and stops after the step that passed the number (src/agent/runLimits.ts). The chosen number stands in the
 * signed record of the chat, so a larger one is a new choice there.
 */
import type { TurnCancelCause } from "../session/sessionTypes.js";
import { settingAt } from "../settings/register.js";
import { settingsFrom } from "../settings/settingsStore.js";
import type { SettingValue } from "../settings/settingTypes.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { NativeTaskServiceError, type NativeTaskStop } from "./nativeTaskTypes.js";

export type StopCause = Extract<TurnCancelCause, { readonly kind: "limit" }>;
const CHOSEN = { "max-cost-usd": "chat.stop-usd", "max-tokens": "chat.stop-tokens" } as const;
type ChosenStop = (typeof CHOSEN)[keyof typeof CHOSEN];
type Stoppable = Pick<NativeTaskDescriptor, "settings" | "stopSteps">;

const chosenFor = ({ condition }: StopCause): ChosenStop | undefined => Object.hasOwn(CHOSEN, condition) ? CHOSEN[condition as keyof typeof CHOSEN] : undefined;

/** Where the last answer stopped, or undefined when nothing holds the chat now. */
export function stopOf(chat: Stoppable, cause: StopCause | null | undefined): NativeTaskStop | undefined {
  if (!cause) return undefined;
  const setting = chosenFor(cause), at = cause.bound;
  if (setting === undefined) return { condition: cause.condition, at, holds: false };
  const now = chat.settings?.[setting];
  if (typeof now !== "number" || now > at) return undefined; // raised or taken away since
  if (settingsFrom({}).source(setting) === "organisation") return { condition: cause.condition, at, holds: true, fixed: true };
  const more = chat.stopSteps?.[setting] ?? now, { control } = settingAt(setting);
  return { condition: cause.condition, at, holds: true,
    ...(cause.unmeasured ? { unmeasured: true } : control.kind === "number" && now + more <= control.max ? { more } : {}) };
}

/** Before a message goes out: a chat that reached its number takes none, until its person says that it goes on. */
export function assertNoStop(chat: Stoppable, cause: StopCause | null | undefined): void {
  if (stopOf(chat, cause)?.holds) throw new NativeTaskServiceError("CHAT_STOP_REACHED", 409, "This chat reached the limit that you chose for it. Go on with a larger one, or start a new chat.");
}

/** The record of the chat after "Go on for 5 more" or "Go on without this stop". */
export function goPast(chat: Stoppable, cause: StopCause | null | undefined, how: "more" | "none"): { readonly settings: Readonly<Record<string, SettingValue>>; readonly stopSteps?: Readonly<Record<string, number>> } {
  const stop = stopOf(chat, cause), setting = cause ? chosenFor(cause) : undefined;
  if (!stop?.holds || setting === undefined) throw new NativeTaskServiceError("NO_STOP", 409, "This chat is not stopped at a limit. Write your next message.");
  if (stop.fixed) throw new NativeTaskServiceError("SET_BY_ORGANISATION", 403, "Your organisation set this limit for this computer. A new chat begins at zero.");
  const { [setting]: now, ...others } = chat.settings ?? {};
  if (how === "none") return { settings: others };
  if (stop.more === undefined) throw new NativeTaskServiceError("STOP_UNCOUNTED", 409, "A larger limit does not help this chat. Go on without the limit, or start a new chat.");
  return { settings: { ...others, [setting]: Math.round((Number(now) + stop.more) * 100) / 100 }, stopSteps: { ...chat.stopSteps, [setting]: stop.more } };
}
