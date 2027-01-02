// How the page Folders looks.
import { day } from "../look/dates.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd } from "../look/kit.js";
import { back, lede } from "../look/parts/facts.js";
import { headWords } from "./card.js";
import { keySection } from "./key.js";

/** The last part of a path is the name that a person knows. */
const nameOf = (path) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
const when = (since) => since === null ? "AMC was set up in it." : `Trusted since ${day(since)}.`;

const row = (starts) => (one) => html`<li class="pane fo-row">${ico("folder", 26)}<div><h3><bdi data-named>${nameOf(one.path)}</bdi>${one.here && html` <span class="fo-tag">This folder</span>`}</h3>
    <p class="fo-path"><bdi data-named>${one.path}</bdi></p>
    <p class="soft">${one.state === "gone" ? "This folder is not there any more. Take it off the list." : when(one.since)}</p>
    ${one.state === "stopped" && (one.command ? html`<p>AMC does not run there. ${starts ? "Start it here, or type this in a terminal:" : "Type this in a terminal:"}</p><div data-named>${cmd(one.command, null)}</div>` : html`<p>AMC does not run there. Go to this folder in a terminal and type amc.</p>`)}</div>
  <div class="actions">${one.address && btn("Open it", { to: one.address })}${starts && one.state === "stopped" && btn("Start AMC there…", { act: "fo-start", val: one.id })}${btn(one.state === "gone" ? "Take it off the list…" : "Stop trusting it…", { act: "fo-end", val: one.id })}</div></li>`;

/** Another page led here (look/parts/facts.js, toFolders). */
export const cameFrom = () => { const to = new URLSearchParams(globalThis.location?.search ?? "").get("back"); return to && /^\.\/[\w-]+(?:\?.*)?$/.test(to) ? to : null; };
const wayBack = () => cameFrom() ? back(cameFrom(), "Back to where you were") : back("./settings", "Settings");

export function foldersView({ owner, list, key }) {
  if (!owner) return html`${wayBack()}${lede("Folders.", "An owner decides which folders AMC trusts.", "Ask an owner of this folder.")}`;
  const { here, folders } = list, open = here.state !== "trusted";
  return html`${wayBack()}${lede("Folders.", folders.length === 0 ? "You trust no folder yet." : folders.length === 1 ? "You trust one folder." : `You trust ${folders.length} folders.`,
    "A trusted folder may bring its own instructions, skills and tool programs. In every other folder AMC leaves them out.")}
    ${open && html`<section class="pane fo-here" data-lamp><h2><bdi data-named>${nameOf(here.path)}</bdi></h2>
      <p>${here.words ?? (headWords(here) || "This folder brings nothing of its own now.")}</p>
      ${here.state !== "unreadable" && html`<div class="actions">${btn("Trust it…", { act: "fo-trust", go: true })}</div>`}</section>`}
    ${folders.length > 0 && html`<ul class="fo-list" role="list">${folders.map(row(list.starts))}</ul>`}
    ${keySection(key)}
    ${cmd("amc trust workspace --status", "Shows in a terminal if you trust the folder there.")}`;
}

/** The box before a yes ends. */
export function endView(one) {
  return html`<h2 tabindex="-1">${one.state === "gone" ? "Take off the list" : "Stop trusting"}: <bdi data-named>${nameOf(one.path)}</bdi></h2>
    <p>${one.state !== "gone" ? "New chats there leave out its instructions, skills, programs, keys and tool programs. What an open chat has read already stays in that chat." : "AMC forgets that you trusted it."} No file changes.</p>
    <form data-act="fo-end-yes"><label for="fo-end-word">Your password</label>
      <input id="fo-end-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
      <div class="actions"><button type="submit" class="btn go">${one.state === "gone" ? "Take it off the list" : "Stop trusting it"}</button>${btn("Not now", { act: "amc-shut" })}</div></form>`;
}

/** The box before AMC starts in another folder. */
export const startView = (one) => html`<h2 tabindex="-1">Start AMC in <bdi data-named>${nameOf(one.path)}</bdi></h2>
  <p>That folder has its own people, rules and records. You sign in there, and that ends your sign-in here. AMC here goes on running.</p>
  <form data-act="fo-start-yes"><label for="fo-start-word">Your password for this folder</label>
    <input id="fo-start-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
    <div class="actions"><button type="submit" class="btn go">Start it</button>${btn("Not now", { act: "amc-shut" })}</div></form>`;
