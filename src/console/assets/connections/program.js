// A key that stays in the person's password program: AMC asks for it each time and keeps none. The words go to AMC only after the password.
import { apiNativeRequest } from "../api.js";
import { keys } from "../chat/server.js";
import { html } from "../look/html.js";
import { btn, seg } from "../look/kit.js";
import { takePassword } from "../skills/actions.js";
import { secret } from "../skills/view.js";
import { family } from "./facts.js";

/** Name, what the person types, an example. */
const PROGRAMS = { "1password": ["1Password", "The address of the entry", "op://Private/OpenAI/credential"], bitwarden: ["Bitwarden", "The name of the entry", "OpenAI"], pass: ["pass", "The name of the entry", "ai/openai"],
  keychain: ["Keychain on this Mac", "The name of the entry", "OpenAI key"], own: ["Another program", "The program, then each of its words on a line of its own", "/usr/local/bin/my-key\nopenai"] };
const mine = s => s.keys && s.me.roles.includes("OWNER") && !s.me.thisComputer && !s.can?.demo;
const select = (id, label, act, rows, chosen) => html`<label for="${id}">${label}</label><select class="l-input" id="${id}" name="${act}">${rows.map(([value, words]) => html`<option value="${value}"${value === chosen && html` selected`}>${words}</option>`)}</select>`;

/** `c`: the AI on whose page it stands. Without it the person picks the company. */
export function askProgram(s, c) {
  if (!mine(s) || (c && (c.kind !== "key" || c.from === "env"))) return "";
  const is = c && s.keys.companies.find(one => one.id === family(c.provider))?.asks, from = s.asking?.from ?? "1password", [, label, like] = PROGRAMS[from];
  return html`<section class="block"><h2>A key from your password program</h2>
    <p>${is ? `AMC asks ${is} once each time a chat or a program of AMC starts.` : "AMC can ask 1Password, Bitwarden, pass or the Keychain each time, and keep no key itself."}</p>
    ${!s.asking ? html`<div class="actions">${btn(is ? "Choose another program" : "Ask my password program each time", { act: "askOpen" })}</div>` : html`<form data-act="askLook">
      ${c ? html`<input type="hidden" name="provider" value="${family(c.provider)}">` : select("ask-company", "Key of", "provider", s.keys.companies.filter(one => !one.host || one.keyName).map(({ id, name }) => [id, name]), s.asking.provider ?? "openai")}
      ${seg("askFrom", from, Object.entries(PROGRAMS).filter(([id]) => id !== "keychain" || navigator.platform.startsWith("Mac")).map(([id, [name]]) => [id, name]), "Password program")}
      <label for="ask-words">${label}</label>${from === "own" ? html`<textarea class="l-input" id="ask-words" name="words" rows="3" required spellcheck="false" autocapitalize="off" placeholder="${like}"></textarea>`
        : html`<input class="l-input" id="ask-words" name="words" maxlength="1000" required autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${like}">`}
      <p class="tiny">AMC starts the program with your rights, outside the fence, and takes the first line of its answer. It stays in memory until AMC ends.${from === "bitwarden" ? " Bitwarden is open for AMC only when BW_SESSION was set where AMC started." : ""}</p>
      <div class="actions"><button class="btn">Ask it now</button>${btn("Leave it", { act: "askShut", quiet: true })}</div></form>`}</section>`;
}

export const askActs = {
  askOpen: (_, b, api) => { api.draw({ asking: {}, result: "" }); document.getElementById("ask-words")?.focus(); },
  askShut: (_, b, api) => api.draw({ asking: null }),
  askFrom: (from, b, api) => { api.draw({ asking: { from, provider: document.querySelector('form[data-act="askLook"]').elements.provider.value } }); document.getElementById("ask-words")?.focus(); },
  askLook: (_, form, api) => {
    const { provider, words } = Object.fromEntries(new FormData(form)), from = api.state.asking.from ?? "1password", one = api.state.keys.companies.find(({ id }) => id === provider), [name] = PROGRAMS[from];
    api.set({ ask: { provider, from, words: from === "own" ? words.split("\n").map(word => word.trim()).filter(Boolean) : [words.trim()], ...(one?.address && { address: one.address }) } });
    api.show(html`<h2 tabindex="-1">Ask ${from === "own" ? "this program" : name} for the key of ${one.name}</h2><p>It runs with your rights, outside the fence. AMC tests the key at ${one.host ?? one.name}.${one.saved ? " A key that AMC keeps for it now goes away." : ""}</p>
      ${secret("askYes", "", "Ask it now")}`, { label: "Confirm your decision", look: "ask" });
  },
  askYes: async (_, form, api) => {
    const password = takePassword(form);
    if (!password) return;
    try {
      // The person may have to unlock the program first, so this waits longer than the other steps.
      const { words } = await apiNativeRequest("/api/v1/key-program", { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { ...api.state.ask, password }, signal: AbortSignal.timeout(90000) });
      api.shut();
      api.draw({ keys: await keys("status"), asking: null, result: words });
    } catch (error) { api.toast(error.message, { stay: true }); }
  }
};
