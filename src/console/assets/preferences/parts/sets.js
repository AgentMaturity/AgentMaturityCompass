// Many settings with one press: the ready sets, and the person's own (src/settings/profiles.ts). The server says what a set
// holds. This page shows what it would change here, also for a person without an account, whose settings this browser keeps.
import { apiNativeRequest } from "../../api.js";
import { html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { planOf, showPlan } from "../several.js";
import { setsOf, suggestBox, suggestLines } from "../suggest.js";

const setAt = (api, id) => setsOf(api.state).find((one) => one.id === id);
async function own(api, method, name, words) {
  const view = await apiNativeRequest("/api/v1/settings/sets", { method, nativeCsrfToken: api.me.nativeCsrfToken, body: { name } });
  api.shut();
  api.draw({ view });
  api.toast(words);
}

export const sets = {
  id: "sets", group: "sets", everybody: true,
  lines: (_, s) => [
    { title: "Set AMC up in four steps", text: "How it looks, how you work, your first AI, and your things from elsewhere.", find: "first start begin wizard onboarding setup", control: btn("Open the steps", { to: "./settings#start" }) },
    ...setsOf(s).map(({ id, title, about, mine }) => ({ title, text: about, find: "set profile preset mode bundle ready",
      control: html`<div class="s-two">${btn(html`See the changes<span class="sr"> of ${title}</span>`, { act: "sets-see", val: id })}${mine && btn(html`Remove<span class="sr"> ${title}</span>`, { act: "sets-remove", val: id, quiet: true })}</div>` })),
    ...s.view.keeps ? [{ title: "Keep my settings as a set", text: "Then you can come back to them with one press.", find: "save profile preset own", control: btn("Give it a name", { act: "sets-name" }) }] : [],
    ...suggestLines(s)
  ],
  more: (_, s) => !s.me.thisComputer && html`<p class="s-where">A set changes only your own settings. To fix the AI, the words and the tools of a chat, make an agent on <a href="./agents">Agents</a>.</p>`,
  acts: {
    "sets-suggest": (_, __, api) => suggestBox(api),
    "sets-see"(id, _, api) {
      const { title, about, values } = setAt(api, id);
      showPlan(api, { title, about, rows: planOf(api, values), off: (one) => id === "usual-here" && Boolean(one.careful), done: `You use ${title} now.` });
    },
    "sets-name": (_, __, api) => api.show(html`<h2 tabindex="-1">Keep my settings as a set</h2><form class="s-name" data-act="sets-keep"><label for="set-name">Name of the set</label>
      <input id="set-name" name="name" maxlength="40" autocomplete="off" required><div class="actions"><button type="submit" class="btn go">Keep it</button>${btn("Close", { act: "amc-shut", quiet: true })}</div></form>`,
    { label: "Keep my settings as a set", look: "ask" }),
    "sets-keep"(_, form, api) { const name = form.elements.name.value.trim(); return own(api, "POST", name, `AMC keeps your settings as ${name}.`); },
    "sets-remove": (name, _, api) => api.ask(`Remove the set ${name}?`, "Your settings stay as they are. Only this set goes.", html`${btn("Remove it", { act: "sets-remove-yes", val: name })}${btn("Keep it", { act: "amc-shut", quiet: true })}`),
    "sets-remove-yes": (name, _, api) => own(api, "DELETE", name, `The set ${name} is gone.`)
  }
};
