import { html } from "../html.js";
import { ico } from "../icons.js";
import { btn } from "../kit.js";
import { dial } from "./dial.js";
import { agentUrl, owner } from "../../home/facts.js";
import { workLink } from "../../home/routes.js";
import { chatRole } from "../../self/facts.js";

export function agentHead(page, s, a) {
  const id = a.agentId, overview = agentUrl(id);
  const tabs = [["agent", "Overview", overview], ["agent-rules", "Rules"], ["agent-runs", "What it did"],
    ["tune", "Tests"], ["score", "Score", overview + "&tab=score"]];
  const visible = tabs.filter(([name]) => !a.watched || ["agent", "agent-runs", "score"].includes(name));
  const names = new Map((s.inventory?.agents ?? []).map(x => [x.agentId, x.agentName || x.agentId])), all = [...names.values()];
  const choices = [...new Set(["default", ...names.keys(), id])];
  /** @param {string} one */
  const nameOf = one => { const name = names.get(one) ?? one; return all.filter(x => x === name).length > 1 ? `${name} (${one})` : name; };
  return html`<header class="a-head">
    ${s.back && html`<a id="a4BackLink" href="./a4Project?project=${s.back}&amp;tool=score">Back to A4 score</a>`}
    <div class="title-row"><a href="./fleet">${ico("back")}All agents</a>
    ${s.inventory && html`<label for="agentPicker">Select agent <select id="agentPicker" name="agent">
      ${choices.map(choice => html`<option value="${choice}" ${choice === id && html`selected`}>${nameOf(choice)}</option>`)}
    </select></label>`}</div>
    <div class="a-name">${a.done != null && !a.watched && dial({ id: "head", done: a.done, size: 60, look: a.stopped ? "stopped" : "" })}
      <div>${page === "agent" ? html`<h1>${a.name}</h1>` : html`<p class="a-title">${a.name}</p>`}${a.job && html`<p class="soft">${a.job}</p>`}</div>
      <span class="chip">${a.say}</span>
      ${page === "agent" && !a.watched && !a.stopped && !a.unknown && !chatRole(s.me) && btn("Talk to it", { to: `./chat?agent=${encodeURIComponent(id)}&chat=new`, icon: "chat" })}
      ${a.mayStop && html`<button class="btn a-stop" type="button" id="stopAgent" aria-label="Stop ${a.name}" data-act="pause">${ico("stopped")} Stop it</button>`}
      ${!owner(s.me) && !a.watched && html`<span class="tiny">Ask an owner to stop or restart it.</span>`}
    </div>
    <nav class="a-tabs" aria-label="Agent pages">${visible.map(([key, label, to]) =>
      html`<a href="${to || workLink(key, id)}" ${key === page && html`aria-current="page"`}>${label}</a>`)}</nav>
    <p id="status" ${s.message ? html`data-result` : html`role="status"`}>${s.message}</p>
  </header>`;
}
