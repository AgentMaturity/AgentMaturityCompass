import { desktopPreview, windowsPreview } from "../../a4Html.js";
import { show } from "../boxes.js";
import { html } from "../html.js";
import { ico } from "../icons.js";
import { btn } from "../kit.js";

const WAITS = ["approvals", "What waits for your yes will stand here.",
  "An agent stops before a step that you want to see. You say yes or no."];
const AGENTS = ["agents", "Your agents will stand here.",
  "An agent is an AI helper with one job. You set its limits. AMC writes down what it does."];
/** By page: the icon, what will stand there, and why a person wants it. */
const PAGES = new Map(Object.entries({
  fleet: AGENTS, agent: AGENTS, a4: AGENTS, "agent-rules": AGENTS, "agent-runs": AGENTS, tune: AGENTS, "stop-all": AGENTS, incident: AGENTS,
  approvals: WAITS, memory: WAITS,
  connect: ["connections", "This needs an account.", "AMC writes down who let a program in. You can already connect an AI and chat."],
  evidence: ["evidence", "Your evidence will stand here.", "What an AI did, when it did it, and who said yes. AMC signs every record."],
  profile: ["person", "You will stand here.", "Your name, where you are signed in, and what AMC may remember about you."],
  users: ["person", "The people you work with will stand here.", "Who may say yes, who runs the agents, and who only looks."],
  "house-rules": ["approvals", "The rules of the house will stand here.", "Limits that hold for every agent in this workspace."]
}));

/** The way to an account in a browser: the terminal is the proof that the person is at this computer. */
const inTerminal = html`<div class="cmd"><code>amc account</code><button type="button" class="icon-btn"
  data-act="amc-copy" data-val="amc account" aria-label="Copy the command">${ico("copy", 18)}</button></div>`;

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
    ${!mac && !named && html`<p>Type this in the terminal. AMC then opens a page for your name and a password.</p>${inTerminal}`}
    <div class="actions">${named ? btn("Sign in", { to: "./login", go: true })
      : mac && btn("Make an account", { to: "./keep-my-work", go: true })}
      ${btn("Not now", { act: "amc-shut", quiet: mac || named })}</div>`;
}

/** @returns {import("../html.js").Html} A page of a person without an account: what will stand here, and how to get it. */
export function accountView(page, title, mac) {
  const [icon, what, why] = PAGES.get(page) ?? ["person", `${title} needs an account.`, "With an account AMC knows who decided."];
  return html`<section class="w-start a-door"><div class="a-art" data-lamp="1.1" aria-hidden="true"><i></i><i class="pane">${ico(icon, 44)}</i><i></i></div>
    <h1>${what}</h1><p class="w-line">${why}</p>
    <div class="pane a-steps">${mac ? html`<p><strong>Make an account to keep your work.</strong>
      It is a name and a password on this computer.</p>${btn("Make an account", { to: "./keep-my-work", go: true })}`
      : html`<ol><li><strong>Type this in the terminal.</strong>${inTerminal}</li>
      <li><strong>Choose a name and a password.</strong><span>AMC opens the page for it. Your chats stay yours.</span></li></ol>`}</div>
    ${btn("Ask a question first", { to: "./chat", quiet: true, icon: "chat" })}</section>`;
}

/** @returns {void} Open only from a press, never from a background read. */
export function showAccount(action, me, detail) {
  show(accountContent(action, me, macApp(), detail), { label: action, look: "ask" });
}
