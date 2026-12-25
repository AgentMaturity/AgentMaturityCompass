// "Always, in this folder" and "Never" at a question about a command. Both write one rule into the signed list of the
// folder, on the same paper as the page "What an AI may do", so only an owner sees them. Once it is signed, the chat takes its
// question back and looks at the step again: it runs under the new rule, or the rule stops it.
import { ask, why } from "../aiRules/ownYes.js";
import { review } from "../aiRules/view.js";
import { html } from "../look/html.js";
import { owner } from "../self/facts.js";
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
export const neverLine = (screen) => mayRule(screen) && html`<details class="c-every"><summary>Never run this command here</summary><p>This makes a rule for this command. AMC shows it to you before you sign.</p>
    <div class="actions"><button type="button" class="btn quiet" data-act="rule-never" data-val="${screen.record.request.approvalRequestId}">Never, in this folder</button></div></details>`;

const paper = (seen, change, api) => {
  const form = review(seen, change);
  api.show(html`<div class="c-rule"><p class="c-why">${CHANGE.never === change.rule?.list ? "Once you sign, AMC refuses this step and tells the AI. The AI goes on without it." : "Once you sign, this step runs and the AI goes on. You need not answer its question."}</p>${form}</div>`,
    { label: "Read what changes", look: "ask" });
};

async function look(change, api, lastWeek = false) {
  try {
    const seen = await ask(api, { change, ...(lastWeek && { lastWeek: true }) });
    api.set({ ruled: { change, seen } });
    paper(seen, change, api);
  } catch (error) { api.shut(); api.toast(why(error), { stay: true }); }
}

const open = (list) => (id, _button, api) => {
  const record = api.state.decisions?.[id]?.screen?.record ?? {}, command = commandOf(record);
  if (command && list === "always" && record.looks) return look({ looking: true }, api);
  return command && look({ rule: { list: CHANGE[list], text: command, on: true } }, api);
};

export const everyChatActs = {
  "rule-always": open("always"),
  "rule-never": open("never"),
  week: (_, __, api) => look(api.state.ruled.change, api, true),
  async sign(_, form, api) {
    const { change, seen } = api.state.ruled, ticked = new FormData(form).getAll("weaker");
    if (!seen.weaker.every((__, i) => ticked.includes(String(i)))) return api.toast("Confirm each point first.");
    try {
      await ask(api, { change, approve: seen.digest, confirmed: seen.weaker });
      api.shut();
      api.draw({ can: await options() });
      api.toast("AMC signed the rule. The AI goes on.");
    } catch (error) { api.shut(); api.toast(why(error), { stay: true }); }
  }
};
