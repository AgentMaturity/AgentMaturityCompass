// What works at this moment, over all agents: chats with their helpers, and the commands that go on in the background.
// Another person's work has no name and no number here: AMC does not send them.
import { clock, demo, stamp } from "../home/facts.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { enc, get, problem, role, send } from "./common.js";
import { active } from "./facts.js";

const LOOK_AGAIN = 15000; // milliseconds; AMC reads the records again when something was added to them
const SOON = [1000, 3000, 6000];
const tasksAt = "/api/v1/native-tasks", UNKNOWN = "AMC cannot tell whether this still works.";

/** The list, with what AMC knows about the person's own chats. Null when AMC could not look. */
export async function readNow() {
  const work = await get("/api/v1/runtime/now").catch(() => null), chats = {};
  const mine = new Set((work?.tasks ?? []).filter(t => t.taskId).map(t => t.agentId));
  for (const id of mine) for (const chat of (await get(tasksAt + "?agentId=" + enc(id)).catch(() => null))?.tasks ?? []) chats[chat.taskId] = chat;
  return { work: work && { ...work, chats } };
}

/** One entry for each run that works or perhaps works. A run that ended is not here, and AMC never guesses that one ended. */
export function nowRows({ tasks, actions, chats = {} }) {
  const commands = actions.filter(a => a.command && a.alive !== false), known = new Set(tasks.map(t => t.taskId).filter(Boolean));
  return [...tasks.filter(t => !["watched", "released"].includes(t.state)).flatMap(task => {
    const chat = chats[task.taskId], own = task.taskId ? commands.filter(a => a.taskId === task.taskId) : [];
    // The program of the person's own chat knows more than its record.
    const works = chat ? active(chat) : task.alive === true || task.state === "starting" ? true : task.state === "unknown" && "unknown";
    return works || own.length || task.helpers.length ? [{ task, chat, works, commands: own }] : [];
  }), ...commands.filter(a => !known.has(a.taskId)).map(command => ({ command }))];
}

const nameOf = (s, id) => s.inventory?.agents?.find(a => a.agentId === id)?.agentName || id;
const since = (ts, now) => Number.isFinite(ts) ? " · since " + (new Date(ts).toDateString() === new Date(now).toDateString() ? clock(ts) : stamp(ts)) : "";
const stop = (act, val, what) => html`<button type="button" class="btn" id="${act}-${val.replace(" ", "-")}" data-act="${act}" data-val="${val}">Stop<span class="sr"> ${what}</span></button>`;
const line = (name, words, button) => html`<li><p><strong>${name}</strong><span>${words}</span></p>${button}</li>`;

function entry(s, may, { task, chat, works, commands, command }) {
  if (command) return line("A command in the background", nameOf(s, command.agentId) + since(command.startedTs, s.now) + (command.alive === true ? "" : ". " + UNKNOWN));
  const named = !chat?.settings?.["chat.private"] && chat?.title, title = (chat?.settings?.["chat.private"] ? "Your private chat" : chat?.title) || (task.mine ? "Your chat" : task.chat ? "A chat of another person" : "A run from a terminal or another program");
  const words = nameOf(s, task.agentId) + since(task.sinceTs ?? task.startedTs, s.now) + (task.detached ? " · works without its page" : "")
    + (works === "unknown" ? ". " + UNKNOWN : chat?.state === "cancel-requested" ? ". It stops now." : works ? "" : ". The answer is there.");
  return html`${line(chat ? html`<a href="./chat?agent=${enc(task.agentId)}&amp;chat=${enc(task.taskId)}"><bdi${named && html` data-named`}>${title}</bdi></a>` : title, words,
    may && chat && works === true && chat.state !== "cancel-requested" && stop("stopWork", task.taskId, title))}
    ${task.helpers.map(h => line(html`Helper${h.name && html` <bdi>${h.name}</bdi>`}`, "Helps with the work above" + since(h.startedTs, s.now),
      may && chat && works === true && stop("stopOne", task.taskId + " " + h.id, "helper " + h.name)))}
    ${commands.map((c, i) => line("A command in the background", `Stop ends this command together with its chat${since(c.startedTs, s.now)}.${c.alive === true ? "" : " " + UNKNOWN}`,
      may && chat && i === 0 && stop("endChat", task.taskId, "the command and its chat")))}`;
}

export function now(s) {
  if (s.work === undefined) return "";
  const rows = s.work && nowRows(s.work), may = !demo(s.me) && !s.me?.thisComputer; // also while nothing else may change here
  return html`<section class="r-working" aria-labelledby="now-title"><h2 id="now-title">Now</h2>
    ${!rows ? html`<p>AMC could not check what works now. Look again.</p>`
    : !rows.length ? html`<p>Nothing works at this moment.</p>` : html`<ul>${rows.map(row => entry(s, may, row))}</ul>`}
    ${rows && !s.work.complete && html`<p>AMC could not read every record, so a run can be missing here.</p>`}
    ${rows?.some(row => !row.chat) && role(s, "OWNER") && html`<p>${btn("Stop every agent", { to: "./stop-all", quiet: true })}</p>`}
    ${s.work?.unknownEnds > 0 && html`<p class="pro">${s.work.unknownEnds} steps have no recorded end.</p>`}</section>`;
}

const facts = work => work && JSON.stringify([nowRows(work), work.complete, work.unknownEnds]);
/** Looks again. Only a change draws, so the place of the keyboard stays. */
async function look(api) {
  if (document.hidden || api.state.work === undefined || api.state.writing || api.state.signedOut || document.querySelector("dialog[open]")) return;
  const before = api.state.work, { work } = await readNow();
  if (api.state.work === before && !api.state.writing && facts(work) !== facts(before)) api.draw({ work, now: Date.now() });
}
export function watchNow(api) {
  const timer = setInterval(look, LOOK_AGAIN, api);
  return () => clearInterval(timer);
}

async function stopping(api, taskId, address, message) {
  const chat = api.state.work?.chats[taskId];
  if (!chat || api.state.writing) return;
  api.set({ writing: true });
  try { await send(api, `${tasksAt}/${enc(taskId)}/${address}?agentId=${enc(chat.agentId)}`, { expectedRevision: chat.revision }); }
  catch (e) { message = ["HELPER_FINISHED", "TASK_CHANGED"].includes(e.code) ? e.message : problem(e); }
  if (!api.me) return;
  api.draw({ writing: false, message, ...await readNow(), now: Date.now() });
  for (const soon of SOON) setTimeout(look, soon, api); // the work needs a moment to end
}
export const nowActs = {
  stopWork: (id, _, api) => stopping(api, id, "cancel", "Asked to stop. The line goes away when the work has ended."),
  stopOne: (val, _, api) => { const [id, helper] = val.split(" "); return stopping(api, id, `helpers/${enc(helper)}/stop`, "Asked this helper to stop. The chat goes on."); },
  endChat: (id, _, api) => stopping(api, id, "release", "The command and its chat have ended. Send a message in the chat to go on.")
};
