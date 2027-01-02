// When the person was here the last time, on any page of AMC in this browser. A press of a key or a move of the pointer
// counts, an open window does not. After four hours without one the lines "Since you were here" on Home (home/since.js)
// have something to tell. Nothing but times is kept, for one person at one address.
import { getCurrentUser, withBase } from "../api.js";
import { store } from "../shell.js";

const AWAY = 4 * 3600_000, EVERY = 60_000;
const key = () => `amc-visit ${withBase("/")} ${getCurrentUser()?.userId}`;

function kept() {
  try {
    const { seen, from, back } = JSON.parse(localStorage.getItem(key()) ?? "{}");
    return { seen, ...(from < back && back <= Date.now() && { from, back }) };
  } catch { return {}; }
}

/** { from, back }: when they left and when they came again, until they press "Got it". Undefined when they were not away. */
export function timeAway() {
  const { from, back } = kept();
  return from ? { from, back } : undefined;
}
export const gotIt = () => store(key(), JSON.stringify({ seen: Date.now() }));

let noted = 0;
function here() {
  const now = Date.now();
  if (document.hidden || Math.abs(now - noted) < EVERY) return;
  noted = now;
  const { seen, ...away } = kept(), back = now - seen > AWAY;
  store(key(), JSON.stringify({ seen: now, ...(back ? { from: seen, back: now } : away) }));
  if (back) dispatchEvent(new Event("amc-back"));
}

/** frame.js calls it once. Without an account Home shows the welcome, and the example has made-up work. */
export function startVisits(me) {
  if (me.thisComputer || me.userId === "local-demo") return;
  here();
  for (const type of ["pointermove", "pointerdown", "keydown"]) addEventListener(type, here, { passive: true });
}
