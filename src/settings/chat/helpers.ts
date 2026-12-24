import { settingsFrom } from "../settingsStore.js";
import type { ChatAi, ChatOptions, Choices } from "./option.js";

/** Why this chat has no helpers, or null. */
const refusal = ({ tools, noHelpers }: ChatAi): string | null =>
  tools !== "workspace" ? "Helpers read the files of a folder. Start a chat with a folder first." : noHelpers ?? null;

const only = <V extends boolean | number | string>(value: V, why: string) => ({ values: [value], known: [value], needs: value, why });
/** Without helpers the switch says why, and the other three would only stand in the way. */
const absent = <V extends number | string>(value: V) => ({ ...only(value, "Helpers cannot work in this chat."), never: true as const });
/** A helper ends before the answer does, so that the AI can still use what the others found. */
function minutes({ answerMinutes = 60 }: ChatAi) {
  const most = Math.max(1, answerMinutes - 1), values = Array.from({ length: most }, (_, index) => index + 1);
  const why = `One answer may take ${answerMinutes} minutes here, so a helper gets at most ${most}.`;
  return most < 5 ? only(most, why) : { values, known: values, why };
}

// The program of the chat reads these from the chat's signed record (src/studio/helpersOfChat.ts). None is an option of its start.
const nothing = (): Record<string, never> => ({});
export const HELPERS: ChatOptions = {
  "chat.helpers": { takes: ai => { const why = refusal(ai); return why === null ? undefined : only(false, why); }, program: nothing },
  "chat.helpers.may": { takes: ai => refusal(ai) === null ? undefined : absent("read"), program: nothing },
  "chat.helpers.at-once": { takes: ai => refusal(ai) === null ? undefined : absent(3), program: nothing },
  "chat.helpers.minutes": { takes: ai => refusal(ai) === null ? minutes(ai) : absent(5), program: nothing }
};

export interface HelperLimits {
  readonly atOnce: number; readonly minutes: number;
  /** `read`: only what reads. `chat`: what the chat itself may do, with the same questions. */
  readonly may: "read" | "chat";
}

/** What the signed record of a chat says about helpers, or null when nobody switched them on. */
export function helperLimits(recorded: Choices): HelperLimits | null {
  const chosen = settingsFrom(recorded, {});
  return chosen.get("chat.helpers") ? { atOnce: chosen.get("chat.helpers.at-once"), minutes: chosen.get("chat.helpers.minutes"),
    may: chosen.get("chat.helpers.may") } : null;
}
