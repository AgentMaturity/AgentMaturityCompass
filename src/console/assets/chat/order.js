// The order of a person's list of chats, and what of it is shown. Nothing here knows the page or the server.
import { dayOf } from "./turns.js";

/** The menu "Show". The setting list.order (src/settings/register/chats.ts) has the same choices. */
export const ORDERS = { days: "By day", name: "By name", ai: "By AI", copies: "Copies below their chat", project: "By project" };
export const FILTERS = { all: "All chats", waits: "Only what waits for a yes", news: "Only new answers", folder: "Only with a folder" };

const newestFirst = (one, two) => two.at - one.at;
const byName = new Intl.Collator("en-GB", { numeric: true, sensitivity: "base" });

/** Each chat with its copies behind it. `below`: how deep a copy stands. A family stands where its newest chat would. */
function withCopies(rows) {
  const here = new Set(rows.map(({ task }) => task.taskId)), isCopy = ({ task }) => task.forkedFrom !== task.taskId && here.has(task.forkedFrom);
  const family = (row, below) => [{ ...row, below }, ...rows.filter((one) => isCopy(one) && one.task.forkedFrom === row.task.taskId)
    .sort(newestFirst).flatMap((one) => family(one, below + 1))];
  return rows.filter((row) => !isCopy(row)).map((row) => family(row, 0)).map((all) => ({ all, at: Math.max(...all.map(({ at }) => at)) }))
    .sort(newestFirst).flatMap(({ all, at }) => all.map((row) => ({ ...row, day: at })));
}

/**
 * The list under its headings: [{ title, rows: [{ task, below? }] }]. Pinned chats stand at the top in every order.
 * @param {object[]} chats
 * @param {string | undefined} order one of ORDERS, by day when nobody chose
 * @param {{ pinned: (task: object) => boolean, name: (task: object) => string, ai: (task: object) => string, project?: (task: object) => string }} about
 */
export function groupsOf(chats, order, { pinned, name, ai, project = () => "" }) {
  const rows = chats.map((task) => ({ task, at: task.updatedAt })).sort(newestFirst);
  const top = rows.filter(({ task }) => pinned(task)), rest = rows.filter(({ task }) => !pinned(task));
  const sorted = order === "name" ? rest.sort((one, two) => byName.compare(name(one.task), name(two.task))) : order === "copies" ? withCopies(rest)
    : order === "project" ? [...rest.filter(({ task }) => project(task)), ...rest.filter(({ task }) => !project(task))] : rest;
  const heading = order === "name" ? () => ORDERS.name : order === "ai" ? ({ task }) => ai(task) : order === "project" ? ({ task }) => project(task) || "No project" : ({ day, at }) => dayOf(day ?? at);
  const titles = [...new Set(sorted.map(heading))];
  return [...(top.length > 0 ? [{ title: "Pinned", rows: top }] : []), ...titles.map((title) => ({ title, rows: sorted.filter((row) => heading(row) === title) }))];
}
