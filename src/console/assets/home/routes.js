// Peer pages are installed in separate commits. Keep working addresses until their menu entries arrive.
import { CANONICAL_NAV, PAGE_NAMES } from "../shell.js";

export function installed(page) {
  return Object.hasOwn(PAGE_NAMES, page) || CANONICAL_NAV.some(entry => entry.href === "./" + page);
}

export function workLink(page, id) {
  const fallback = { "agent-rules": "governor", "agent-runs": "runtime", tune: "assurance" };
  return `./${installed(page) ? page : fallback[page]}?agent=${encodeURIComponent(id)}`;
}

export const stops = installed("stop-all") ? "./stop-all" : "./fleet#stops";
