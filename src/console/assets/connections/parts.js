import { html } from "../look/html.js";
import { address, btn } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { SHAPE, solid } from "./art.js";

export const back = html`<a class="l-back" href="./integrations">${ico("back")} Connections</a>`;
export const lede = (title, next, sub) => html`<div class="lede"><h1>${title}${next && html` <span>${next}</span>`}</h1>
  ${sub && html`<p class="sub soft">${sub}</p>`}</div>`;
export const open = id => "./integrations?open=" + encodeURIComponent(id);
export const again = () => btn("Try again", { act: "amc-again", go: true });
export const chat = () => btn("Ask it something", { to: "./chat?chat=new", go: true, icon: "chat" });
export const command = (text, label = "Copy command") => html`<div class="l-command"><code>${text}</code>
  ${btn(label, { act: "amc-copy", val: text, icon: "copy" })}</div>`;
export const info = rows => html`<dl class="facts">${rows.filter(Boolean).map(([k,v]) =>
  html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>`;
export const rings = html`<svg class="l-rim" viewBox="0 0 64 64" aria-hidden="true"><circle class="l-track" cx="32" cy="32" r="30"/>
  <circle class="l-ring" cx="32" cy="32" r="30"/></svg>`;
export const look = c => c.problem ? "gone" : c.stop ? "stopped" : c.free ? "l-out" : "on";
export const seat = c => html`<div class="l-mid"><div class="l-hub l-seat ${look(c)}" aria-hidden="true">
  <span class="l-lamp" data-lamp="1"></span>${rings}<svg class="l-empty" viewBox="0 0 100 100"><path d="${SHAPE[c.icon]}"/></svg>
  ${solid(c.icon)}</div>${c.fig && html`<p class="l-under">${c.fig}</p>`}</div>`;
export function plug(c, side = "out") {
  const icon = { terminal: "computer", tool: "toolbox", bell: "alert", box: "book" }[c.icon] ?? c.icon;
  const inside = html`<span class="l-jack" aria-hidden="true">${rings}${ico(icon, 26)}
    ${c.rank > 0 && html`<b class="l-nth">${c.rank}</b>`}</span>
    <span class="l-t"><strong>${c.name}${c.ai && c.ai !== c.name && html` <span class="l-ai-name">${c.ai}</span>`}</strong>
    ${c.rank > 0 && html`<i class="sr">Place ${c.rank}</i>`}<span>${c.text}</span></span>
    <span class="l-fig">${c.fig && html`<b>${c.fig}</b>`}</span>`;
  const cls = `l-plug ${look(c)}${c.rank === 1 ? " first" : ""}`;
  if (!c.to && !c.id) return html`<div class="${cls}" data-side="${side}">${inside}</div>`;
  return html`<a class="${cls}" data-side="${side}" href="${address(c.to || open(c.id))}">${inside}</a>`;
}
