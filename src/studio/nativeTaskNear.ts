/** After an answer: the limit that is nearly used up, when the person wants to hear about it. */
import { evaluateBudgetStatus, type NearestLimit } from "../budgets/budgets.js";
import { settingsOf } from "../settings/settingsStore.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { monthPercent } from "./personMonth.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";

/** `chat`: the price that the person chose for this chat. `month`: their own limit for a month. */
export interface NativeTaskNear { readonly what: NearestLimit["what"] | "chat" | "month"; readonly percent: number }

/** The fullest one. Nothing when it is not near, when nobody wants to hear it, or when AMC cannot count. */
export function nearLimit(workspace: string, chat: Pick<NativeTaskDescriptor, "principalId" | "agentId" | "settings">, spentUsd: number | null): NativeTaskNear | undefined {
  try {
    const from = settingsOf(browserPerson(chat.principalId), { workspace }).get("limit.notice");
    if (from === "never") return undefined;
    const { nearest } = evaluateBudgetStatus(workspace, chat.agentId), price = chat.settings?.["chat.stop-usd"], month = monthPercent(workspace, browserPerson(chat.principalId));
    const all: NativeTaskNear[] = [...(nearest ? [nearest] : []),
      ...(typeof price === "number" && spentUsd !== null ? [{ what: "chat" as const, percent: Math.floor(spentUsd / price * 100) }] : []),
      ...(month === null ? [] : [{ what: "month" as const, percent: month }])];
    return all.filter(({ percent }) => percent >= Number(from)).sort((one, two) => two.percent - one.percent)[0];
  } catch { return undefined; } // the next question says it when the limits cannot be checked
}
