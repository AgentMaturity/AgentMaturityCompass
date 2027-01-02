// The chats of this browser in which an AI still answers, so that every page of AMC can say when one is ready. The chat page
// notes a chat when it begins to follow it (chat/flow.js) and takes it out at the end or after Stop. notices.js asks how they
// go on. The note holds the agent, the numbers of the chat and of its answer, and the time. It holds no words.
import { apiNativeRequest, getCurrentUser, withBase } from "../api.js";
import { store } from "../shell.js";
import { macApp } from "./parts/account.js";

const MOST = 20, HELPER = "program:";
const key = () => `amc-news-chats ${withBase("/")} ${getCurrentUser()?.userId}`;

function noted() {
  try {
    const all = JSON.parse(localStorage.getItem(key()) ?? "[]");
    return Array.isArray(all) ? all.filter((one) => typeof one?.id === "string" && typeof one.agent === "string") : [];
  } catch { return []; }
}
const keep = (all) => store(key(), all.length > 0 ? JSON.stringify(all.slice(-MOST)) : null);

/** The example has made-up answers, and the Mac app has notices of its own. The time goes on for the same answer, also when the
 *  page was loaded again. The next answer of the chat, by its revision, begins anew. */
export function note(agent, id, revision) {
  const me = getCurrentUser();
  if (!me || me.userId === "local-demo" || macApp()) return;
  const all = noted(), old = all.find((one) => one.id === id), at = old?.revision === revision && old.at || Date.now();
  keep([...all.filter((one) => one.id !== id), { agent, id, revision, at }]);
}
export function unnote(id) {
  const all = noted(), others = all.filter((one) => one.id !== id);
  if (others.length < all.length) keep(others);
}

/** The name for a notice: only one that a person gave. Any other one holds words of the chat, and a private chat has none outside AMC. */
export const givenName = (task) => task.named === true && task.settings?.["chat.private"] !== true ? task.title : "";

/** One reading for each agent. A chat of a helper program is read by itself: AMC ends its answer when no page follows it.
 *  One that cannot be read now counts as still running, so that it does not stand in the way of the others. */
async function tasksOf(agent, ids) {
  const native = ids.some((id) => !id.startsWith(HELPER))
    ? (await apiNativeRequest(`/api/v1/native-tasks?agentId=${encodeURIComponent(agent)}`)).tasks : [];
  const helpers = await Promise.all(ids.filter((id) => id.startsWith(HELPER)).map(async (id) => {
    try {
      const { task } = await apiNativeRequest(`/api/v1/program-chats/${encodeURIComponent(id.slice(HELPER.length))}?cursor=99999`);
      return { ...task, taskId: id };
    } catch (error) {
      return [403, 404].includes(error?.status) ? null : { taskId: id, state: "running" };
    }
  }));
  return [...native, ...helpers.filter(Boolean)];
}

const pathOf = (agent, id) => `./chat?${new URLSearchParams({ ...(agent !== "default" && { agent }), chat: id.replace(HELPER, "") })}`;

/** The noted chats. `busy`: an AI still answers there, since `at`. The others ended, as chat/flow.js tells them, and are not
 *  noted after that. */
export async function readNoted() {
  const all = noted();
  if (all.length === 0) return [];
  const [{ writing }, { endedBadly }] = await Promise.all([import("../chat/live.js"), import("../chat/fails.js")]);
  const found = await Promise.all([...new Set(all.map(({ agent }) => agent))].map(async (agent) => {
    const ids = all.filter((one) => one.agent === agent).map(({ id }) => id);
    const tasks = await tasksOf(agent, ids).catch(() => null);
    if (!tasks) return []; // AMC does not answer now
    return ids.flatMap((id) => {
      const task = tasks.find(({ taskId }) => taskId === id);
      const known = task && { id, revision: task.revision, path: pathOf(agent, id), name: givenName(task) };
      if (known && task.revision === undefined) return []; // it could not be read now
      if (known && writing(task)) {
        note(agent, id, task.revision); // a message that waited went out, and its answer is another one
        return [{ ...known, busy: true, agent, at: noted().find((one) => one.id === id)?.at ?? Date.now(), asks: task.approvals?.length > 0 }];
      }
      unnote(id);
      return known ? [{ ...known, ok: !endedBadly(task) && !task.stop && !["stopped", "failed"].includes(task.state) && task.turnEndReason !== "cancelled",
        needs: Boolean(task.handed) }] : [];
    });
  }));
  return found.flat();
}

/** What a long answer did so far, as "14 steps: 5 reads, 3 changes", or "". Counts only: a step can name files and commands.
 *  A chat of a helper program tells no steps. */
export async function stepsSoFar({ agent, id }) {
  if (id.startsWith(HELPER)) return "";
  const [{ events, task }, { turnsOf }, { summary }] = await Promise.all([
    apiNativeRequest(`/api/v1/native-tasks/${encodeURIComponent(id)}?agentId=${encodeURIComponent(agent)}`), import("../chat/turns.js"), import("../chat/workFacts.js")]);
  const steps = turnsOf(events, task).at(-1)?.steps ?? [];
  return steps.length > 0 ? `${task.droppedEvents > 0 ? "at least " : ""}${summary(steps).replace(" · ", ": ")}` : "";
}
