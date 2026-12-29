// The AI needs its first command while commands are off in this folder, a web page whose site is closed, or files of a folder
// outside this one. The paper stands in the chat, the owner signs on the same form as under "What an AI may do", and the chat
// goes on in a copy that takes its place, because a running chat keeps its tools. One more site for commands counts in the open
// chat at once, so there the AI only hears that it can go on.
import { why } from "../aiRules/ownYes.js";
import { commandsForm, pagesForm, ticksRefusal } from "../aiRules/view.js";
import { readApi } from "../hpKit.js";
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { owner } from "../self/facts.js";
import { close } from "../self/parts.js";
import { look, sameTurn } from "./always.js";
import { ask } from "./ask.js";
import { now, openChat } from "./flow.js";
import { act, read } from "./server.js";
import { agent } from "./taskAddress.js";
import { copyWhole, openNow, wanted } from "./whole.js";

const WORDS = {
  command: { label: "The AI needs a command", off: "The AI wants to run a command. Commands are off in this folder.", on: "The AI wants to run a command. Commands are on in this folder now.",
    open: "Let agents run commands here…", go: "Go on with commands", still: "AMC still asks you before each command, unless you let it look around.", next: "Commands are on. The chat goes on here.", said: "Go on: you can run commands now.", no: "Go on without commands." },
  page: { label: "The AI needs a web page", off: "The AI wants to open a web page. Its site is closed in this folder.", on: "The AI wants to open a web page. Its site is open in this folder now.",
    open: "Open this site here…", go: "Go on with the page", still: "AMC still asks you before each page and shows its whole address.", next: "The site is open. The chat goes on here.", said: "Go on: you can open this page now.", no: "Go on without this page." },
  folder: { label: "The AI needs a folder", off: "The AI wants to read files in a folder outside this one. That folder is closed.", on: "The AI wants to read files in a folder outside this one. That folder is open now.",
    open: "Let it read there…", go: "Go on with the folder", still: "The AI can read and search there, and change nothing. Files that usually hold keys stay closed.", next: "The folder is open. The chat goes on here.", said: "Go on: you can read in this folder now.", no: "Go on without this folder." }
};

/** In place of a question with an answer. "" when the AI asked something else. */
export function neededPaper(view) {
  const { task, me, readOnly, changing } = view, need = wanted(task ?? undefined);
  if (!need) return "";
  const { kind, text, reason } = need, words = WORDS[kind], on = openNow(view);
  return html`<section class="pane c-handed" aria-label="${words.label}"><p><strong>${on ? words.on : words.off}</strong></p>
    <pre dir="auto" tabindex="0">${text}</pre><p><bdi>${reason}</bdi></p>
    ${readOnly ? "" : html`<div class="actions">${on ? btn(words.go, { act: "needed-go", go: true, off: changing })
    : owner(me) && btn(words.open, { act: "needed-open", go: true, off: changing })}${btn("Not now", { act: "needed-no", quiet: true, off: changing })}</div>`}
    <p class="small">${on || owner(me) ? words.still : "An owner of this workspace opens this, under What an AI may do."}</p></section>`;
}

async function goOn(api) {
  const need = wanted(api.state.chat?.task);
  if (!need) return;
  const line = await copyWhole(api, (clientRequestId) => act(api.state.chat.task, "fork", { clientRequestId, whole: true, newTools: true, asked: true, replaces: true }),
    { replaces: true, next: WORDS[need.kind].next }), copy = api.state.open;
  if (!line || !await ask(api, WORDS[need.kind].said)) return;
  // The message goes out at once and takes the line away. That the steps stayed behind has to stand longer than that.
  if (line !== WORDS[need.kind].next && api.state.open === copy) api.draw({ next: line });
}

/** The form for one address, also at a question whose yes would only try the page out. */
async function openForm(api, page) {
  const current = sameTurn(api);
  const { sites } = await readApi("/api/v1/policy/ai-rules");
  if (!current()) return;
  api.set({ needs: page, needCurrent: current });
  api.show(pagesForm(new URL(page).hostname, sites?.ownYes), { label: "Open web pages here", look: "ask" });
}

/** Commands could not reach this site. The name comes from the signed rows of AMC's filter (src/rules/commandSites.ts). */
const openSite = (name, api) => look({ reach: { name, on: true } }, "A command chose this name. Open only a site that you know. Once you sign, the AI goes on and can try it again.", api,
  { then: async (signed) => { await openChat(signed, signed.state.open, "replaceState"); return ask(signed, "Go on: commands can reach it now."); } }); // the chat follows the new list, and the page has to read that first

/** One press, one try: what goes wrong stands in a note. */
const press = (work) => async (value, button, api) => {
  button.disabled = true;
  const current = sameTurn(api);
  try { if (current()) await work(value, api, current); }
  catch (error) { if (current()) api.toast(why(error), { stay: true }); }
  finally { button.disabled = false; }
};

export const neededActs = {
  "needed-open": press(async (_, api, current) => {
    const need = wanted(api.state.chat?.task);
    if (need?.kind === "page") return openForm(api, need.text);
    if (need?.kind === "folder") return look({ folder: { path: need.text, agent: agent(), on: true } }, "Once you sign, the chat goes on and the AI can read there.", api, { then: goOn });
    if (!need) return;
    const { commands, sites, reach } = await readApi("/api/v1/policy/ai-rules");
    if (!current()) return;
    api.set({ needCurrent: current });
    if (commands.refusal !== null) return api.toast(commands.refusal, { stay: true });
    api.show(commandsForm(commands, sites?.ownYes, reach?.sets), { label: "Let agents run commands", look: "ask" });
  }),
  "pages-open": press((page, api) => openForm(api, page)),
  "reach-open": press(async (_, api, current) => {
    const reached = ({ sessionId }) => readApi(`/api/v1/fence/reached?session=${encodeURIComponent(sessionId)}`);
    if (!owner(api.me) || !api.state.chat?.task.sessionId || api.state.chat.task.folderCopy) return;
    let { task } = api.state.chat, found = await reached(task);
    // A copy has the steps of the chat that it comes from, and the signed rows about them stand in that chat.
    for (let back = 0; task && found.checked && found.wanted.length === 0 && task.forkedFrom && back < 8; back++) {
      task = task.forkedFrom === task.taskId ? null : await read(task.forkedFrom).then((chat) => chat.task, () => null);
      if (task) found = await reached(task);
    }
    if (!current()) return;
    const { checked, sentence, wanted } = found;
    if (wanted.length === 0) return api.toast(!checked ? sentence : task ? "There is nothing to open. The site is open already, or AMC keeps addresses like it closed."
      : "This command ran in an earlier chat. An owner opens its site under What an AI may do.", { stay: true });
    if (wanted.length === 1) return openSite(wanted[0], api);
    api.set({ reachChoice: { current, wanted } });
    api.show(html`<h2 tabindex="-1">Which site do you want to open?</h2><p>A command chose these names. Open only a site that you know.</p>
      <div class="actions">${wanted.map((name) => btn(name, { act: "reach-site", val: name }))}${close("Cancel")}</div>`, { label: "Open a site for commands", look: "ask" });
  }),
  "reach-site": press((name, api) => {
    const choice = api.state.reachChoice;
    if (owner(api.me) && !api.state.chat?.task.folderCopy && choice?.current() && choice.wanted.includes(name)) {
      api.set({ reachChoice: null });
      return openSite(name, api);
    }
  }),
  askCommands(_, form, api) {
    if (!api.state.needCurrent?.()) return;
    const fields = new FormData(form), refusal = ticksRefusal(form, fields);
    if (refusal !== null) return api.toast(refusal);
    return look({ commands: true, ownYes: fields.has("ownYes"), ownYesWeb: fields.has("ownYesWeb"), ...(fields.has("looking") && { looking: true }), sets: fields.getAll("sets") }, "Once you sign, the chat goes on and the AI can ask you for its command.", api, { then: goOn });
  },
  askPages(_, form, api) {
    if (!api.state.needCurrent?.()) return;
    const change = { pages: new URL(api.state.needs).hostname, ownYesWeb: new FormData(form).has("ownYesWeb") };
    return wanted(api.state.chat?.task) ? look(change, "Once you sign, the chat goes on and the AI can ask you for this page.", api, { then: goOn })
      : look(change, "Once you sign, a yes really opens the page. AMC may ask you about this step again, because it can do more than before.", api);
  },
  /** The name that the person's own Git settings hold, shown before it counts as their setting. */
  "commit-name": press(async (_, api, current) => {
    const { name } = await readApi("/api/v1/settings/commit-name");
    if (!current()) return;
    api.set({ needs: name, needCurrent: current });
    api.show(html`<form class="y-invite" data-act="commitAs"><h2 tabindex="-1">Commit as <bdi>${name}</bdi>?</h2>
      <p>This is the name from your own Git settings. Commits that an AI makes in your chats then carry it. You change it in Settings, under “Your name in commits of an AI”.</p>
      <div class="actions"><button class="btn go" type="submit">Use this name</button>${close("Cancel")}</div></form>`, { label: "Your name in commits", look: "ask" });
  }),
  commitAs: press(async (_, api, current) => {
    if (!api.state.needCurrent?.()) return;
    await apiNativeRequest("/api/v1/settings/commit-name", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { name: api.state.needs } });
    if (!current()) return;
    api.shut();
    api.draw({ decisions: Object.fromEntries(Object.entries(api.state.decisions ?? {}).map(([id, slot]) =>
      [id, slot.screen ? { ...slot, screen: { ...slot.screen, record: { ...slot.screen.record, needsName: undefined } } } : slot])) });
    api.toast("Commits in your chats carry your name now. Answer the question to go on.");
  }),
  "needed-go": (_, __, api) => goOn(api),
  "needed-no": (_, __, api) => { const need = wanted(now(api.state).task ?? undefined); return need && ask(api, WORDS[need.kind].no); }
};
