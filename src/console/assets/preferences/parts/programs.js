// Other AI programs on this computer: the owner looks at one, signs it, and takes one off the list. For people who work in Pro.
import { apiNativeRequest } from "../../api.js";
import { owner } from "../../home/facts.js";
import { fill, html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { change } from "../../mine/common.js";
import { close } from "../../self/parts.js";

const PROGRAMS = "other-programs", TITLE = "Other programs", FIND = "acp external agent program delegate hosts opencode codex gemini claude code hand over task";
const EMPTY = { name: "", place: "", words: [], minutes: 10, folder: null };
const LINES = "    - name: acp_delegate\n      actionClass: DATA_EXPORT\n      bindingFields: { destination: delegate }";
const words = name => `Ask the program ${name} to do this: `;

const row = ({ name, place, words: started, problem }) => ({ title: name, find: FIND, pro: true, text: html`${problem && html`<strong>${problem}</strong> `}<code>${[place, ...started].join(" ")}</code>`,
  control: html`<div class="actions">${btn(html`Change<span class="sr"> ${name}</span>`, { act: "programs-change", val: name, quiet: true })}
    ${!problem && html`${btn(html`Copy the words that call it<span class="sr"> ${name}</span>`, { act: "amc-copy", val: words(name), icon: "copy", quiet: true })}
      ${btn(html`Copy the command<span class="sr"> for ${name}</span>`, { act: "amc-copy", val: `amc acp delegate ${name} --prompt "Your task"`, icon: "copy", quiet: true })}`}
    ${btn(html`Remove<span class="sr"> ${name}</span>`, { act: "programs-remove", val: name, quiet: true })}</div>` });

/** What happens in a chat here. The rules of the workspace say it, and this page changes none of them. */
const chats = ({ offered, inChat, stopped, programs }) => programs.length > 0 && html`${stopped && html`<p><strong>No program starts here now.</strong> ${stopped}</p>`}
  <p><strong>When the AI of a chat asks for one:</strong> ${offered ? inChat : "Chats here do not have the tool for it yet."} You can always start one yourself with the command.</p>
  ${!offered && html`<details><summary>Give chats the tool</summary><p>Add these lines to the list of tools in <code>.amc/tools.yaml</code>. Then type the command in a terminal in this folder.</p>
    <pre>${LINES}</pre><div class="actions">${btn("Copy the lines", { act: "amc-copy", val: LINES, icon: "copy", quiet: true })}${btn("Copy the command", { act: "amc-copy", val: "amc tools sign", icon: "copy", quiet: true })}</div>
    <p>Then this happens: ${inChat.replace(" No tool of this kind is switched on here.", "")}</p></details>`}`;

const field = (id, label, help, control) => html`<label for="${id}">${label}</label><small id="${id}-help">${help}</small>${control}`;
const form = (one, isNew) => html`<form class="y-invite s-helper" data-act="programs-look" data-val="${isNew ? "" : one.name}" autocomplete="off">
  <h2 tabindex="-1">${isNew ? "Add a program" : one.name}</h2>
  <p>An AI program on this computer that speaks the Agent Client Protocol (ACP). AMC looks at it first and starts nothing.</p>
  ${isNew && field("program-name", "Name", "Small letters, numbers and dashes, for example second-reader.", html`<input id="program-name" name="name" value="${one.name}" required maxlength="64" spellcheck="false" autocapitalize="none" aria-describedby="program-name-help">`)}
  ${field("program-place", "Where it is", "Its full place. It begins with a slash.", html`<input id="program-place" name="place" value="${one.place}" required maxlength="4096" spellcheck="false" autocapitalize="none" aria-describedby="program-place-help">`)}
  ${field("program-words", "What to start it with", "One word or place on each line. The guide of the program names them, for example acp.", html`<textarea id="program-words" name="words" rows="3" spellcheck="false" aria-describedby="program-words-help">${one.words.join("\n")}</textarea>`)}
  ${field("program-minutes", "Most minutes for one task", "1 to 60.", html`<input id="program-minutes" name="minutes" type="number" min="1" max="60" step="1" required value="${one.minutes}" aria-describedby="program-minutes-help">`)}
  ${field("program-folder", "Folder to work in", "A folder inside this workspace. Empty: a new empty folder, which AMC removes afterwards.", html`<input id="program-folder" name="folder" value="${one.folder ?? ""}" maxlength="4096" spellcheck="false" autocapitalize="none" aria-describedby="program-folder-help">`)}
  <p id="program-problem" role="alert"></p>
  <div class="actions"><button type="submit" class="btn go">Look at it</button>${close("Not now")}</div></form>`;

const review = ({ name, place, program, text, fingerprint }, { words: started, minutes, folder }) => html`<form class="y-invite s-helper" data-act="programs-sign" autocomplete="off">
  <h2 tabindex="-1">Let AMC start ${name}?</h2>
  <ul><li>The program: <code>${place}</code></li>${started.length > 0 && html`<li>AMC starts it with: <code>${started.join(" ")}</code></li>`}<li>One task may take ${minutes} ${minutes === 1 ? "minute" : "minutes"}.</li><li>It works in ${folder ? html`<code>${folder}</code>` : "an empty folder, which AMC removes afterwards"}.</li></ul>
  <p><strong>This program has your rights on this computer.</strong> What it does with its own tools stands outside AMC's rules and records. It may use an account of yours that costs money.</p>
  <p>AMC gives it a task only when a person says yes to that task, or when you start it with the command. When the program changes, AMC does not start it until you sign again.</p>
  <details><summary>The entry that you sign</summary><pre>${text}</pre><p class="tiny">Fingerprint of the program ${program}<br>Fingerprint of the list ${fingerprint}</p></details>
  <label for="program-password">Your password</label><input id="program-password" name="password" type="password" autocomplete="current-password" required maxlength="1024">
  <p id="program-problem" role="alert"></p>
  <div class="actions"><button type="submit" class="btn go">Sign the program</button>${close("Not now")}</div></form>`;

const put = (api, data) => api.draw({ data: { ...api.state.data, programs: data } });
/** The words stay in the box, so the person can mend them. */
const say = (control, error) => { if (error.status === 401) throw error; fill(control.querySelector("#program-problem"), html`${error.message}`); };
let looked = null; // what the person looks at now, exactly as it is sent again to sign

export const programs = {
  id: "programs", group: "helpers",
  load: async (me) => owner(me) ? apiNativeRequest(`/api/v1/${PROGRAMS}`) : {},
  lines(data, { me }) {
    if (!owner(me)) return [];
    const first = { title: TITLE, find: FIND, pro: true };
    if (!data) return [{ ...first, text: data === undefined ? "One moment." : "AMC could not read the list of programs. Open this page again." }];
    if (data.damaged) return [{ ...first, text: html`<strong>No program starts here.</strong> ${data.damaged}` }];
    return [{ ...first, text: "Another AI program on this computer can get one task from the AI of a chat, or from you in a terminal.",
      control: html`<div class="actions">${btn("Add a program", { act: "programs-new", icon: "plus" })}</div>` }, ...data.programs.map(row)];
  },
  more: (data, { me }) => owner(me) && data?.programs?.length > 0 && html`<div class="pro s-programs">${chats(data)}</div>`,
  acts: {
    "programs-new": (_, __, api) => api.show(form(EMPTY, true), { label: "Add a program", look: "ask" }),
    "programs-change": (name, _, api) => api.show(form(api.state.data.programs.programs.find(one => one.name === name), false), { label: name, look: "ask" }),
    async "programs-look"(name, control, api) {
      const data = new FormData(control), program = { name: name || data.get("name").trim(), place: data.get("place").trim(), words: data.get("words").split("\n").map(one => one.trim()).filter(Boolean),
        minutes: Number(data.get("minutes")), folder: data.get("folder").trim() || null, replaces: name !== "" };
      let look;
      try { look = await change(api, PROGRAMS, { seen: api.state.data.programs.seen, program }); } catch (error) { return say(control, error); }
      looked = { seen: api.state.data.programs.seen, program, approve: look.fingerprint };
      api.show(review(look, program), { label: `Let AMC start ${program.name}?`, look: "ask" });
    },
    async "programs-sign"(_, control, api) {
      let data;
      try { data = await change(api, PROGRAMS, { ...looked, password: control.elements.password.value }); } catch (error) { control.elements.password.value = ""; return say(control, error); }
      api.shut();
      put(api, data);
      api.toast(`Signed ${looked.program.name}. Try it with the command first.`);
    },
    async "programs-remove"(name, _, api) {
      try { put(api, await change(api, `${PROGRAMS}/remove`, { seen: api.state.data.programs.seen, name })); }
      catch (error) { if (error.status !== 409) throw error; put(api, await apiNativeRequest(`/api/v1/${PROGRAMS}`)); return api.toast(error.message, { stay: true }); }
      api.toast(`Took ${name} off the list. The program stays on this computer.`);
    }
  }
};
