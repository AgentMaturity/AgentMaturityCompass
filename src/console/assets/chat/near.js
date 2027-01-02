// What a long answer took, and one sentence when a limit is nearly used up.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";

const LONG = 8; // steps up to here are no long task
const HOUSE = html`<a href="./house-rules">An owner can change this in House rules.</a>`;
const WORDS = {
  requests: (n) => html`${n} percent of the questions to an AI for today are used. ${HOUSE}`,
  tokens: (n) => html`${n} percent of the tokens for today are used. ${HOUSE}`,
  dollars: (n) => html`${n} percent of the dollars for today are used. ${HOUSE}`,
  actions: (n) => html`${n} percent of one kind of step with tools for today is used. ${HOUSE}`,
  month: (n) => html`You used ${n} percent of your own limit for this month. <a href="./settings#limit.month-usd">Change it in Settings.</a>`,
  chat: (n) => html`This chat used ${n} percent of the price that you chose for it.`
};

/** Each limit is told once a day, and the price of a chat once in the chat. */
export function tellOnce({ taskId, near }) {
  if (!near || near.percent >= 100 || !Object.hasOwn(WORDS, near.what)) return null;
  const key = `amc.near.${near.what}`, now = near.what === "chat" ? taskId : new Date().toDateString();
  try {
    if (localStorage.getItem(key) === now) return null;
    localStorage.setItem(key, now);
  } catch { /* without a store it is told after each answer */ }
  return near;
}

export const nearLine = (near) => near && html`<p class="c-note" role="status">${ico("alert", 18)}<span>${WORDS[near.what](near.percent)}</span></p>`;

export const earlierAnswers = (count) => `${count} earlier answer${count === 1 ? "" : "s"}`;
export function noLongerSees(omissions, latestForm = 0) {
  const count = omissions.reduce((sum, one) => sum + one.count, 0);
  const lost = omissions.findLast(one => one.shortForm);
  if (lost) {
    const which = lost === omissions.at(-1) && lost.message >= latestForm ? "the" : "an earlier";
    return `The AI no longer sees ${which} short form of this chat${count ? ` and ${earlierAnswers(count)}` : ""}. The record and the chat on screen keep everything.`;
  }
  return `The AI no longer sees ${earlierAnswers(count)}. The record and the chat on screen keep every answer.`;
}

/** Each notice stays with the answer that needed the steps or the room. */
export function longLine({ memory }, { n }) {
  const steps = n && memory?.long?.find(({ message }) => message === n)?.steps;
  const lost = memory?.answersLeftOut;
  const notice = n && lost?.some(({ message }) => message === n)
    ? html`<p class="c-note">${ico("memory", 18)}<span>${noLongerSees(lost.filter(({ message }) => message <= n))}</span></p>` : "";
  if (!steps || steps <= LONG) return notice;
  const times = memory.shortened.filter(({ message }) => message === n).length;
  return html`${notice}<p class="c-note">${ico("toolbox", 18)}<span>This answer took ${steps} steps.${times > 0 && ` AMC shortened its memory ${times === 1 ? "once" : `${times} times`}.`}</span></p>`;
}
