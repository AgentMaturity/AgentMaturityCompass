// "Always, in this folder" and "Never" at a question about a command. Both write one rule into the signed list of the
// folder, on the same paper as the page "What an AI may do", so only an owner sees them. Neither button answers the question
// that waits: a new rule counts for a chat only once that chat goes on under it, and the paper says so before the signature.
import { ask, why } from "../aiRules/ownYes.js";
import { review } from "../aiRules/view.js";
import { html } from "../look/html.js";
import { owner } from "../self/facts.js";
import { halt } from "./ask.js";
import { options } from "./server.js";

const CHANGE = { always: "skip", never: "never" };
/** The one command that the question shows in full, or "". */
const commandOf = ({ call }) => {
  const papers = [call?.paper ?? []].flat();
  return papers.length === 1 && papers[0].kind === "command" && papers[0].folder === "." ? papers[0].line ?? papers[0].text ?? "" : "";
};

/** `forChat`: one yes may cover this command for the whole chat, so a rule could take the question away too. */
export function forEveryChat({ record, me }, { forChat, off }) {
  if (off || !owner(me) || !commandOf(record)) return "";
  const line = (act, words) => html`<button type="button" class="btn quiet" data-act="${act}" data-val="${record.request.approvalRequestId}">${words}</button>`;
  return html`<details class="c-every"><summary>Decide it for every chat</summary><p>This changes the signed rules of this folder. AMC shows you the change first.</p>
    <div class="actions">${forChat && line("rule-always", "Always, in this folder")}${line("rule-never", "Never")}</div></details>`;
}

const paper = (seen, change, api) => {
  const form = review(seen, change);
  api.show(html`<div class="c-rule"><p class="c-why">To let the AI finish this step, press Cancel and answer its question first. Once you sign, that question ends and the AI stops. This chat can then go on: press “Go on under the new rules” at the message box.</p>${form}</div>`,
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
  const command = commandOf(api.state.decisions?.[id]?.screen?.record ?? {});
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
      api.toast("AMC signed the change.");
      await halt(api); // the question that waited cannot be answered any more, so the AI would wait for nothing
    } catch (error) { api.shut(); api.toast(why(error), { stay: true }); }
  }
};
