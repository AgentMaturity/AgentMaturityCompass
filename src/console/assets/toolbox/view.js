import { fill, html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { lead, waiting } from "../self/parts.js";
import { catalog, commands, groups, results } from "./facts.js";

function highlight(text, query) {
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return text.split(/([\p{L}\p{N}]+)/u).map(word => {
    const start = terms.find(term => word.toLowerCase().startsWith(term));
    return start ? html`<mark>${word.slice(0, start.length)}</mark>${word.slice(start.length)}` : word;
  });
}

function entry(item, q) {
  const lit = text => highlight(text, q);
  return html`<li><a href="${item.to}"><strong>${lit(item.name)}
    ${item.tried && html`<span class="sr">, still being tried out</span>${ico("alert", 17)}`}</strong>
    <small>${item.old === item.name ? "" : lit(item.old)}</small><i></i><b>${item.group}</b><span>${lit(item.text)}</span></a></li>`;
}

function book({ q = "", part = 0, turn }) {
  const { items, counts, heading } = results(q, part);
  return html`<div class="y-left"><div class="y-parts" role="group" aria-label="Parts">
    ${groups.map((group, i) => html`<button type="button" data-act="part" data-val="${i}"
      aria-pressed="${String(!q.trim() && part === i)}" class="${counts[i] ? "" : "gone"}">
      <span>${group}</span><b>${counts[i]}<span class="sr"> ${counts[i] === 1 ? "page" : "pages"}</span></b></button>`)}</div>
    <p>${catalog.length} pages.<br>${ico("alert", 17)} ${catalog.filter(item => item.tried).length} are still being tried out.</p></div>
    <div class="y-right"><div class="y-top">${btn("All parts", { act: "part", val: "", icon: "back", quiet: true })}
    <h2 tabindex="-1">${heading}</h2></div>${items.length ? html`<ul class="y-names">${items.map(item => entry(item, q))}</ul>
    <p class="y-key">The small word is the old name. At the right is the group.</p>` :
    html`<p>Try what you want to do, such as “stop”, “invite” or “cost”.</p>`}</div>
    ${turn && html`<i class="y-leaf ${turn}"></i>`}`;
}

export function view(state) {
  const pending = waiting(state, "All tools");
  if (pending) return pending;
  const rows = [...catalog].sort((a, b) => a.old.localeCompare(b.old)).map(item => [
    item.old, html`<a class="link" href="${item.to}"><code>${item.to.slice(1)}</code></a>`, item.name, item.group,
    item.tried ? "Still being tried out" : ""
  ]);
  return html`${lead("All tools.", "What do you want to do?")}
    <form class="y-find" data-lamp="1.1" role="search" data-act="first">
    ${ico("search", 26)}<input id="yFind" name="q" type="search" autocomplete="off" maxlength="200"
    aria-label="Search all tools" placeholder="Try “stop”, “cost” or “auditor”" value="${state.q}">
    <button class="btn go" type="submit">First match</button></form>
    <div class="y-book paper ${state.part === -1 && !state.q ? "" : "open"}">${book(state)}</div>
    <div class="block pro"><h2>Every page, by its old name</h2><div class="card y-all">
    ${table(["Old name", "Address", "Name", "Group", "State"], rows)}</div></div>
    ${cmd("amc commands --markdown", `Lists all ${commands.toLocaleString("en-GB")} commands of the terminal.`)}`;
}

export const acts = {
  first() {
    (document.querySelector(".y-names a") ?? document.querySelector(".y-right h2")).focus();
  },
  part(value, _, api) {
    const part = value === "" ? -1 : Number(value);
    document.getElementById("yFind").value = "";
    api.draw({ q: "", part, turn: part < api.state.part ? "back" : "next" });
    api.say(part < 0 ? "All parts" : groups[part]);
    if (matchMedia("(max-width:900px)").matches)
      document.querySelector(part < 0 ? ".y-parts button" : ".y-right h2").focus();
  }
};

export function mount(main, api) {
  const input = main.querySelector("#yFind"), pages = main.querySelector(".y-book");
  const narrow = matchMedia("(max-width:900px)");
  const update = () => {
    const q = input.value, part = narrow.matches ? -1 : 0;
    api.set({ q, part, turn: "" });
    fill(pages, book(api.state));
    pages.classList.toggle("open", Boolean(q.trim()) || part >= 0);
    api.say(pages.querySelector("h2").textContent);
  };
  input.addEventListener("input", update);
  narrow.addEventListener("change", update);
  return () => narrow.removeEventListener("change", update);
}
