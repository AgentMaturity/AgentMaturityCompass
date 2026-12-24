import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { rolesOf } from "../self/facts.js";
import { close } from "../self/parts.js";
import { where } from "./facts.js";

const submit = text => html`<div class="actions"><button type="submit" class="btn go">${text}</button>${close("Not now")}</div>`;
const warning = html`<p>Adding another person ends approval of your own work on projects for good. Open requests will be asked again. This cannot be undone.</p>`;

export function invite() {
  return html`<form class="y-invite" data-act="create">
    <h2>Invite someone</h2><label>First and last name (optional)
    <input id="yName" name="display" autocomplete="off" maxlength="128" autofocus></label>
    <small>AMC saves this name for signatures. Leave it blank to let them set it once.</small>
    <label>Name for signing in<input id="yLogin" name="username" autocomplete="off" maxlength="64"></label>
    <fieldset><legend>What may this person do?</legend>
    <label class="y-pick"><input type="radio" id="approver" name="role" value="one" checked><span><strong>Approver</strong>
    <small>Says yes or no to plans and changes.</small></span></label>
    <label class="y-pick"><input type="radio" id="operator" name="role" value="operator"><span><strong>Operator</strong>
    <small>Chats with AIs and gives agents work.</small></span></label>
    <label class="y-pick"><input type="radio" id="auditor" name="role" value="audit"><span><strong>Auditor</strong>
    <small>Reads records and checks the rules.</small></span></label>
    <label class="y-pick"><input type="radio" id="both" name="role" value="both"><span><strong>Approver and auditor</strong>
    <small>Can also check the rules.</small></span></label>
    <label class="y-pick"><input type="radio" id="viewer" name="role" value="look"><span><strong>Viewer</strong>
    <small>Reads the pages. Changes nothing.</small></span></label></fieldset>${warning}
    ${submit("Make the first password")}</form>`;
}

export function instructions(host, address) {
  if (host === undefined) return html`<p>Checking the address…</p>`;
  return html`<p>${where(host)}</p>${host && !["127.0.0.1","localhost","::1"].includes(host) &&
    html`<p>${address}</p>${btn("Copy the address", { act: "amc-copy", val: address, icon: "copy" })}`}`;
}

/** The first password on paper. It is shown once, here and on the plan of an agent. */
export const slip = (login, firstPassword) => html`<div class="paper y-ticket"><small>Signs in as</small>
    <strong>${login}</strong><small>First password</small><strong class="mono">${firstPassword}</strong></div>`;

export function ticket(result, host, address) {
  const login = result.user.username, name = result.user.fullName || login;
  return html`<div class="y-invite"><h2>${name} can sign in now</h2>${slip(login, result.firstPassword)}
    <p>Tell them the first password yourself. Do not put it in a mail. AMC shows it only now. You can set a new one on this page.</p>
    <h3>Where ${name} signs in</h3><div id="inviteAddress" role="status">${instructions(host, address)}</div>
    <h3>What to do next</h3><p>${result.user.workspaceRoles?.includes("OPERATOR")
      ? "Tell them to sign in and choose Open Chat to ask an AI a question."
      : result.user.workspaceRoles?.includes("VIEWER") ? "Tell them to sign in. They can look at the agents and the records."
      : `Add ${name} to a job. Then two people decide there. That is not an independent review.`}</p>
    <div class="actions">${btn("I wrote it down", { act: "amc-shut", go: true })}</div></div>`;
}

export function reset(name) {
  return html`<form class="y-invite" data-act="savePassword" data-val="${name}">
    <h2>A new password for ${name}?</h2><p>The old one stops working at once. AMC signs ${name} out everywhere. AMC tells ${name} and the other owners who set the new password.</p>
    <label>New password for ${name} (at least 12 characters)
    <input id="newPassword" name="password" type="password" autocomplete="new-password" minlength="12" required autofocus></label>
    <p>AMC has suggested a password. Copy it now or type another one. Give it in person once it is saved.</p>
    <div class="actions">${btn("Show", { act: "reveal" })}${btn("Copy", { act: "copyPassword" })}</div>
    <label hidden id="phoneStep">The next six-digit code from your own authenticator
    <input id="phoneCode" name="code" type="text" inputmode="numeric" autocomplete="one-time-code"></label>
    ${submit("Next")}</form>`;
}

export function stepOff(name) {
  return html`<form class="y-invite" data-act="saveStepOff" data-val="${name}">
    <h2>Take the second step off ${name}?</h2><p>Do this when ${name} has lost the phone and the recovery codes. The old phone stops counting. Then the password alone lets ${name} in, or ${name} links a new phone at the next sign-in when everybody needs one.</p>
    <p>Ask ${name} in person first. AMC tells ${name} and the other owners who did it.</p>
    <label>The six numbers from your own phone<input id="phoneCode" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required autofocus></label>
    ${submit("Take it off")}</form>`;
}

export function editRoles(user) {
  return html`<form class="y-invite" data-act="saveRoles" data-val="${user?.username ?? ""}">
    <h2>${user ? `Change role for ${user.username}` : "Add a person"}</h2>
    ${!user && html`<label>Name for signing in<input id="addName" name="username" maxlength="64" required autocomplete="off"></label>
    <label>Name for signatures (optional)<input id="addFullName" name="fullName" maxlength="256" autocomplete="off"></label>
    <label>Password (at least 12 characters)<input id="addPass" name="password" type="password" required minlength="12" autocomplete="new-password"></label>${warning}`}
    <fieldset><legend>Choose all the roles this person will have</legend>
    ${["OWNER","OPERATOR","APPROVER","AUDITOR","VIEWER"].map(role => html`<label class="y-pick">
    <input type="checkbox" id="role-${role}" name="roles" value="${role}" ${(user?.roles ?? ["VIEWER"]).includes(role) && html`checked`}>${rolesOf([role])}</label>`)}</fieldset>
    <p>An owner can change rules and accounts. A second owner needs a step in the terminal to link a phone.</p>
    ${submit("Review")}</form>`;
}
