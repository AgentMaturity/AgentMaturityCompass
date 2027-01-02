// A plan in words, and the form in values. Nothing here knows the page or the server.
import { companyOf, goesTo, known, madeUp, modelOf, onThisComputer, recall, same } from "../chat/ais.js";
import { clock, day as dayOf } from "../look/dates.js";
import { html } from "../look/html.js";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WORKING = "1,2,3,4,5";
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0].map(day => [String(day), DAYS[day]]);
export const HOURS = [1, 2, 3, 4, 6, 8, 12, 24];
export const KINDS = [["once", "Once"], ["every-day", "Every day"], ["working", "Working days"], ["week", "One day of the week"], ["hours", "Every few hours"]];

const zoneHere = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;
/** "2026-12-25 08:00", as the clock of that place shows it. The fields for a day and a time take the two halves. */
const wall = (at, timeZone) => new Date(at).toLocaleString("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" });
const dayField = (at, timeZone) => wall(at, timeZone).slice(0, 10);
const timeField = (at, timeZone) => wall(at, timeZone).slice(11);
/** The day and the time as the clock of that place shows them, in the form that the person chose (look/dates.js). */
const daySaid = date => dayOf(`${date}T12:00:00`, { name: true }), timeSaid = time => clock(`2026-01-01T${time}:00`);
export const dayWords = (at, timeZone) => daySaid(dayField(at, timeZone));
const two = n => String(n).padStart(2, "0");
export const every = (n, one) => n === 1 ? `Every ${one}` : `Every ${n} ${one}s`;

/** When a plan asks. The place of the clock stands there only when it is not the one of this computer. */
export function whenWords({ when, timeZone }) {
  const place = timeZone && timeZone !== zoneHere() ? ` (${timeZone})` : "";
  if (when.kind === "every") return when.ms % HOUR === 0 ? every(when.ms / HOUR, "hour") : every(Math.round(when.ms / 60_000), "minute");
  if (when.kind === "once") return `Once, on ${dayWords(when.at, timeZone)} at ${timeSaid(timeField(when.at, timeZone))}${place}`;
  const days = when.days.length === 7 ? "Every day" : when.days.join() === WORKING ? "Every working day" : `Every ${when.days.map(day => DAYS[day]).join(", ")}`;
  return `${days} at ${timeSaid(`${two(when.hour)}:${two(when.minute)}`)}${place}`;
}

const times = n => n === 1 ? "once" : `${n} times`;

/* ---- the AIs ---- */

/** What a person can choose at once: the AI of the chat that the question comes from, the AIs of this browser, both when they may answer alone, and those that the server names. */
export function choices(ais, plan, asked) {
  const own = plan ? [known(plan)] : [], usable = [...asked ? [known(asked)] : [], ...recall()].filter(ai => !madeUp(ai) && ais.some(row => row.id === ai.provider));
  const named = ais.flatMap(({ id, models }) => models.map(({ id: model, name }) => ({ ...known({ provider: id, model }), name })));
  return [...own, ...usable, ...named].filter((ai, index, all) => all.findIndex(one => same(one, ai)) === index);
}
export const aiName = ai => madeUp(ai) || modelOf(ai) === companyOf(ai) ? modelOf(ai) : `${modelOf(ai)}, ${companyOf(ai)}`;
/** Where the question goes, and that it can cost money unless nothing leaves this computer. */
export const costWords = ai => `${goesTo(ai)}${onThisComputer(ai) && ai.leaves !== true ? "" : " Each answer can cost money."}`;

/* ---- the form ---- */

/** The fields as they stand when the form opens: a new plan, or the one that a person changes. */
export function fieldsOf(plan, question = "", agentId = "default", now = Date.now()) {
  const timeZone = plan?.timeZone ?? zoneHere();
  const base = { id: plan?.id ?? null, question: plan?.question ?? question, agentId: plan?.agentId ?? agentId, timeZone, kind: "every-day", day: dayField(now + DAY, timeZone),
    weekday: "1", time: "08:00", hours: 6, until: dayField(now + 30 * DAY, timeZone), times: 30, maxTokens: plan?.maxTokens ?? null, days: null, folder: Boolean(plan?.reads), maxSteps: plan?.reads?.maxSteps ?? null };
  if (!plan) return base;
  // A day that is over is no answer to "until when", so the form offers a new one.
  const { when } = plan, last = { times: plan.times, ...(plan.until > now && { until: dayField(plan.until, timeZone) }) };
  if (when.kind === "once") return { ...base, kind: "once", ...(when.at > now && { day: dayField(when.at, timeZone) }), time: timeField(when.at, timeZone) };
  if (when.kind === "every") return { ...base, ...last, kind: "hours", hours: when.ms / HOUR };
  const time = `${two(when.hour)}:${two(when.minute)}`, days = when.days.join();
  const kind = when.days.length === 7 ? "every-day" : days === WORKING ? "working" : when.days.length === 1 ? "week" : "own";
  return { ...base, ...last, kind, time, days: when.days, weekday: String(when.days[0]) };
}

/** The body for the server, without the password. `ais` is the list that the form offered. */
export function bodyOf(data, { fields, ais, digest }) {
  const kind = data.get("kind"), time = data.get("time"), number = name => data.get(name) ? Number(data.get(name)) : null, ai = ais[Number(data.get("ai"))];
  const days = { "every-day": [0, 1, 2, 3, 4, 5, 6], working: [1, 2, 3, 4, 5], week: [Number(data.get("weekday"))], own: fields.days };
  const when = kind === "once" ? { kind, day: data.get("day"), time } : kind === "hours" ? { kind, hours: Number(data.get("hours")) } : { kind: "days", days: days[kind], time };
  return { digest, ...(fields.id && { id: fields.id }), ...(data.get("folder") && { readsFolder: true, maxSteps: number("maxSteps") }), agentId: data.get("agentId").trim(), question: data.get("question"), provider: ai.provider, model: ai.model ?? null, maxTokens: number("maxTokens"),
    timeZone: data.get("timeZone").trim(), when, until: kind === "once" ? null : data.get("until") || null, times: kind === "once" ? null : number("times") };
}

/** What the tick means. An owner reads it in the form, and again before the password. The sentence of goesTo() stands beside it. */
export const filesWords = (folder, steps) => html`It may open files of the folder <bdi data-named>${folder}</bdi>, and it changes none of them. What it reads goes the same way as your words. One answer then takes several requests, ${steps} at most.`;

const chosenDay = day => day ? daySaid(day) : "a day that you choose";
/** One or two sentences that say what a person is about to sign. */
export function promise({ when, until, times: most, timeZone }) {
  const said = when.kind === "hours" ? every(when.hours, "hour") : when.kind === "once" ? `Once, on ${chosenDay(when.day)} at ${timeSaid(when.time)}`
    : whenWords({ when: { kind: "days", days: when.days, hour: Number(when.time.slice(0, 2)), minute: Number(when.time.slice(3)) }, timeZone });
  return `${said}.${when.kind === "once" ? "" : ` ${most ? `At most ${times(most)}` : "Say how many times"}, until ${chosenDay(until)}.`}`;
}
