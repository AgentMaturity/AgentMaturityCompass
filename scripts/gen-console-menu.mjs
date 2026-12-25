#!/usr/bin/env node
// Writes the static menu of every old console page from the one list in src/console/assets/shell.js (CANONICAL_NAV).
// A person without JavaScript gets the static menu. Run this after a change of that list:
//
//   npm run gen:console-menu
//
// It adds new links, takes out links that are gone, and leaves the order and everything else as it is. A page of the
// new look has no static menu, and a page with a short menu of its own (benchPortfolio) keeps it.
// tests/console/shell.test.ts fails when the pages were not written again.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CANONICAL_NAV } from "../src/console/assets/shell.js";

const MENU = /(<h1>amc<\/h1>\n)([\s\S]*?)(\n *<details class="nav-features"><summary>All features<\/summary>\n)([\s\S]*?)(\n *<\/details>)/;
const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const hrefOf = (line) => /<a href="([^"]+)"/.exec(line)?.[1];

function lineOf({ href, id, label, desc }) {
  const named = id ? ` id="${id}"` : "";
  return desc ? `        <a href="${href}"${named} title="${escape(desc)}">${escape(label)}<small class="nav-desc">${escape(desc)}</small></a>`
    : `        <a href="${href}"${named}>${escape(label)}</a>`;
}

/**
 * Known links keep their place, a new one comes after the link before it in the list. Headings stay.
 * ponytail: a new section needs its heading written once by hand, because the list keeps no heading for an experimental page.
 */
function update(block, links) {
  const byHref = new Map(links.map((link) => [link.href, link]));
  const lines = block.split("\n").filter((line) => !hrefOf(line) || byHref.has(hrefOf(line)))
    .map((line) => (hrefOf(line) ? lineOf(byHref.get(hrefOf(line))) : line));
  for (const [at, link] of links.entries()) {
    if (lines.some((line) => hrefOf(line) === link.href)) continue;
    lines.splice(lines.findIndex((line) => hrefOf(line) === links[at - 1]?.href) + 1, 0, lineOf(link));
  }
  return lines.join("\n");
}

/** The markup of a page with today's menu. A page without the shared menu comes back as it was. */
export const withMenu = (markup) => markup.replace(MENU, (_, start, main, open, more, close) =>
  start + update(main, CANONICAL_NAV.filter((link) => !link.group)) + open + update(more, CANONICAL_NAV.filter((link) => link.group)) + close);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const pages = fileURLToPath(new URL("../src/console/pages/", import.meta.url));
  const changed = readdirSync(pages).filter((name) => name.endsWith(".html")).filter((name) => {
    const markup = readFileSync(pages + name, "utf8");
    const next = withMenu(markup);
    if (next !== markup) writeFileSync(pages + name, next);
    return next !== markup;
  });
  process.stdout.write(`${changed.length} pages have a new menu.\n`);
}
