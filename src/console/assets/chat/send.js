// One question on its way to an AI. It carries a number, and AMC knows the number again. So the same question can be sent
// a second time when the line broke, and the AI is still asked once.
import { assertNativeTaskRequestSize } from "../nativeTaskSubmission.js";
import { same } from "./ais.js";
import { writing } from "./live.js";
import { waitingLine } from "./requests.js";
import { act, begin, chats, read } from "./server.js";

/** Another window asked something in the same chat, so this page shows an old state of it. */
const movedOn = () => Object.assign(new Error("Another window is using this chat."), { code: "CHAT_MOVED_ON" });

/** This page lets a chat go by itself. Without this word it is the person who pauses the chat (src/studio/nativeTaskPause.ts). */
export const REST = { intent: "rest" };

/** AMC holds four chats open at a time. For a fifth one it lets go the chat that was quiet for the longest time. The words
 *  of that chat stay, and its next question opens it again. */
async function withRoom(work, keep) {
  try {
    return await work();
  } catch (error) {
    if (error?.code !== "NATIVE_CAPACITY") throw error;
    const [quiet] = (await chats()).filter(({ state, taskId }) => (state === "idle" || state === "failed") && taskId !== keep)
      .sort((one, two) => one.updatedAt - two.updatedAt);
    if (!quiet) throw error;
    await act(quiet, "release", REST);
    return work();
  }
}

/** A chat that was let go, or whose last answer failed, has to be opened before it takes a question. `byItself`: nobody pressed
 *  for the question, so AMC opens a chat only when its person did not pause it. */
async function open(task, byItself) {
  if (task.state === "idle") return task;
  const free = task.state === "failed" ? await act(task, "release", REST) : task;
  return withRoom(() => act(free, "resume", byItself && { byItself }), task.taskId);
}

async function turn(task, body) {
  const ready = await open(task, body.byItself);
  try {
    return await act(ready, "turn", body);
  } catch (error) {
    // A chat with a ChatGPT plan stands open for an hour at most. Then AMC looks at the sign-in again, and goes on.
    if (error?.code !== "NATIVE_CHATGPT_SIGN_IN") throw error;
    return act(await open(await act(ready, "release", REST), body.byItself), "turn", body);
  }
}

/** Another AI goes on, or the same one with other settings: AMC copies the chat for it, and the old chat leaves the list.
 *  `beside`: it stays. It stays too when it keeps the steps. `again`: the same question goes out again, so the copy keeps the name. `goes`: how much is copied (turns.js, `along`). */
const copied = (task, { copy, ai, upTo, beside, again, tune, web, takeOver, byItself, goes }) => withRoom(() => act(task, "fork", {
  clientRequestId: copy, ...(goes === "whole" ? { whole: true } : { words: true, ...(upTo !== undefined && { upTo }) }), ...(goes === "written" && { stepsStay: true }),
  provider: ai.provider, ...(ai.model && { model: ai.model }), ...tuned(tune),
  ...(webMoves(web, task) && { tools: web ? "web" : "none" }), ...(!beside && goes !== "written" && { replaces: true }), ...(again && { again: true }), ...(takeOver && { takeOver: true }), ...(byItself && { byItself: true })
}), task.taskId);
/** The choices for this chat (tune.js), as AMC takes them. The faster way is no setting: only a new chat gets it, never a copy. */
export function tuned(tune) {
  const { fast: _, ...settings } = tune ?? {};
  return Object.keys(settings).length > 0 && { settings };
}

/** True when the web goes on or off with the next message. A chat with a folder keeps what it has. */
export const webMoves = (web, task) => typeof web === "boolean" && task.tools !== "workspace" && web !== (task.tools === "web");

/** The settings of folder work do not apply to searches. `search`: the search service of the workspace finds the pages (setup.js).
 *  @param {{ web?: boolean, search?: string | null, folder?: string | null, settings?: object, tune?: Record<string, unknown>, way?: string, wayBefore?: string, mcp?: { names: string[], digest?: string }, setup?: { name: string, fingerprint: string } | null }} sent */
export function startOptions({ web = false, search = null, folder, settings = {}, tune = undefined, way = undefined, wayBefore = undefined, mcp = undefined, setup = null }) {
  // Tool programs without a folder: the AI gets the search that finds their tools, and nothing for files.
  const along = mcp?.names.length > 0 && { ...(!folder && { tools: "workspace", toolsDigest: mcp.digest, toolNames: ["tool_search"] }), mcp: mcp.names };
  if (!web) return { tools: folder ? "workspace" : "none", ...(setup && { setup: { name: setup.name, fingerprint: setup.fingerprint } }), ...(folder && { toolsDigest: folder }), ...along, ...((folder || along) && way && (way === "small" ? { smallChanges: true } : { way, ...(wayBefore && { wayBefore }) })), ...settings, ...tuned(tune), ...(tune?.fast && !settings.detached && { fast: true }) };
  return search ? { tools: "workspace", toolsDigest: search, toolNames: ["web_search"], ...tuned(tune) } : { tools: "web", ...tuned(tune) };
}

/**
 * Sends a question into a chat, or starts a chat with it. `words` is { prompt } or { input }.
 * @param {{ id: string, copy: string, upTo?: number, beside?: boolean, settings?: object, tune?: object, web?: boolean, search?: string | null, mcp?: { names: string[], digest?: string }, takeOver?: boolean, byItself?: boolean, goes?: string, words: object, folder?: string | null,
 *   ai: { provider: string, model: string | null } }} question
 *   copy: the number for the copy of the chat, when another AI goes on. upTo: how many questions go along then.
 *   search: the rules under which a new chat searches with the service of the workspace
 *   goes: how much of the chat goes along then: "words", "whole" or "written" (turns.js, `along`)
 *   beside: the old chat goes on too, for two answers to one question
 *   byItself: nobody pressed now: the question waited until the AI was free, or the page asks it for the person
 *   takeOver: nobody pressed, the settings of the person allow it. AMC checks that again. The question then goes by itself too
 *   web: the web on or off, for a chat that runs already too
 *   tune: what the person set for this chat. A chat that runs already goes on in a copy with it, and so does one that forgets
 *   its last question (upTo)
 * @param {object | null} task the chat as the page shows it, null for a new one
 * @returns the chat as AMC sees it now
 */
export async function deliver({ id, copy, upTo, beside, again, words, ai, folder, settings, tune, web, search, mcp, setup, takeOver, way, wayBefore, byItself, goes = undefined }, task) {
  if (!task) {
    const body = { ...startOptions({ folder, settings, tune, web, search, way, wayBefore, mcp, setup }),
      clientRequestId: id, provider: ai.provider, ...(ai.model && { model: ai.model }),
      ...words
    };
    assertNativeTaskRequestSize(body);
    return withRoom(() => begin(body));
  }
  let now = (await read(task.taskId)).task;
  // The first try had made the copy already. Then the question goes into that one.
  const ours = now.continuedBy ? (await read(now.continuedBy)).task : null;
  if (ours && ours.clientRequestId !== copy) throw movedOn();
  now = ours ?? now;
  if (now.lastClientRequestId === id) return now; // it had arrived, only the answer of AMC was lost
  if (!ours && now.revision !== task.revision) throw movedOn();
  return turn(ours || (upTo === undefined && same(ai, now) && !tuned(tune) && !webMoves(web, now)) ? now : await copied(now, { copy, ai, upTo, beside, again, tune, web, takeOver, byItself, goes }), { clientRequestId: id, ...(way && { way }), ...(wayBefore && { wayBefore }), ...((byItself || takeOver) && { byItself: true }), ...words });
}

const wait = (time) => new Promise((done) => setTimeout(done, time));
/** A chat leaves the list only when it is closed, and AMC closes a chat only while it stands open. So one that was let go
 *  is opened once more, which takes some seconds. `seen`: the chat as the person saw it. When it went on after that, it stays. */
export async function archive({ taskId }, seen = null) {
  let { task } = await read(taskId);
  if (seen && (task.revision !== seen.revision || writing(task) || waitingLine(task))) throw movedOn();
  const still = async () => {
    for (let tries = 0; writing(task) && tries < 100; tries += 1) {
      await wait(200);
      ({ task } = await read(taskId));
    }
  };
  if (task.state === "running") task = await act(task, "cancel");
  await still();
  if (task.canResume) task = await withRoom(() => act(task, "resume"), taskId);
  if (task.state !== "closed") task = await act(task, "verify");
  await still();
  return act(task, "archive");
}
