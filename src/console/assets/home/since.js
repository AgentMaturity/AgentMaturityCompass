// Home: "Since you were here". What ended, ran out, changed or got another score while the person was away, counted from the
// signed records. No AI writes here, and no words of a chat stand here. look/visit.js knows how long the person was away.
import { apiGet, apiNativeRequest } from "../api.js";
import { agents } from "../agents/facts.js";
import { reportedLevel } from "../firstScore.js";
import { fill, html } from "../look/html.js";
import { day as dayOf } from "../look/dates.js";
import { btn } from "../look/kit.js";
import { gotIt, timeAway } from "../look/visit.js";
import { agentUrl, clock } from "./facts.js";
import { read } from "./read.js";

const DAY = 86_400_000;
const CHATS = 20, SCORES = 3; // so many are read one by one. With more chats AMC says that the number may be too low
const some = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "today at 08:10", "yesterday at 18:40", "on 21 December at 18:40" */
export function when(ts, now) {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const day = ts >= midnight ? "today" : ts >= new Date(midnight).setDate(new Date(midnight).getDate() - 1) ? "yesterday"
    : `on ${dayOf(ts, { year: false })}`;
  return `${day} at ${clock(ts)}`;
}

/* ---- the words ---- */

const page = (name, query) => { const words = String(new URLSearchParams(query)); return `./${name}${words && `?${words}`}`; };
const chatsOf = ({ agentId, rows }) => page("chat", { ...(agentId !== "default" && { agent: agentId }), ...(rows.length === 1 && { chat: rows[0].taskId }) });
/** Several requests: the search of Approvals, from the first of them on (filtersFrom, approvals/read.js). */
const requestsOf = ({ agentId, rows }) => page("approvals", rows.length === 1 ? { agent: agentId, approval: rows[0].approvalRequestId }
  : { agent: agentId, status: "EXPIRED", after: Math.min(...rows.map((row) => row.createdTs)) });

/** One line about rows of several agents. With one agent the line itself is the link, else each name is one. */
function counted(groups, one, many, to) {
  const n = groups.reduce((sum, { rows }) => sum + rows.length, 0);
  if (n === 0) return [];
  const text = some(n, one, many);
  return groups.length === 1 ? [{ text: `${text}.`, to: to(groups[0]) }]
    : [{ text: `${text}:`, links: groups.map((group) => ({ text: `${group.name} (${group.rows.length})`, to: to(group) })) }];
}

/** @param {{ from: number, answers: object[], ended: object[], changes: number, refused: number, scores: object[] }} data */
export function sinceLines({ from, answers, ended, changes, refused, scores }) {
  const work = [changes > 0 && `Agents changed ${some(changes, "thing")}.`, refused > 0 && `${some(refused, "step was", "steps were")} refused.`].filter(Boolean);
  return [
    ...counted(answers, "answer is ready", "answers are ready", chatsOf),
    ...counted(ended, "request ran out of time", "requests ran out of time", requestsOf),
    ...(work.length > 0 ? [{ text: work.join(" "), to: `./evidence?since=${from}` }] : []),
    ...scores.map(({ agentId, name, before, now }) => ({ text: `The score of ${name}: ${before.toFixed(2)} before, ${now.toFixed(2)} now.`, to: agentUrl(agentId) }))
  ];
}

/** Nothing stands here when nothing happened, or while AMC reads. */
export function sinceCard({ since, now }) {
  const lines = since?.data ? sinceLines(since.data) : [];
  if (lines.length === 0 && !since?.data?.short) return "";
  return html`<section class="h-since" aria-labelledby="homeSinceHead"><header><h2 id="homeSinceHead">Since you were here, ${when(since.from, now)}</h2>${
    btn("Got it", { act: "since-ok", quiet: true })}</header>
    ${lines.length > 0 && html`<ul>${lines.map(({ text, to, links = [] }) => html`<li>${to ? html`<a class="link" href="${to}">${text}</a>`
      : html`${text}${links.map((link) => html` <a class="link" href="${link.to}">${link.text}</a>`)}`}</li>`)}</ul>`}
    ${since.data.short && html`<p class="soft">AMC could not read every record. ${lines.length > 0 ? "These numbers may be too low." : "Look again later."}</p>`}</section>`;
}

/* ---- what it reads ---- */

/** The own chats whose last answer came in that time. A chat also changes when AMC closes it, so its record has the time.
 *  The list does not know how the answer ended after AMC started again. The chat itself does. */
async function answersOf({ agentId, name }, { from, back }, notes) {
  const at = `agentId=${encodeURIComponent(agentId)}`, chat = (id, more) => apiNativeRequest(`/api/v1/native-tasks/${encodeURIComponent(id)}${more}`);
  const good = (task) => [null, "complete"].includes(task.turnEndReason) && !task.failure;
  const { tasks } = await apiNativeRequest(`/api/v1/native-tasks?${at}`);
  const maybe = tasks.filter((task) => task.agentId === agentId && task.updatedAt > from && good(task) && !task.trial && !task.continuedBy
    && task.provider !== "stub" && !["starting", "running", "cancel-requested"].includes(task.state));
  if (maybe.length > CHATS) notes.short = true;
  const rows = [];
  for (const { taskId } of maybe.slice(0, CHATS)) {
    const end = (await chat(taskId, `/timeline?${at}`)).events.findLast(({ type }) => type === "turn/end")?.ts;
    if (!(end > from && end <= back)) continue;
    const { task } = await chat(taskId, `?${at}`);
    if (task.turnEndReason && good(task)) rows.push({ taskId });
  }
  return { agentId, name, rows };
}

/** A request that came shortly before the person left can end after it, so the list begins one day earlier. */
async function endedOf({ agentId, name }, { from, back }, notes) {
  const query = new URLSearchParams({ agentId, status: "EXPIRED", createdAfter: new Date(from - DAY).toISOString(), limit: 200 });
  const { integrity, requests, returned, totalMatched } = await apiGet(`/approvals/requests?${query}`);
  if (integrity?.valid !== true) throw new Error("The list of requests does not check out.");
  if (returned < totalMatched) notes.short = true;
  return { agentId, name, rows: requests.filter(({ expiresTs }) => expiresTs > from && expiresTs <= back) };
}

/** The server compares the two newest scores and checks both records. A pair that it does not pass has no line. */
async function scoreOf({ agentId, name }, { from, back }, s) {
  const { assessment } = await read("assessment", { ...s, id: agentId });
  const { latest, comparison, confirmed } = assessment ?? {}, now = reportedLevel(latest);
  return now === null || confirmed === false || comparison?.kind !== "comparable" || !Number.isFinite(comparison.previousLevel)
    || !(latest.ts > from && latest.ts <= back) ? [] : [{ agentId, name, before: comparison.previousLevel, now }];
}

async function readSince(s, away) {
  const notes = { short: !s.inventory }, { from, back } = away;
  /** What this person may not see is left out. What cannot be read makes the numbers too low, and AMC says so. */
  const attempt = async (work) => {
    try { return await work(); } catch (error) {
      if (error?.status === 401) throw error;
      if (error?.status !== 403) notes.short = true;
      return null;
    }
  };
  const work = await attempt(async () => (await apiGet(`/api/v1/console/today?since=${from}&until=${back}`)).data);
  if (work?.complete === false) notes.short = true;
  const known = agents(s), named = (id) => ({ agentId: id, name: known.find((a) => a.agentId === id)?.name ?? id });
  const answers = [], ended = [], scores = [];
  for (const { agentId } of work?.agents ?? []) answers.push(await attempt(() => answersOf(named(agentId), away, notes)));
  // A request leaves a record of its agent, so an agent without one since the day before has none that ran out.
  const asking = known.filter(({ lastSeenTs }) => !s.inventory?.lastSeenKnown || lastSeenTs > from - DAY);
  for (const agent of asking) ended.push(await attempt(() => endedOf(agent, away, notes)));
  const newest = known.filter(({ watched }) => !watched).toSorted((a, b) => (b.lastSeenTs ?? 0) - (a.lastSeenTs ?? 0)).slice(0, SCORES);
  for (const agent of newest) scores.push(...await attempt(() => scoreOf(agent, away, s)) ?? []);
  const total = (field) => (work?.agents ?? []).reduce((sum, row) => sum + row[field], 0);
  const filled = (groups) => groups.filter((group) => group?.rows.length > 0);
  return { from, answers: filled(answers), ended: filled(ended), changes: total("changes"), refused: total("refused"), scores, short: notes.short };
}

/**
 * After every drawing of Home. It reads once for each time away, and only when the page has everything else: `runtime` is
 * the last thing that home.js asks for, and several of these answers check the same records.
 */
export async function tellSince(api) {
  const { state } = api, away = timeAway();
  if (!away || state.since?.from === away.from || state.runtime === undefined || state.offline || state.signedOut) return;
  api.set({ since: away });
  const data = await readSince(state, away).catch(() => null);
  if (!data || api.state.since?.from !== away.from) return;
  api.set({ since: { ...away, data } });
  const place = document.getElementById("homeSince");
  if (place) fill(place, html`${sinceCard(api.state)}`);
}

export const sinceActs = {
  "since-ok"(_, __, api) {
    gotIt();
    api.draw({ since: null });
  }
};
