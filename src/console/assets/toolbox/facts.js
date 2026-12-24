import { search } from "../look/find.js";
import { experimentalPages } from "../pageTiers.js";
import { toolboxPages } from "../toolboxPages.js";

// Written by scripts/gen-counts.mjs from the command inventory, which leaves out hidden commands.
export const commands = 1590;
export const catalog = toolboxPages.map(([page, name, group, text, more, old]) =>
  ({ page, name, group, text, old, words: `${old} ${more} ${page}`, tried: experimentalPages.has(page), to: page === "native-tasks" ? "./chat?chat=new&folder=1" : page === "score" ? "./score.html" : `./${page}` }));
export const groups = [...new Set(catalog.map(entry => entry.group))];

export function results(query = "", part = 0) {
  const q = query.trim();
  const group = groups[part] ?? groups[0];
  const hits = q ? search(q, catalog, catalog.length) : catalog;
  const items = q ? hits : catalog.filter(item => item.group === group);
  const counts = groups.map(key => hits.filter(item => item.group === key).length);
  const heading = !q ? group : items.length ? `${items.length} found for “${q}”` : `Nothing is called “${q}”`;
  return { items, counts, heading };
}
