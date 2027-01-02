// "A copy of the folder" in the box "What may it use in this chat?". The AI works in a linked Git copy on a branch of its own
// (src/toolhub/folderCopy.ts), so two chats can work side by side and the files of the person stay as they are. The page What
// changed takes the work over (changes/takeOver.js). A chat that has begun stays where it is.
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn, line } from "../look/kit.js";
import { menu, use } from "./menus.js";
import { workingRules } from "./setup.js";
import { agent } from "./taskAddress.js";

const PATH = "/api/v1/copies";
/** The agent of this page. AMC asks its rules whether it may work in a copy. */
const whose = () => (agent() === "default" ? {} : { agentId: agent() });

/** `rules`: the notice about earlier rules, with the way to review them. */
function view({ why, copies }, now, rules) {
  if (why) return html`<p class="c-why">${why}</p>${rules}<div class="actions">${btn("Close", { act: "amc-shut", go: true })}</div>`;
  return html`<p>AMC copies the folder, and the AI works in the copy. Your own files stay as they are until you take the changes over.</p>
    <p>The copy starts from the last commit, on a Git branch of its own. Your open changes stay in your folder. In a copy the AI runs no commands.</p>
    <form class="c-name" data-act="copy-make"><label for="c-copy-name">A name for the copy, if you want one</label>
      <input id="c-copy-name" name="name" maxlength="40" autocomplete="off" spellcheck="false" placeholder="new-prices">
      <p class="c-wrong" role="alert"></p>
      <div class="actions"><button type="submit" class="btn go">Make a copy</button></div></form>
    ${copies.length > 0 && html`<h3 class="c-group">Or go on in a copy that is there</h3>${copies.map(({ name, branch }) =>
      line("copy", name, { act: "copy-take", val: name, text: `On the branch ${branch}`, on: name === now }))}`}`;
}

/** The first message of a new chat takes this along (startOptions in send.js). */
const work = (api, name) => use("folder", undefined, api, name);

export const copyActs = {
  async "copy-folder"(_, button, api) {
    const { chat, can, ai, settings } = api.state;
    if (chat || !can?.scope?.ready) return;
    const at = button ?? document.querySelector('.c-bar [data-act="may"]');
    let known;
    try { known = await apiNativeRequest(`${PATH}?${new URLSearchParams(whose())}`); } catch (error) { api.shut(); return void api.toast(error.message, { stay: true }); }
    if (api.state.chat || api.state.ai !== ai) return;
    menu(api, at, "Work in a copy of the folder", view(known, settings?.folderCopy, can.earlier && workingRules(api.state, true)));
  },
  async "copy-make"(_, form, api) {
    const name = form.elements.name.value.trim(), wrong = form.querySelector(".c-wrong"), go = form.querySelector("button");
    if (go.disabled) return;
    go.disabled = true;
    wrong.textContent = "";
    api.say("AMC copies the folder.");
    try {
      const made = await apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { ...whose(), ...(name && { name }) } });
      work(api, made.name);
      api.say(`The next chat works in ${made.name}, a copy of the folder.`);
    } catch (error) {
      if (error.status === 401) throw error;
      wrong.textContent = error.message;
      form.elements.name.focus();
    } finally { go.disabled = false; }
  },
  "copy-take": (name, _, api) => work(api, name)
};
