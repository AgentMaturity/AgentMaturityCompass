import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { facts, lede, link } from "../look/parts/facts.js";
import { notice, unavailable } from "../mine/common.js";
import { counted, secret } from "../skills/view.js";
import { day } from "../look/dates.js";
import { heading, short, stateWords } from "./facts.js";
import { nativeSection } from "./native.js";

const toggle = ({ name, state }) => html`<button type="button" class="s-sw" role="switch" id="p-on-${name}" data-act="p-switch" data-val="${name}" aria-checked="${String(state === "on")}"
  aria-label="Use ${name}"><i></i>${state === "on" ? "On" : "Off"}</button>`;

function card(one, s) {
  const from = one.address === null;
  return html`<li class="pane p-card" id="plugin-${one.name}">
    <h3><span>${one.name}</span>${!s.readOnly && (one.state === "on" || one.state === "off") && toggle(one)}</h3>
    <p>${stateWords(one)}${one.wait > 0 && html` ${link("./skills", "Read what waits")}`}</p>
    ${one.leaves && html`<p class="soft">${one.leaves}${/tool program/.test(one.leaves) && html` Did Claude Code install this plugin too? Then copy its tool programs under ${link("./bring", "Bring your things")}.`}</p>`}
    ${facts([from ? ["Folder", one.folder] : ["From", one.address], !from && ["Version", short(one.version)], ["Added", day(one.addedAt)]])}
    <div class="pro">${facts([!from && ["Whole version", one.version], !from && ["Folder", one.folder], ["Fingerprint", one.mark]])}</div>
    ${!s.readOnly && html`<div class="actions">${!from && btn(one.state === "changed" || one.state === "gone" ? "Fetch it again" : "Look for a newer version", { to: "./plugins?add=1&of=" + encodeURIComponent(one.name) })}
      ${btn("Remove it", { act: "p-remove", val: one.name })}</div>`}
    ${from && one.state === "changed" && cmd("amc skills add-plugin " + one.folder, null)}</li>`;
}

export function addonsView(s) {
  const fallback = unavailable(s, "Add-ons");
  if (fallback) return fallback;
  const [known, fresh] = heading(s.plugins), none = s.plugins.length === 0;
  return html`${notice(s)}${lede(known, fresh, none && "A plugin for Claude Code brings skills and commands. AMC takes these, and each one waits until you read it.")}
    ${!s.readOnly && html`<div class="actions"${none && html` data-lamp`}>${btn("Add a plugin", { to: "./plugins?add=1", icon: "plus", go: none })}</div>`}
    ${!none && html`<section><h2 class="sr">Plugins for Claude Code</h2><ul class="p-cards">${s.plugins.map(one => card(one, s))}</ul></section>`}
    ${!none && counted(s, "p-again")}
    ${nativeSection(s)}
    <section class="pro"><h2>In a terminal</h2>${cmd("amc skills plugins", "The same as here")}${cmd("amc skills add-plugin <folder>", "Add one from a folder of this computer")}</section>`;
}

export const confirmSwitch = ({ name }, off) => html`<h2 tabindex="-1">Switch ${name} ${off ? "off" : "on"}</h2>
  <p>${off ? "No chat uses its skills then, not even when you type a name. Everything stays where it is." : "The skills of it that you accepted work again in the next chat."}</p>${secret("p-switched", name, off ? "Switch it off" : "Switch it on")}`;
export const confirmRemoval = ({ name, address }) => html`<h2 tabindex="-1">Remove ${name}</h2>
  <p>No chat uses its skills any more. ${address === null ? "Its folder stays where it is." : "AMC puts its copy among the removed skills and deletes nothing."}</p>${secret("p-removed", name, "Remove it")}`;
