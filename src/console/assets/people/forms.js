import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { rolesOf } from "../self/facts.js";
import { close } from "../self/parts.js";
import { listed } from "../make/needs.js";
import { addresses, dayWords, fieldDay, inAYear, where } from "./facts.js";

export const named = name => html`<bdi data-named>${name}</bdi>`;
const submit = text => html`<div class="actions"><button type="submit" class="btn go">${text}</button>${close("Not now")}</div>`;
const warning = html`<div id="yAgents"></div>`;
/** What the first other person here changes for the agents of this folder: `items` as AMC lists them, none while it looks. */
export function forAgents(items = []) {
  const names = pick => listed(items.filter(({ stage }) => stage !== "retired").filter(pick).map(({ name }) => name)), ready = names(one => one.worksHere), open = names(one => !one.worksHere);
  return html`<p>With somebody else here, you can no longer say yes to your own plans. For the agents you have now, that stays so when they leave.</p>
    ${ready && html`<p>Set up already: <strong>${ready}</strong>. Nothing changes there, and you go on using them. Only the next change of such a plan needs a yes from somebody else.</p>`}
    ${open && html`<p>Not finished yet: <strong>${open}</strong>. The next yes there comes from somebody else. AMC asks again where a question is open now.</p>`}`;
}

/** What each role may do. */
const MAY = { OWNER: "Changes rules and accounts.", OPERATOR: "Chats with AIs and gives agents work.", APPROVER: "Says yes or no to plans and changes.", AUDITOR: "Reads records and checks the rules.", VIEWER: "Reads the pages. Changes nothing." };
const INVITED = [["approver", "one", "Approver", MAY.APPROVER], ["operator", "operator", "Operator", MAY.OPERATOR], ["auditor", "audit", "Auditor", MAY.AUDITOR],
  ["both", "both", "Approver and auditor", "Can also check the rules."], ["viewer", "look", "Viewer", MAY.VIEWER]];

const older = "Every AMC that opens this folder must have this version. An older one drops the day when it saves the list of accounts.";
const day = (label, { value, required } = {}) => html`<label>${label}<input id="yDay" name="until" type="date" min="${fieldDay(Date.now())}" max="${inAYear()}" ${value && html`value="${value}"`} ${required && html`required`}></label>`;
const lastDay = html`${day("Last day of this account (optional)")}<small>The account ends by itself at the end of that day. ${older}</small>`;

export function invite() {
  return html`<form class="y-invite" data-act="create">
    <h2>Invite someone</h2><label>First and last name (optional)
    <input id="yName" data-named name="display" autocomplete="off" maxlength="128" autofocus></label>
    <small>AMC saves this name for signatures. Leave it blank to let them set it once.</small>
    <label>Name for signing in<input id="yLogin" data-named name="username" autocomplete="off" maxlength="64"></label>
    <fieldset><legend>What may this person do?</legend>${INVITED.map(([id, value, title, text]) => html`
    <label class="y-pick"><input type="radio" id="${id}" name="role" value="${value}" ${id === "approver" && html`checked`}><span><strong>${title}</strong>
    <small>${text}</small></span></label>`)}</fieldset>${lastDay}${warning}
    ${submit("Make the first password")}</form>`;
}

const copied = (address) => html`<p><code>${address}</code></p>${btn("Copy the address", { act: "amc-copy", val: address, icon: "copy" })}`;
// In a tab of its own: the first password stands here only now.
const settings = (words) => html` <a class="link" href="./settings#devices" target="_blank" rel="noopener">${words}</a>`;

/** `devices`: who reaches this AMC from another computer, as Settings knows it. Null where AMC does not say it: only its own computer may ask. `address`: the sign-in page, or the page that waits behind it, as this window reaches it. */
export function instructions(devices, address) {
  if (devices === undefined) return html`<p>Checking the address…</p>`;
  const { hostname, pathname, search } = new URL(address), here = ["127.0.0.1", "localhost", "[::1]"].includes(hostname), far = devices ? addresses(devices, pathname + search) : [];
  return html`<p>${where(here ? "localhost" : hostname)}</p>${!here && copied(address)}
    ${far.length > 0 ? html`<p>On another computer in your network they open this address. The way is not encrypted.</p>${far.map(copied)}
      ${devices.now.pairing && html`<p>A new device needs a code once.${settings("Make a code in Settings")}</p>`}`
    : devices && html`<p>${devices.waits ? "What you saved in Settings counts after you close AMC and open it again." : devices.now.on ? "AMC has no address for another computer now."
      : "This AMC opens on this computer only."}${settings("Open AMC from another computer")}</p>`}`;
}

/** The first password on paper. It is shown once, here and on the plan of an agent. */
export const slip = (login, firstPassword) => html`<div class="paper y-ticket"><small>Signs in as</small>
    <strong data-named>${login}</strong><small>First password</small><strong class="mono" data-named>${firstPassword}</strong></div>`;

export function ticket(result, devices, address) {
  const login = result.user.username, name = result.user.fullName || login;
  return html`<div class="y-invite"><h2 data-named>${name} can sign in now</h2>${slip(login, result.firstPassword)}
    <p>Tell them the first password yourself. Do not put it in a mail. At the first sign-in they choose one of their own. AMC shows this one only now. You can set a new one on this page.</p>
    <h3>Where ${named(name)} signs in</h3><div id="inviteAddress" role="status">${instructions(devices, address)}</div>
    <h3>What to do next</h3><p>${result.user.workspaceRoles?.includes("OPERATOR")
      ? "Tell them to sign in and choose Open Chat to ask an AI a question."
      : result.user.workspaceRoles?.includes("VIEWER") ? "Tell them to sign in. They can look at the agents and the records."
      : html`Add ${named(name)} to a job. Then two people decide there. That is not an independent review.`}</p>
    <div class="actions">${btn("I wrote it down", { act: "amc-shut", go: true })}</div></div>`;
}

export function reset(name) {
  const who = named(name);
  return html`<form class="y-invite" data-act="savePassword" data-val="${name}">
    <h2>A new password for ${who}?</h2><p>The old one stops working at once. AMC signs ${who} out everywhere. At the next sign-in ${who} chooses one of their own. AMC tells ${who} and the other owners who set the new password.</p>
    <label>New password for ${who} (at least 12 characters)
    <input id="newPassword" data-named name="password" type="password" autocomplete="new-password" minlength="12" required autofocus></label>
    <p>AMC has suggested a password. Copy it now or type another one. Give it in person once it is saved.</p>
    <div class="actions">${btn("Show", { act: "reveal" })}${btn("Copy", { act: "copyPassword" })}</div>
    <label hidden id="phoneStep">The next six-digit code from your own authenticator
    <input id="phoneCode" name="code" type="text" inputmode="numeric" autocomplete="one-time-code"></label>
    ${submit("Next")}</form>`;
}

export function stepOff(name) {
  const who = named(name);
  return html`<form class="y-invite" data-act="saveStepOff" data-val="${name}">
    <h2>Take the second step off ${who}?</h2><p>Do this when ${who} has lost the phone and the recovery codes. The old phone stops counting. Then the password alone lets ${who} in, or ${who} links a new phone at the next sign-in when everybody needs one.</p>
    <p>Ask ${who} in person first. Every sign-in of ${who} ends. AMC tells ${who} and the other owners who did it.</p>
    <label>The six numbers from your own phone<input id="phoneCode" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required autofocus></label>
    ${submit("Take it off")}</form>`;
}

export function rename({ username, fullName }) {
  return html`<form class="y-invite" data-act="saveRename" data-val="${username}">
    <h2>Correct the name for signatures of ${named(username)}</h2><p>Do this for a spelling mistake or a new name. Signatures that are there already keep the old name. The records keep both names and yours.</p>
    <label>First and last name<input id="newFullName" data-named name="fullName" maxlength="256" autocomplete="off" dir="auto" value="${fullName}" required autofocus></label>
    <label>The six numbers from your own phone<input id="phoneCode" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required></label>
    ${submit("Correct the name")}</form>`;
}

/** What an owner needs now and then for one person. */
export function more(p, { mine, away }) {
  const name = p.username, who = named(name), whom = mine ? "you" : who;
  const row = (title, text, button) => html`<li class="y-session"><div><strong>${title}</strong><p>${text}</p></div>${button}</li>`;
  return html`<div class="y-invite"><h2>${mine ? "Your account" : who}</h2><ul class="card">
    ${row("Last day", p.ended ? `The account ended on ${dayWords(p.endsTs)}.` : p.endsTs ? `Until ${dayWords(p.endsTs)}.` : "This account does not end by itself.",
      btn(p.endsTs ? "Change the day" : "Choose a day", { act: "ends", val: name }))}
    ${!p.ended && row(html`Somebody answers for ${whom}`, away.length ? html`${away.map((one, i) => html`${i ? ", " : ""}${named(one.username)} until ${dayWords(one.lent.untilTs)}`)}.` : html`While ${whom} ${mine ? "are" : "is"} away, another person can say yes under their own name.`,
      btn("Choose a person", { act: "answers", val: name }))}
    ${p.fullName && !p.ended && row("Name for signatures", html`${named(p.fullName)}.`, btn("Correct the name", { act: "rename", val: name }))}
    ${p.lent && row(html`${mine ? "You answer" : html`${who} answers`}${p.lent.for && html` for ${named(p.lent.for)}`}`, `${rolesOf(p.lent.roles)}, until ${dayWords(p.lent.untilTs)}.`, btn("End it now", { act: "lentEnd", val: name }))}
    ${p.secondStep && !p.ended && !mine && !p.roles.includes("OWNER") && row("Second step", html`${who} linked a phone.`, btn("Take the second step off", { act: "stepOff", val: name }))}
    </ul><div class="actions">${close("Close")}</div></div>`;
}

export function ends(p) {
  const name = p.username;
  return html`<form class="y-invite" data-act="saveEnds" data-val="${name}"><h2>When does the account of ${named(name)} end?</h2>
    <p>At the end of that day ${named(name)} cannot sign in any more, and open sign-ins stop. The records stay. You can change the day at any time, also when it has passed.</p>
    ${day("Last day", { value: p.endsTs && !p.ended && fieldDay(p.endsTs), required: true })}<p>${older} Then the account does not end.</p>
    <div class="actions"><button type="submit" class="btn go">Save the day</button>${p.endsTs && btn("Take the day off", { act: "endsNever", val: name })}${close("Not now")}</div></form>`;
}

const RIGHTS = [["APPROVER", "Approver", MAY.APPROVER], ["AUDITOR", "Auditor", MAY.AUDITOR], ["APPROVER,AUDITOR", "Approver and auditor", "Can also check the rules."]];
/** `others`: the active people who are no owners, because an owner has these rights already. */
export function answers(p, others) {
  const name = p.username, may = role => p.roles.includes(role), first = may("AUDITOR") ? may("APPROVER") ? 2 : 1 : 0;
  const title = html`<h2>Who answers for ${named(name)}?</h2>`;
  if (!others.length) return html`<div class="y-invite">${title}<p>Nobody here can get more rights. An owner may say yes already. Invite another person first.</p><div class="actions">${close("Close")}</div></div>`;
  return html`<form class="y-invite" data-act="saveAnswers" data-val="${name}">${title}
    <p>This person says yes or no under their own name, once for each question, and never for work of their own. AMC signs them out now and at the end, because their rights change.</p>
    <label>Person<select id="yWho" name="who">${others.map(one => html`<option data-named value="${one.username}">${one.fullName ? `${one.fullName} (${one.username})` : one.username}</option>`)}</select></label>
    <fieldset><legend>What may this person do until then?</legend>${RIGHTS.map(([value, title, text], i) => html`
    <label class="y-pick"><input type="radio" name="roles" value="${value}" ${i === first && html`checked`}><span><strong>${title}</strong><small>${text}</small></span></label>`)}</fieldset>
    ${day("Last day", { required: true })}<p>${older}</p>${submit("Let this person answer")}</form>`;
}

export function editRoles(user) {
  return html`<form class="y-invite" data-act="saveRoles" data-val="${user?.username ?? ""}">
    <h2>${user ? html`Change role for ${named(user.username)}` : "Add a person"}</h2>
    ${!user && html`<label>Name for signing in<input id="addName" data-named name="username" maxlength="64" required autocomplete="off"></label>
    <label>Name for signatures (optional)<input id="addFullName" data-named name="fullName" maxlength="256" autocomplete="off"></label>
    <label>First password (at least 12 characters)<input id="addPass" name="password" type="password" required minlength="12" autocomplete="new-password"></label>
    <small>At the first sign-in they choose one of their own.</small>${warning}`}
    <fieldset><legend>Choose all the roles this person will have</legend>
    ${Object.entries(MAY).map(([role, text]) => html`<label class="y-pick">
    <input type="checkbox" id="role-${role}" name="roles" value="${role}" ${(user?.roles ?? ["VIEWER"]).includes(role) && html`checked`}><span><strong>${rolesOf([role])}</strong><small>${text}</small></span></label>`)}</fieldset>${!user && lastDay}
    <p>A second owner needs a step in the terminal to link a phone.</p>
    ${submit("Review")}</form>`;
}
