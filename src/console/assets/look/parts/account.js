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
  evidence: ["evidence", "The records of your work stand here.", "What an AI did, when it did it, and who said yes. AMC writes and signs them from your first question on. With an account you can read them on this page."],
  profile: ["person", "You will stand here.", "Your name, where you are signed in, and what AMC may remember about you."],
  users: ["person", "The people you work with will stand here.", "Who may say yes, who runs the agents, and who only looks."],
  "house-rules": ["approvals", "The rules of the house will stand here.", "Limits that hold for every agent in this workspace."],
  "ai-rules": ["approvals", "What an AI may do will stand here.", "Read files, change files, run commands. You switch each of them on or off."],
  "about-you": ["memory", "What AMC remembers about you will stand here.", "You see every line. You can change it or take it out."],
  organisation: ["approvals", "A draft of rules for an organisation will stand here.", "The owner of this computer writes it, and an administrator signs it."],
  "folder-instructions": ["file", "What this folder tells an AI will stand here.", "An AI reads these files before your question. You can read and change them."],
  skills: ["edit", "Your skills will stand here.", "A skill shows an AI how you do one kind of work. You explain it once."],
  bring: ["folder", "Your things from other assistants will stand here.", "Notes and skills from Claude, Codex and others. You choose what comes along."],
  schedules: ["chat", "Your plans will stand here.", "AMC asks an AI at the times you choose. Each answer becomes a chat."],
  folders: ["folder", "The folders that AMC trusts will stand here.", "A trusted folder may bring its own instructions, skills and tool programs."],
  example: ["agents", "A clinic, from the question to the sealed file.", "An agent wants to write a letter. AMC stops it, and you decide."]
}));

/** The way to an account in a browser: the terminal is the proof that the person is at this computer. */
const inTerminal = command => html`<div class="cmd"><code>${command}</code><button type="button" class="icon-btn"
  data-act="amc-copy" data-val="${command}" aria-label="Copy the command">${ico("copy", 18)}</button></div>`;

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
export function accountContent(action, me, mac, detail = "", why = "This needs an account, so that AMC knows who decided.") {
  const named = me?.account === true;
  return html`<h2 tabindex="-1">${action}</h2>
    ${/^A key from .+ is saved already\./.test(detail) && !named && html`<p>${detail}</p>`}
    <p>${why}</p>
    <p>AMC takes everybody who uses this computer account for one person.</p>
    ${!mac && !named && html`<p>Type this in the terminal. AMC then opens a page for your name and a password.</p>${inTerminal("amc account")}`}
    <div class="actions">${named ? btn("Sign in", { to: "./login", go: true })
      : mac && btn("Make an account", { to: "./keep-my-work", go: true })}
      ${btn("Not now", { act: "amc-shut", quiet: mac || named })}</div>`;
}

/** A page that a person cannot use yet: what will stand here, and how to get it. */
function door(page, title, steps, other) {
  const [icon, what, why] = PAGES.get(page) ?? ["person", `${title} needs an account.`, "With an account AMC knows who decided."];
  return html`<section class="w-start a-door"><div class="a-art" data-lamp="1.1" aria-hidden="true"><i></i><i class="pane">${ico(icon, 44)}</i><i></i></div>
    <h1>${what}</h1><p class="w-line">${why}</p><div class="pane a-steps">${steps}</div>${other}</section>`;
}

/** @returns {import("../html.js").Html} For a person without an account. */
export const accountView = (page, title, mac) => door(page, title, mac ? html`<p><strong>Make an account to keep your work.</strong>
      It is a name and a password on this computer.</p>${btn("Make an account", { to: "./keep-my-work", go: true })}`
  : html`<ol><li><strong>Type this in the terminal.</strong>${inTerminal("amc account")}</li>
      <li><strong>Choose a name and a password.</strong><span>AMC opens the page for it. Your chats stay yours.</span></li></ol>`,
btn("Ask a question first", { to: "./chat", quiet: true, icon: "chat" }));

/** @returns {import("../html.js").Html} For somebody who looks at the example: it has no account, so there is nothing to sign in to. */
export const practiceView = (page, title, mac) => door(page, title, mac ? html`<p><strong>This page needs your own workspace.</strong>
      The example has only made-up data.</p>${btn("Open My Workspace", { to: "./open-my-workspace", go: true })}`
  : html`<p><strong>This page needs your own AMC.</strong> Type this in a terminal.</p>${inTerminal("amc")}`,
btn("See an agent at work", { to: "./chat?agent=default&sample=1", quiet: true, icon: "agents" }));

/** @returns {void} Open only from a press, never from a background read. */
export function showAccount(action, me, detail, why) {
  show(accountContent(action, me, macApp(), detail, why), { label: action, look: "ask" });
}
