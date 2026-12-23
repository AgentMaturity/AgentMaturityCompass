import { desktopPreview, windowsPreview } from "../../a4Html.js";
import { show } from "../boxes.js";
import { html } from "../html.js";
import { btn } from "../kit.js";

/** @returns {boolean} */
export const macApp = () => desktopPreview() && !windowsPreview();

/** @returns {boolean} */
export const accountNeeded = error => error?.status === 403 && error.code === "ACCOUNT_NEEDED";

/** @returns {import("../html.js").Html} Place just below the message bar. */
export function keepMyWork(me) {
  return html`${me?.thisComputer && me.account === false && html`<p class="small soft">Kept on this computer.
    ${btn("Keep my work", { act: "amc-account", quiet: true })}</p>`}`;
}

/** @returns {import("../html.js").Html} */
export function accountContent(action, me, mac, detail = "") {
  const named = me?.account === true;
  return html`<h2 tabindex="-1">${action}</h2>
    ${/^A key from .+ is saved already\./.test(detail) && !named && html`<p>${detail}</p>`}
    <p>This needs an account, so that AMC knows who decided.</p>
    <p>AMC takes everybody who uses this computer account for one person.</p>
    ${!mac && !named && html`<p>Type amc account in the terminal.</p>`}
    <div class="actions">${named ? btn("Sign in", { to: "./login", go: true })
      : mac && btn("Make an account", { to: "./keep-my-work", go: true })}
      ${btn("Not now", { act: "amc-shut", quiet: mac || named })}</div>`;
}

/** @returns {void} Open only from a press, never from a background read. */
export function showAccount(action, me, detail) {
  show(accountContent(action, me, macApp(), detail), { label: action, look: "ask" });
}
