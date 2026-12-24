// The chats of this browser in which an AI still answers, so that every page of AMC can say when one is ready. The chat page
// notes a chat when it begins to follow it (chat/flow.js) and takes it out at the end or after Stop. notices.js asks for the
// ones that ended meanwhile. The note holds the agent and the number of the chat, and no words.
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

/** The example has made-up answers, and the Mac app has notices of its own. */
export function note(agent, id) {
  const me = getCurrentUser();
  if (me && me.userId !== "local-demo" && !macApp()) keep([...noted().filter((one) => one.id !== id), { agent, id }]);
}
export function unnote(id) {
  const all = noted(), others = all.filter((one) => one.id !== id);
  if (others.length < all.length) keep(others);
}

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

/** The noted chats that nobody writes in any more, as chat/flow.js tells them. They are not noted after that. */
export async function endedChats() {
  const all = noted();
  if (all.length === 0) return [];
  const [{ writing }, { endedBadly }] = await Promise.all([import("../chat/live.js"), import("../chat/fails.js")]);
  const found = await Promise.all([...new Set(all.map(({ agent }) => agent))].map(async (agent) => {
    const ids = all.filter((one) => one.agent === agent).map(({ id }) => id);
    const tasks = await tasksOf(agent, ids).catch(() => null);
    if (!tasks) return []; // AMC does not answer now
    return ids.flatMap((id) => {
      const task = tasks.find(({ taskId }) => taskId === id);
      if (task && writing(task)) return [];
      unnote(id);
      return task ? [{ id, revision: task.revision, ok: !endedBadly(task) && !["stopped", "failed"].includes(task.state) && task.turnEndReason !== "cancelled",
        needs: Boolean(task.handed), path: pathOf(agent, id), name: task.named === true ? task.title : "" }] : [];
    });
  }));
  return found.flat();
}
