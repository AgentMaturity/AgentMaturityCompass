// "Always, in this folder" and "Never" at a question about a command. Both write one rule into the signed list of the
// folder, on the same paper as the page "What an AI may do", so only an owner sees them. Once it is signed, the chat takes its
// question back and looks at the step again: it runs under the new rule, or the rule stops it.
import { ask, why } from "../aiRules/ownYes.js";
import { review } from "../aiRules/view.js";
import { html } from "../look/html.js";
import { owner } from "../self/facts.js";
import { takeRules } from "./flow.js";
import { over } from "./turns.js";
import { options } from "./server.js";

const CHANGE = { always: "skip", never: "never" };
/** The one command that the question shows in full, or "". */
const commandOf = ({ call }) => {
  const papers = [call?.paper ?? []].flat();
  return papers.length === 1 && papers[0].kind === "command" && papers[0].folder === "." ? papers[0].line ?? papers[0].text ?? "" : "";
};

/** Whether this person may turn the answer into a rule of the folder. */
const mayRule = ({ record, me }) => owner(me) && Boolean(commandOf(record));
/** Beside the other ways to say yes. The caller offers it only where one yes may cover this command for the whole chat, because then a rule can take the question away too. */
export const alwaysButton = (screen) => mayRule(screen) && html`<button type="button" class="btn" data-act="rule-always" data-val="${screen.record.request.approvalRequestId}">${screen.record.looks ? "Let it look around without asking" : "Always, in this folder"}</button>`;
/** Before the answers: a command that loads packages fails while its web sites are closed. */
export const sitesLine = ({ record, me }) => record.needsSites && html`<p class="c-sites"><span>This command needs the web sites for ${record.needsSites.title}. They are closed, so it would fail.</span> ${owner(me)
  ? html`<button type="button" class="btn quiet" data-act="rule-sites" data-val="${record.needsSites.id}">Open these sites</button>` : "An owner opens them under What an AI may do."}</p>`;
/** Before the answers: this yes would open no page, because AMC only tries out the network here. */
export const pagesLine = ({ record, me }) => {
  const paper = [record.call?.paper ?? []].flat()[0];
  return record.request.toolName === "web_fetch" && record.afterYes === "simulated" && paper?.kind === "web" && html`<p class="c-sites"><span>AMC only tries this out here, so the page would not open.</span> ${owner(me)
    ? html`<button type="button" class="btn quiet" data-act="pages-open" data-val="${paper.address}">Open web pages here…</button>` : "An owner changes this under What an AI may do."}</p>`;
};
/** Before the answers: Git begins above this folder, or it does not know the person. Then this step would fail. */
export const nameLine = ({ record }) => record.gitAbove ? html`<p class="c-sites"><span>Git begins in a folder above this one. Commands here reach only this folder, so this step would fail. To let an AI use Git, start AMC in that folder.</span></p>` : record.needsName && html`<p class="c-sites"><span>This step makes a commit, and Git does not know your name here yet.</span>
  <button type="button" class="btn quiet" data-act="commit-name">Commit under your name…</button></p>`;
export const neverLine = (screen) => mayRule(screen) && html`<details class="c-every"><summary>Never run this command here</summary><p>This makes a rule for this command. AMC shows it to you before you sign.</p>
    <div class="actions"><button type="button" class="btn quiet" data-act="rule-never" data-val="${screen.record.request.approvalRequestId}">Never, in this folder</button></div></details>`;

const RUNS = "Once you sign, this step runs and the AI goes on. You need not answer its question.", STOPS = "Once you sign, AMC refuses this step and tells the AI. The AI goes on without it.";
const paper = (seen, change, words, api) => {
  const form = review(seen, change);
  api.show(html`<div class="c-rule"><p class="c-why">${words}</p>${form}</div>`,
    { label: "Read what changes", look: "ask" });
};

/** A form belongs to the person and the turn that opened it. Approvals has no open chat. */
export function sameTurn(api) {
  const { me, state: { open, chat } } = api, revision = chat?.task.revision;
  return () => api.me === me && !api.state.signedOut && api.state.open === open && api.state.chat?.task.revision === revision && !over(api.state.chat?.task);
}

/** `then`: what comes after the signature, when the step that waits does not go on by itself.
 * @param {{ lastWeek?: boolean, then?: Function }} [options] */
export async function look(change, words, api, options = {}) {
  const { lastWeek = false, then } = options;
  const current = sameTurn(api);
  if (!current()) return;
  try {
    const seen = await ask(api, { change, ...(lastWeek && { lastWeek: true }) });
    if (!current()) return;
    api.set({ ruled: { change, seen, words, then, current } });
    paper(seen, change, words, api);
  } catch (error) { if (!current()) return; api.shut(); api.toast(why(error), { stay: true }); }
}

const open = (list) => (id, _button, api) => {
  const record = api.state.decisions?.[id]?.screen?.record ?? {}, command = commandOf(record);
  if (command && list === "always" && record.looks) return look({ looking: true }, RUNS, api);
  return command && look({ rule: { list: CHANGE[list], text: command, on: true } }, list === "never" ? STOPS : RUNS, api);
};

/** `after`: what the page says and shows once the rule is signed. */
export const signing = (after) => ({
  week: (_, __, api) => api.state.ruled.current() && look(api.state.ruled.change, api.state.ruled.words, api, { ...api.state.ruled, lastWeek: true }),
  async sign(_, form, api) {
    const { ruled } = api.state, current = () => ruled === api.state.ruled && ruled.current();
    if (!current()) return;
    const { change, seen } = ruled, ticked = new FormData(form).getAll("weaker");
    if (!seen.weaker.every((__, i) => ticked.includes(String(i)))) return api.toast("Confirm each point first.");
    const field = seen.password && form.elements.password;
    try {
      await ask(api, { change, approve: seen.digest, confirmed: seen.weaker, ...(field && { password: field.value }) });
      if (!current()) return;
      api.shut();
      await after(api, current);
    } catch (error) {
      if (!current()) return;
      if (field && error.code === "PASSWORD_WRONG") { field.value = ""; field.focus(); return api.toast(error.message); }
      api.shut(); api.toast(why(error), { stay: true });
    }
  }
});

export const everyChatActs = {
  "rule-always": open("always"),
  "rule-never": open("never"),
  "rule-sites": (id, _button, api) => look({ reach: { sets: [id], on: true } }, "Once you sign, commands in this folder can reach these web sites. AMC may ask you about this step again.", api),
  "own-yes": (id, _button, api) => {
    const { program } = api.state.decisions?.[id]?.screen?.alone ?? {};
    return program && look({ ownYes: "on", program }, "Once you sign, your own yes is enough. AMC may ask you about this step again.", api);
  },
  ...signing(async (api, current) => {
    const can = await options();
    if (!current()) return;
    takeRules(api, can);
    api.draw({});
    if (api.state.ruled.then) return api.state.ruled.then(api);
    api.toast(["reach", "pages", "ownYes"].some(kind => api.state.ruled.change[kind]) ? "AMC signed the change. It may ask you about this step again." : "AMC signed the rule. The AI goes on.");
  })
};

/** On Approvals, at a command that always got a yes. */
export const ideaActs = {
  "rule-idea": (command, _button, api) => look({ rule: { list: "skip", text: command, on: true } }, "Once you sign, this command runs in this folder without asking you, in every chat.", api),
  ...signing((api) => {
    const { teaching, ruled } = api.state, ideas = teaching?.ideas;
    api.draw({ teaching: ideas && { ...teaching, ideas: { ...ideas, shown: ideas.shown.filter(({ command }) => command !== ruled.change.rule.text) } } });
    api.toast("AMC signed the rule. You find it under What an AI may do.");
  })
};
