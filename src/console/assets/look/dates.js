// Dates and times on the pages, in one form everywhere: the order and the clock that the person chose ("Order of a date"
// and "Clock" in the settings, both on the root element), else the ones of this computer. The words stay English.
// The month is a word, or the year stands first, so nobody can take 5 December for 12 May. For the pages only: a signed
// record keeps its exact world time. Without a page, as in a test, the day stands first and the clock has 24 hours.
//
//   clock(at)   18:13                         stamp(at)   24 Dec 2026, 18:13
//   day(at)     24 December 2026              exact(at)   24 December 2026, 18:13:05 (Central European Standard Time)
const month = { long: new Intl.DateTimeFormat("en-GB", { month: "long" }), short: new Intl.DateTimeFormat("en-GB", { month: "short" }) };
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long" });
const zone = new Intl.DateTimeFormat("en-GB", { timeZoneName: "long" });
const two = (number) => String(number).padStart(2, "0");
const known = (at) => at !== null && at !== undefined && at !== "" && Number.isFinite(new Date(at).getTime());

/** What this computer does: does the day, the month or the year stand first, and does its clock have 24 hours? */
let computer;
const ofComputer = () => computer ??= {
  order: new Intl.DateTimeFormat(undefined, { dateStyle: "short" }).formatToParts(0).find(({ type }) => ["day", "month", "year"].includes(type))?.type ?? "day",
  clock: /^h2/.test(new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hourCycle ?? "h23") ? "24h" : "12h"
};
function wish(name, choices, atRest) {
  const chosen = globalThis.document?.documentElement?.dataset;
  if (!chosen) return atRest;
  const value = chosen[{ order: "lookDateOrder", clock: "lookClock" }[name]];
  return choices.includes(value) ? value : ofComputer()[name];
}

/** With 12 hours a space that never breaks stands before AM and PM. */
export function clock(at, { seconds = false } = {}) {
  if (!known(at)) return "time unknown";
  const time = new Date(at), hour = time.getHours(), rest = `:${two(time.getMinutes())}${seconds ? `:${two(time.getSeconds())}` : ""}`;
  return wish("clock", ["24h", "12h"], "24h") === "24h" ? two(hour) + rest : `${hour % 12 || 12}${rest}\u00a0${hour < 12 ? "AM" : "PM"}`;
}

/** `year: false` leaves the year out where it is plain. `name` puts the day of the week in front. */
export function day(at, { short = false, year = true, name = false } = {}) {
  if (!known(at)) return "date unknown";
  const date = new Date(at), number = date.getDate(), word = month[short ? "short" : "long"].format(date);
  const order = wish("order", ["day", "month", "year"], "day"), front = name ? weekday.format(date) : "";
  if (order === "year") return `${front && `${front} `}${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(number)}`;
  if (order === "month") return `${front && `${front}, `}${word} ${number}${year ? `, ${date.getFullYear()}` : ""}`;
  return `${front && `${front} `}${number} ${word}${year ? ` ${date.getFullYear()}` : ""}`;
}

export const stamp = (at) => (known(at) ? `${day(at, { short: true })}, ${clock(at)}` : "time unknown");

/** With seconds and the name of the zone, where the moment itself counts. */
export const exact = (at) => (known(at)
  ? `${day(at)}, ${clock(at, { seconds: true })} (${zone.formatToParts(new Date(at)).find(({ type }) => type === "timeZoneName").value})` : "time unknown");
