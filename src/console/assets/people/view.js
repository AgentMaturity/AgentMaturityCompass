import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd, face, seg } from "../look/kit.js";
import { account, owner, rolesOf } from "../self/facts.js";
import { duration, who } from "../self/policy.js";
import { lead, waiting } from "../self/parts.js";
import { locked } from "../self/reads.js";
import { biggerChanges, counting, dayWords, lasting, population, tables } from "./facts.js";

function chairs(active, selected, invite, votes = 0, project = false) {
  const chosen = active.findIndex(row => row.username === selected);
  const seats = active.length > 5 ? [...active.slice(0,3), active[Math.max(3, chosen)], { more: active.length - 4 }] : [...active];
  if (invite && seats.length < 3) {
    seats.unshift({});
    if (seats.length < 3) seats.push({});
  }
  const n = seats.length, wide = [0,0,44,57,72,80][n];
  return html`<div class="y-set"><div class="y-scene">
    <i class="y-floor"></i><i class="y-leg"></i>${seats.map(({ username, fullName, more }, i) => {
      const pose = `--a:${n < 2 ? 0 : wide - 2 * wide * i / (n - 1)}deg;--n:${Math.round(Math.abs(i - (n - 1) / 2) * 2)}`;
      if (more) return html`<span class="y-chair" style="${pose}"><span class="face">+${more}</span></span>`;
      return username ? html`<button class="y-chair ${selected === username ? "on" : ""}" type="button" style="${pose}"
        data-act="who" data-val="${username}" aria-label="Show ${username}" aria-pressed="${String(selected === username)}">${face(fullName || username, 48)}</button>`
        : html`<button class="y-chair y-free" type="button" style="${pose}" data-act="invite" aria-label="Invite another person">${ico("plus")}</button>`;
    })}<i class="y-under"></i><span class="y-disc" aria-hidden="true">${votes ?
      Array.from({ length: Math.min(2, votes) }, (_, i) => project && i === 1 ? html`<i class="y-soft"></i>` : html`<i>${ico("check")}</i>`)
      : ico("people")}</span></div></div>`;
}

function room(groups, selected, invite) {
  return html`<ul class="y-room" data-lamp="1.35">${groups.map(({ title, rule, members, project }) => html`<li>
    ${chairs(members, selected, invite && !project && rule?.votes > members.length, project ? 2 : rule?.votes, project)}
    <h2>${title}</h2><p>${project ? "Each job has its own people. Rules and going live need two." :
      !rule ? "No rule. AMC refuses this request." : !rule.votes ? "No approval needed." :
      `${who(rule)}, within ${duration(rule.minutes)}.`}</p>
    ${rule?.twoPeople && members.length < rule.votes && html`<p>Too few people with these roles.</p>`}
    </li>`)}</ul>`;
}

function actions(p, s, bar) {
  const name = p.username;
  const more = !s.shared && btn("More", { act: "more", val: name });
  const write = !s.readOnly && owner(s.me);
  if (bar && name === s.me.username) return html`${btn("Your profile", { to: "./profile" })}${write && more}`;
  if (write && p.ended) return more;
  if (!write || p.status !== "ACTIVE") return "";
  return html`${!bar && btn("Change role", { act: "roles", val: name })}
    ${name !== s.me.username && !s.shared && btn("New password", { act: "reset", val: name })}
    ${more}
    ${btn(bar ? html`Take <bdi data-named>${name}</bdi> out` : "Take out", { act: "revoke", val: name, quiet: true })}`;
}

function roster(s, active, chosen) {
  return html`${chosen && html`<section class="pane y-bar"><div class="y-who" role="group" aria-label="The people">
    ${active.map(p => html`<button type="button" data-act="who" data-val="${p.username}" aria-pressed="${String(p === chosen)}"
    aria-label="${p.username === s.me.username ? "You, " : ""}${p.username}">${face(p.fullName || p.username, 44)}<span data-named>${p.fullName || p.username}</span></button>`)}</div>
    <p class="y-tell" data-tell><strong data-named>${chosen.fullName || chosen.username}</strong> · ${rolesOf(counting(chosen))}${chosen.endsTs && `. Until ${dayWords(chosen.endsTs)}.`}</p>
    <div class="y-do">${actions(chosen, s, true)}</div></section>`}
    <section class="block"><div class="head"><h2>Users</h2>
    ${!s.readOnly && owner(s.me) && btn("Add with several roles", { act: "add" })}</div><div class="card table-wrap">
    <table class="y-users"><thead><tr><th>Name for signing in</th><th>Name for signatures</th><th>Roles</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody id="userRows">${s.users.map(p => html`<tr><td data-named>${p.username}</td><td${p.fullName && html` data-named`}>${p.fullName || "Not set"}</td>
    <td>${rolesOf(p.roles)}${p.lent && html`<br><small>Also ${rolesOf(p.lent.roles)}${p.lent.for && html` for <bdi data-named>${p.lent.for}</bdi>`} until ${dayWords(p.lent.untilTs)}</small>`}</td>
    <td>${p.ended ? `Ended on ${dayWords(p.endsTs)}` : p.status !== "ACTIVE" ? "Taken out" : html`${p.secondStep ? "Active, second step" : "Active"}${p.passwordFrom && html`<br><small>No own password yet</small>`}${p.endsTs && html`<br><small>Until ${dayWords(p.endsTs)}</small>`}`}</td><td><div class="y-do">${actions(p, s, false)}</div></td></tr>`)}</tbody></table>
    </div></section>`;
}

/** What an owner decides about signing in, for everybody. */
const signingIn = ({ signIn }) => html`<section class="block" id="sign-in-rules"><h2>Rules for signing in</h2><p>Every AMC that opens this folder must have this version. An older one drops these rules when it saves the list of accounts.</p><ul class="card"><li class="y-session">
    <div><strong>Stay signed in at most</strong><p>After this time everybody types the password again. The usual time stays 8 hours, and everybody can choose another one for their own account. A shorter time ends older sign-ins at once, also yours.</p><a class="link" href="./settings#account.sign-in-hours">Choose your own time</a></div>
    ${seg("hours", String(signIn.hours), [1, 8, 24, 168, 720].map(hours => [String(hours), lasting(hours)]), "Stay signed in at most")}</li>
    <li class="y-session"><div><strong>Who needs a second step</strong><p>Six numbers from an app on the phone, after the password. People without a linked phone link one at their next sign-in.</p></div>
    ${seg("stepRule", signIn.secondStep ? "all" : "owners", [["owners", "Only owners"], ["all", "Everybody"]], "Who needs a second step")}</li></ul></section>`;

export function view(s) {
  const pending = waiting(s, "People and roles");
  if (pending) return pending;
  const see = s.me.roles.includes("OWNER");
  const active = see ? s.users?.filter(p => p.status === "ACTIVE") ?? [] : [];
  const chosen = active.find(p => p.username === (s.selected ?? s.me.username)) ?? active[0];
  const write = owner(s.me) && !s.readOnly && Array.isArray(s.users);
  const invite = write && !s.shared && !s.disabled;
  const start = active.length === 1;
  const groups = active.length > 1 ? tables(s.policy, active) : [];
  const ready = active.length >= 3 && invite;
  const title = see && !s.users ? "AMC cannot read the list of people." : population(see ? s.users : null, s.count);
  const heading = html`${lead(title, !see ? "An owner can see who is here." : start ? "A regulated job needs two more people." : groups.length ? "Who can say yes?" : "People and roles",
    start ? "One of them checks the rules." : groups.length ? "One card for each yes. The chairs show who has the right role."
      : see ? "In a regulated job, nobody can approve a plan they wrote." : "Ask an owner if somebody is missing.")}
    ${s.readOnly && html`<p role="alert">${s.problem || locked}</p>`}
    ${!account(s.me) && html`<p>Sign in with your own account.</p>`}`;
  const buttons = html`<div class="actions y-add">${invite ? btn("Invite someone", { act: "invite", go: !ready, icon: "plus" })
    : write ? btn("Add a person", { act: "add", go: true }) : btn("Your profile", { to: "./profile", go: true })}
    ${btn(start ? "Describe the job first" : "See the agents", { to: start ? "./a4?new=1" : "./fleet", quiet: !ready, go: ready })}</div>`;
  return html`${groups.length ? html`<div class="title-row"><div>${heading}</div>${buttons}</div>` :
    html`<div class="y-alone"><div>${heading}${buttons}</div>
      ${chosen && html`<div class="y-one" data-lamp="1.1">${chairs(active, chosen.username, invite)}</div>`}</div>`}
    ${groups.length > 0 && room(groups, chosen.username, invite)}
    ${s.message && html`<p data-result>${s.message}</p>`}${s.stale && html`<p role="status">${s.stale}</p>`}
    ${see && s.users && roster(s, active, chosen)}${write && s.signIn && signingIn(s)}
    <section class="y-foot"><div class="note"><h2>Nobody approves their own plan</h2><p>In a regulated job, nobody can approve a plan they wrote.</p></div>
    <div class="note"><h2>There can be a second owner</h2><p>An owner can add one. Linking a phone needs a step in the terminal.</p></div>
    <div class="note"><h2>House rules</h2><p>${biggerChanges(s.policy)}</p><a class="link" href="./house-rules">Open the house rules</a></div></section>
    ${see && html`<p>A second owner needs one step in the terminal. Run <code>amc user protect &lt;name&gt;</code> and give them the setup code.</p>
    ${cmd("amc user list", "Accounts and their roles.")}
    ${cmd("amc user add --username <name> --role OWNER --password-file first.txt --full-name \"<full name>\"", "Add a second owner.")}
    ${cmd("amc user lend <name> --role approver --until 2027-01-08", "Let somebody answer until a day while another person is away.")}
    ${cmd("amc user role set <name> --roles APPROVER,AUDITOR", "Replace all roles and end this person’s sign-ins.")}
    ${cmd("amc user revoke <name>", "Take this person out for good. The records stay.")}
    ${cmd("amc user password <name> --as-user <your-name>", "Set a password for another person. All their sign-ins end.")}`}`;
}
