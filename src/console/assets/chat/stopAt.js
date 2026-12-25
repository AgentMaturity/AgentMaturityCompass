// A chat that stopped at a limit: at the price or the number of tokens that its person chose, or because the AI got stuck.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { again, ask } from "./ask.js";
import { act } from "./server.js";
import { GO_ON } from "./studyWords.js";

const isMoney = ({ condition }) => condition === "max-cost-usd";
const amount = (stop, n) => isMoney(stop) ? `${n.toFixed(2)} dollars` : `${n.toLocaleString("en-US")} tokens`;
/** Why the AI was stopped inside one answer. */
const STUCK = {
  "repeated-call": (n) => `The AI took the same step ${n} times, so AMC stopped it.`,
  "malformed-responses": (n) => `The AI sent ${n} answers that AMC could not read, so AMC stopped it.`,
  denials: (n) => `${n} steps of this answer were refused, so AMC stopped the AI.`,
  "max-turns": () => "This chat reached its number of answers.",
  deadline: () => "This chat reached its longest time."
};

/** A stopped or failed request says nothing about its size. AMC counts it by an estimate on the high side. */
const ABOUT = " AMC counted a request that was stopped or failed by an estimate.";
export const stopWords = (stop) => why(stop) + (stop.about ? ABOUT : "");

function why(stop) {
  if (stop.condition === "month") return stop.unmeasured ? "AMC does not know what one of the steps cost, and you have a limit for a month. So it stopped here."
    : "This answer reached what was left of your limit for the month, so AMC stopped it.";
  if (!stop.holds) return STUCK[stop.condition]?.(stop.at) ?? "AMC stopped it at a limit.";
  if (stop.fixed) return `This chat reached ${amount(stop, stop.at)}, the limit that your organisation set. A new chat begins at zero.`;
  if (stop.unmeasured) return `AMC does not know what one of the steps ${isMoney(stop) ? "cost" : "used"}, so it can no longer hold this chat to your limit of ${amount(stop, stop.at)}. It stopped.`;
  return `This chat went past ${amount(stop, stop.at)}, the limit that you chose.`;
}
/** The first way on: [words, act]. */
export const wayPast = (stop) => stop.fixed ? ["Start a new chat", { act: "new" }] : stop.more ? [`Go on for ${amount(stop, stop.more)} more`, { act: "go-past", val: "more" }] : ["Go on without this limit", { act: "go-past", val: "none" }];

/** The line under the last answer. */
export function stopLine({ stop }, began, readOnly) {
  return html`<div class="c-cut">${ico("stopped", 18)}<span>${stopWords(stop)}</span>${!readOnly && (stop.holds
    ? html`${btn(...wayPast(stop))}${stop.more && btn("Go on without a limit", { act: "go-past", val: "none", quiet: true })}`
    : btn(began ? "Go on" : "Ask again", { act: began ? "go-on" : "again" }))}</div>`;
}

export const stopActs = {
  async "go-past"(how, _, api) {
    const { chat, fail } = api.state;
    const task = await act(chat.task, "go-past", { how });
    if (api.state.chat?.task.taskId !== task.taskId) return;
    api.draw({ chat: { ...api.state.chat, task }, fresh: false });
    if (fail) await again(api); // the words that the limit held back
    else await ask(api, GO_ON);
  }
};
