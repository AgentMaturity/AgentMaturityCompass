// "Confirm the key…": the step that Schedules, a score and the page Folders wait for, offered where it is missing
// (src/studio/folderKey.ts). The box shows the fingerprint before it asks for the password. AMC never says yes by itself.
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { wordsOf } from "./card.js";

const PATH = "/api/v1/folders/key", COMMAND = "amc trust pin-monitor";
export const readKey = () => apiNativeRequest(PATH, { signal: AbortSignal.timeout(20_000) });

/** The button, and the command as the second way. */
export const keyOffer = ({ go = false } = {}) => html`<div class="actions">${btn("Confirm the key…", { act: "fo-key", go })}</div>${cmd(COMMAND, "The same in the terminal")}`;

const keyBox = ({ fingerprint }) => html`<h2 tabindex="-1">Confirm the key of this folder?</h2>
  <p>AMC signs every record of this folder with one key. This is its fingerprint:</p><p class="fo-print"><code>${fingerprint}</code></p>
  <p>Keep a copy of it outside this folder. If the page shows another one some day, somebody changed the key.</p>
  <p class="soft">AMC checks the records with this key first. This computer then accepts it for one year.</p>
  <form data-act="fo-key-yes"><label for="fo-key-word">Your password</label>
    <input id="fo-key-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
    <div class="actions"><button type="submit" class="btn go">Confirm the key</button>${btn("Not now", { act: "amc-shut" })}</div></form>`;

/** AMC made a file now that only the person can keep safe, so this stays until it is closed. */
const doneBox = (file) => html`<h2 tabindex="-1">The key is confirmed.</h2><p>Copy this file to a safe place away from this computer. You need it to confirm the key again in a year. Whoever has it can change what this computer trusts.</p>
  ${navigator.platform.startsWith("Mac") && html`<p>It lies in a hidden folder. Press “Copy where it is”. In the Finder press Shift, Command and G, paste it, and press Return.</p>`}
  <p class="fo-print"><code>${file}</code></p><div class="actions">${btn("Copy where it is", { act: "amc-copy", val: file })}${btn("Done", { act: "amc-shut", go: true })}</div>`;

/** The section of the page Folders. */
export const keySection = (key) => key && html`<section id="key" class="pane fo-here"><h2>The key for your records</h2>
  ${key.state === "confirmed" ? html`<p>You confirmed it on this computer. AMC checks every record with it.</p>`
    : html`<p>${key.words ?? "Nobody confirmed it on this computer yet. Plans and scores wait for that."}</p>`}
  ${key.fingerprint && html`<p class="fo-print soft"><code>${key.fingerprint}</code></p>`}
  ${key.state === "open" ? keyOffer() : key.state === "confirmed" && cmd(COMMAND, "Confirms it for another year")}</section>`;

let key = null; // the key in the open box
/** `after` reads the page again. */
export const keyActs = ({ after } = {}) => ({
  "fo-key": async (_, __, api) => {
    try { key = await readKey(); }
    catch (error) {
      if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
      return api.toast(wordsOf(error), { stay: true });
    }
    if (key.state === "open") return api.show(keyBox(key), { label: "Confirm the key", look: "ask" });
    if (key.state === "refused") return api.toast(key.words, { stay: true });
    api.toast("The key is confirmed already.");
    await after?.(api);
  },
  "fo-key-yes": async (_, form, api) => {
    const field = form.elements.password, button = form.querySelector("button[type=submit]"), password = field.value;
    field.value = "";
    button.disabled = true;
    let done;
    try {
      done = await apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { fingerprint: key.fingerprint, password } });
    } catch (error) {
      if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
      if (error.code === "PASSWORD_WRONG") field.focus(); else api.shut();
      return api.toast(wordsOf(error), { stay: true });
    } finally { button.disabled = false; }
    api.shut();
    await after?.(api);
    api.toast("The key is confirmed."); // in the place of an earlier note, such as a wrong password
    if (done.renewWith) api.show(doneBox(done.renewWith), { label: "The key is confirmed", look: "ask" });
  }
});
