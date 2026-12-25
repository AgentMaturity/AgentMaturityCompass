import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { close } from "./parts.js";

export const actions = {
  READ_ONLY: "Read", WRITE_LOW: "Make a small change", WRITE_HIGH: "Make a change that is hard to undo",
  DEPLOY: "Put a version into use", SECURITY: "Change security or keys", FINANCIAL: "Spend money",
  NETWORK_EXTERNAL: "Reach outside this computer", DATA_EXPORT: "Send data out", IDENTITY: "Change accounts"
};
const roles = { OWNER: "owner", APPROVER: "approver", AUDITOR: "auditor" };
const number = n => ["no", "one", "two"][n] ?? String(n);
export function who({ votes, roles: allowed, twoPeople }) {
  if (!votes) return "No one has to say yes";
  const names = Object.keys(roles).filter(role => allowed.includes(role)).map(role => roles[role]);
  const choices = new Intl.ListFormat("en", { type: "disjunction" }).format(names);
  if (votes === 1) return `one ${choices}`;
  return twoPeople ? `${number(votes)} different people, each an ${choices}` :
    `${number(votes)} approvals from ${choices}. One person may answer more than once`;
}
export const duration = n => `${n} minute${n === 1 ? "" : "s"}`;
export function approvals(policy, edit) {
  if (policy?.state === "missing") return html`<p>Set up the rules to see who can answer each request.</p>`;
  if (policy?.state !== "signed") return html`<p>AMC cannot check the approval rules. It refuses requests that need them.</p>`;
  return html`<div class="card y-rules">${Object.entries(actions).map(([key, name]) => {
    const rule = policy.kinds[key];
    const row = html`<strong>${name}<span class="pro"> ${key}</span></strong>
      ${rule ? html`<span class="y-seats" aria-hidden="true">${Array.from({length: Math.min(2,rule.votes)}, () => ico("person",22))}</span>
      <span>${who(rule)}${rule.ownYesFor?.includes("bash") ? ". One yes is enough to run a command in a chat" : rule.ownYesFor?.includes("web_fetch") && ". One yes is enough to open a web page in a chat"}</span><span>${rule.votes > 0 && `waits ${duration(rule.minutes)}`}</span>`
      : html`<span>No rule. AMC refuses this request.</span>`}`;
    return edit && rule && policy.digest ? html`<button type="button" data-act="editRule" data-val="${key}">${row}${ico("edit")}</button>`
      : html`<div>${row}</div>`;
  })}</div>`;
}

const submit = label => html`<div class="actions"><button class="btn go" type="submit">${label}</button>${close("Cancel")}</div>`;

export function editor(key, rule) {
  return html`<form data-act="previewRule" data-val="${key}" class="y-invite">
    <h2 tabindex="-1">${actions[key]}</h2>
    <label>How many times must someone say yes?<input type="number" min="0" required id="votes" name="votes" value="${rule.votes}"></label>
    <label>Minutes to wait<input type="number" min="1" max="525600" required id="minutes" name="minutes" value="${rule.minutes}"></label>
    <fieldset><legend>Who can say yes?</legend>${Object.entries(roles).map(([role, label]) => html`<label class="y-pick">
    <input type="checkbox" name="roles" id="allow-${role}" value="${role}" ${rule.roles.includes(role) && html`checked`}>${label}</label>`)}</fieldset>
    <fieldset><label class="y-pick"><input type="checkbox" id="distinct" name="distinct" ${rule.twoPeople && html`checked`}
      ${rule.twoPeopleStay && html`disabled aria-describedby="distinct-why"`}>Each yes must come from a different person</label>
    ${rule.twoPeopleStay && html`<p id="distinct-why">AMC keeps this on for this kind.</p>`}</fieldset>
    ${submit("Preview change")}</form>`;
}

function details(label, rule) {
  return html`<section><h3>${label}</h3><p>Approvals needed: ${rule.requiredApprovals}. Time: ${duration(rule.ttlMinutes)}.</p>
    <p>May answer: ${rule.rolesAllowed.map(role => roles[role]).join(", ")}.</p>
    <p>${rule.requireDistinctUsers ? "Each yes must come from a different person." : "One person may answer more than once."}</p></section>`;
}

export function review(result) {
  return html`<form class="y-invite" data-act="saveRule"><h2 tabindex="-1">${actions[result.actionClass]}</h2>
    ${details("Before", result.before)}${details("After", result.after)}
    ${result.weaker.map((warning,i) => html`<label class="y-warning">${warning}
      <span><input required type="checkbox" id="weaker-${i}" name="weaker" value="${i}"> Yes, make it weaker</span></label>`)}
    ${submit("Save this rule")}</form>`;
}
