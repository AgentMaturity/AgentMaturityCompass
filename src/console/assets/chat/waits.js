// While no word of an answer has come: for how long it is quiet, and when AMC asks again. The seconds move by themselves,
// without drawing the page anew.
import { companyOf, known, nameOf } from "./ais.js";

const LONG = 60; // seconds of silence after which the page says that this can be normal
const WHY = {
  busy: ai => `${companyOf(ai)} is busy.`, away: ai => `AMC did not reach ${companyOf(ai)}.`,
  silent: ai => `${nameOf(ai)} stayed silent.`, broken: ai => `The answer of ${nameOf(ai)} broke off.`
};

const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** 72 is "1 minute 12 seconds". */
export function span(seconds) {
  const minutes = Math.floor(seconds / 60), rest = seconds % 60;
  return [minutes > 0 && count(minutes, "minute"), (rest > 0 || minutes === 0) && count(rest, "second")].filter(Boolean).join(" ");
}

/** AMC waits before it asks the AI once more. */
export const asksAgain = task => task?.waiting?.again !== undefined;

/** What stands beside the name of the AI, or "" when AMC waits for nothing that the page knows. */
export function waitWords(task, at = Date.now()) {
  const { waiting } = task ?? {};
  if (!waiting) return "";
  if (!asksAgain(task)) {
    const quiet = Math.max(0, Math.round((at - waiting.since) / 1000));
    return `No word yet. ${span(quiet)}.${quiet >= LONG ? " Hard thinking can take several minutes." : ""}`;
  }
  const left = Math.max(0, Math.ceil((waiting.again - at) / 1000)), { attempt, of } = waiting;
  // AMC's own limit, not a failure of the company, so no try counts.
  if (waiting.reason === "minute") return `Many requests in one minute. AMC goes on ${left > 0 ? `in ${span(left)}` : "now"}.`;
  return `${(WHY[waiting.reason] ?? WHY.busy)(known(task))} AMC asks again ${left > 0 ? `in ${span(left)}` : "now"}. Try ${attempt}${of ? ` of ${of}` : ""}.`;
}

let timer = 0, said = 0;
const shown = id => document.getElementById(id)?.hidden === false;

/** Called after every drawing: moves the seconds beside the name until the first word is there. */
export function moveSeconds(api) {
  clearInterval(timer);
  const place = document.getElementById("c-wait");
  if (!place) return;
  const { other } = place.dataset;
  const move = () => {
    if (!place.isConnected) return clearInterval(timer);
    const task = api.state.chat?.task, again = task?.waiting?.again;
    // Words that are held back, or that this page cannot get one by one, are words all the same.
    const began = document.getElementById("c-live")?.textContent || shown("c-held") || shown("c-complete");
    const text = (!began || asksAgain(task)) && waitWords(task) || (began ? "is writing" : other);
    if (place.textContent !== text) place.textContent = text;
    // A screen reader hears each pause once, and not every second.
    if (again && again !== said) { said = again; api.say(text); }
  };
  move();
  timer = setInterval(move, 1000);
}
