// The page Changes: what an answer or a chat changed in the files of this folder (src/api/changesRouter.ts), putting them back, and the files themselves.
import { apiNativeRequest } from "./api.js";
import { newNumber } from "./chat/ask.js";
import { deliver } from "./chat/send.js";
import { read as readChat, skills } from "./chat/server.js";
import { changesLink } from "./chat/workView.js";
import { checkActs } from "./changes/checks.js";
import { commitActs } from "./changes/commit.js";
import { filesPart } from "./changes/files.js";
import { openActs } from "./changes/open.js";
import { pullRequestActs } from "./changes/pullRequest.js";
import { putBackActs, wordsOf } from "./changes/putBack.js";
import { remarks } from "./changes/remarks.js";
import { copyActs } from "./changes/takeOver.js";
import { changesView } from "./changes/view.js";
import { chosen } from "./choices.js";
import { start } from "./look/frame.js";
import { owner } from "./self/facts.js";

const query = new URLSearchParams(location.search);
const chat = query.get("chat") ?? "", agent = query.get("agent") || "default", answer = /^[1-9]\d{0,5}$/.test(query.get("answer") ?? "") ? query.get("answer") : null;
const NO_CHAT = "This page shows the changes of one chat. Open the chat and press What changed.";
/** Somebody who comes from Find or from the list behind / named no chat: the newest one that worked in a folder. */
async function newestChat() {
  const { tasks = [] } = await apiNativeRequest("/api/v1/native-tasks").catch(() => ({}));
  const [newest] = tasks.filter(({ tools, sessionId }) => tools === "workspace" && sessionId).sort((one, two) => two.updatedAt - one.updatedAt);
  if (newest) location.replace(changesLink(newest));
  return Boolean(newest);
}

/** The list for one choice. A refusal of AMC has its own words, and the page stays. */
async function read(scope) {
  if (!/^[a-f0-9]{64}$/.test(chat)) return { scope, data: null, failure: NO_CHAT };
  const which = new URLSearchParams({ chat, ...(agent !== "default" && { agentId: agent }), ...(scope === "answer" && { answer }) });
  try {
    return { scope, failure: "", data: await apiNativeRequest(`/api/v1/changes${scope === "git" ? "/git" : ""}?${which}`, { signal: AbortSignal.timeout(60_000) }) };
  } catch (error) {
    if (error.status === 401) throw error;
    return { scope, data: null, failure: wordsOf(error) };
  }
}

const pro = () => document.documentElement.dataset.depth === "pro";
const wide = () => !globalThis.amcNarrow(999).matches; // at every text size
let scopeNow = answer ? "answer" : "chat", asks = query.get("back") === "1"; // the menu of the chat leads straight to the question
const show = (scope) => read(scopeNow = scope);
/** Reading all open changes can take a while. Only the newest press counts, and the page says that AMC is looking. */
let newest = 0;
async function look(api, wanted) {
  const mine = ++newest;
  api.say("One moment.");
  api.draw({ reading: true });
  let found = {};
  try { found = await wanted(); } finally { if (mine === newest) api.draw({ ...found, reading: false }); }
  if (mine === newest) api.say(document.querySelector(".lede h1")?.innerText ?? "");
}
/** The two parts of the page. The address names the open one, so that it stands there again after a reload. */
const folder = filesPart({ chat, agent, waits: () => notes.waits() });
const openFiles = () => { const now = new URLSearchParams(location.search); return folder.read({ folder: now.get("in") ?? "" }, now.get("file") ?? ""); };
const readTab = async (tab) => tab === "files" ? { tab, files: await openFiles() } : { tab, ...await show(scopeNow) };

/** The page counts the answer as the chat does. AMC adds the change to the question (src/skills/ready/change.ts). */
let sending = false;
async function review(scope, button, api) {
  if (sending) return;
  const lost = notes.waits();
  if (lost) return api.toast(lost, { stay: true });
  sending = true;
  api.say("One moment.");
  try {
    // A skill of the person with this name wins, and AMC puts no lines into its question.
    if ((await skills()).some(({ name, why }) => name === "review" && !why.startsWith("It comes with AMC."))) {
      return api.toast("You have a skill of your own that is called review. It gets no lines from this page. Open the chat and type /review there.", { stay: true });
    }
    const { task } = await readChat(chat);
    if (!["idle", "failed"].includes(task.state) && !task.canResume) return api.toast("This chat takes no question now. Open it to see why.", { stay: true });
    await deliver({ id: newNumber(), words: { prompt: `/review${scope === "chat" ? "" : ` ${scope === "git" ? "git" : answer}`}` }, ai: task, way: task.way === "plan" ? "read" : task.way }, task); // as strict as the last message
    location.assign(`./chat?${new URLSearchParams({ ...(agent !== "default" && { agent }), chat })}`);
  } catch (error) {
    if (error.status === 401) throw error;
    api.toast(wordsOf(error), { stay: true });
  } finally {
    sending = false;
  }
}
const notes = remarks({ chat, read });
const steps = { chat, agent, reload: () => show(scopeNow) }, back = putBackActs(steps);

void start({
  page: "changes", title: "Changes", place: "chat", render: changesView,
  load: async ({ me }) => (!chat && await newestChat() ? new Promise(() => undefined) : { chat, agent, answer, owner: owner(me), opens: chosen("code.editor"), side: pro() && wide(), done: null, made: null, checks: null, reading: false, scope: scopeNow, data: null, failure: "", ...await readTab(query.get("view") === "files" ? "files" : "changes") }),
  acts: {
    "h-tab": async (tab, _, api) => {
      const now = new URLSearchParams(location.search);
      if (tab === "files") now.set("view", "files"); else for (const one of ["view", "in", "file"]) now.delete(one);
      history.replaceState(null, "", `?${now}`);
      await look(api, async () => ({ ...await readTab(tab), done: null, made: null }));
    },
    "h-scope": (scope, _, api) => look(api, async () => ({ ...await show(scope), done: null, made: null })),
    "h-side": (side, _, api) => api.draw({ side: side === "two" }),
    "h-review": review,
    ...notes.acts,
    ...back,
    ...checkActs(steps),
    ...commitActs(steps),
    ...copyActs(steps),
    ...pullRequestActs(steps),
    ...openActs(steps),
    ...folder.acts
  },
  // Two columns belong to Pro. Whoever goes back to Simple gets one column again.
  mount: (main, api) => {
    const look = new MutationObserver(() => { if (!pro() && api.state.side) api.draw({ side: false }); });
    look.observe(document.documentElement, { attributeFilter: ["data-depth"] });
    if (asks) {
      asks = false;
      document.querySelector('[data-act="h-back"][data-val=""]')?.click();
    }
    const quiet = notes.mount(main, api);
    return () => { look.disconnect(); quiet(); };
  }
});
