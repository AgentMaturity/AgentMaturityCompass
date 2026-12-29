// Everything a person can open: the six places of the bar, and every other page of the console by section.
import { toolboxPages } from "../toolboxPages.js";
import { experimentalPages } from "../pageTiers.js";
import { CANONICAL_NAV } from "../shell.js";

/**
 * The six places, in the order of the bar. `phone` marks the four that a phone has room for, the others stand behind
 * More. Until the new pages exist, a place opens the page that does its work today.
 */
export const PLACES = [
  { id: "home", name: "Home", to: "./home", text: "Where you start", phone: true },
  { id: "chat", name: "Chat", to: "./chat", text: "Ask an AI", phone: true },
  { id: "agents", name: "Agents", to: "./fleet", text: "The agents in this workspace", phone: true },
  { id: "approvals", name: "Approvals", to: "./approvals", text: "What waits for a yes or a no", phone: true },
  { id: "evidence", name: "Evidence", to: "./evidence", text: "What AMC recorded" },
  { id: "connections", name: "Connections", to: "./integrations", text: "The tools that work with AMC" }
];

const LAST = "Experimental";

/**
 * [title of a section, its pages], from the one menu list of the console (shell.js), so a new page is found here too.
 * `words` are other words by which a person may look for a page: its name on the old pages, or its section.
 * @returns {[string, { to: string, name: string, text?: string, icon: string, words?: string }[]][]}
 */
export function sections() {
  const today = new Map(CANONICAL_NAV.filter((link) => !link.person).map((link) => [link.href, link]));
  for (const [page, name, group, text, words, old] of toolboxPages) {
    const href = page === "score" ? "./score.html" : `./${page}`;
    const link = today.get(href) ?? { href, label: old, desc: text, section: experimentalPages.has(page) ? LAST : group };
    today.set(href, { ...link, label: old, words: `${name} ${link.label} ${words} ${text}` });
  }
  const places = PLACES.map((place) => {
    const { label = "", desc = "", words = "" } = today.get(place.to) ?? {};
    return { ...place, icon: place.id, words: `${label} ${desc} ${words}` };
  });
  const others = [...today.values()].filter((link) => !PLACES.some((place) => place.to === link.href));
  const titles = [...new Set(others.map((link) => link.section ?? "Work"))].sort((a, b) => Number(a === LAST) - Number(b === LAST));
  return [["Places", places], ...titles.map((title) => [title, others.filter((link) => (link.section ?? "Work") === title)
    .map(({ href, label, desc, words }) => ({ to: href, name: label, text: desc, words: `${title} ${words ?? ""}`, icon: "toolbox" }))])];
}

/** The name of the workspace, from the address: /w/<name>/console/… or /console/… */
export function workspaceName(path = location.pathname) {
  const name = /^\/w\/([^/]+)\//.exec(path)?.[1];
  return name ? decodeURIComponent(name) : "Local workspace";
}

/** What stands beside the sign of AMC: that name, or the folder where AMC works here. Nothing for the usual folder, which is AMC too. */
export const spaceOf = (me) => location.pathname.startsWith("/w/") ? workspaceName() : /^amc$/i.test(me?.folder ?? "") ? "" : me?.folder ?? "";
