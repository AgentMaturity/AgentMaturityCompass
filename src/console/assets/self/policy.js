import { html } from "../look/html.js";
import { table } from "../look/parts/table.js";

export const family = (report, key) => report?.families?.find(entry => entry.familyId === key);

export function approvals(report) {
  const rules = family(report, "approval-policy");
  if (!rules) return html`<p>AMC cannot read the approval rules now.</p>`;
  if (rules.integrity === "uninitialized") return html`<p>The approval rules have not been set up yet.</p>`;
  if (rules.integrity !== "trusted") return html`<p>AMC cannot check the approval rules. It refuses requests that need them.</p>`;
  return html`<div class="card">${table(["What needs a yes", "Rules in AMC’s own words"],
    rules.controls.map(rule => [rule.label, html`<ul>${rule.when.map(text => html`<li>${text}</li>`)}</ul>`]))}</div>`;
}
