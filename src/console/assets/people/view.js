import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, cmd, face } from "../look/kit.js";
import { account, owner, rolesOf } from "../self/facts.js";
import { approvals } from "../self/policy.js";
import { lead, waiting } from "../self/parts.js";
import { locked } from "../self/reads.js";
import { population } from "./facts.js";

function chairs(active, selected, invite) {
  const chosen = active.findIndex(row => row.username === selected);
  const seats = active.length > 5 ? [...active.slice(0,3), active[Math.max(3, chosen)], { more: active.length - 4 }] : [...active];
  if (invite && seats.length < 3) {
    seats.unshift({});
    if (seats.length < 3) seats.push({});
  }
  const n = seats.length, wide = [0,0,44,57,72,80][n];
  return html`<div class="y-one" data-lamp="1.1"><div class="y-set"><div class="y-scene">
    <i class="y-floor"></i><i class="y-leg"></i>${seats.map(({ username, more }, i) => {
      const pose = `--a:${n < 2 ? 0 : wide - 2 * wide * i / (n - 1)}deg;--n:${Math.round(Math.abs(i - (n - 1) / 2) * 2)}`;
      if (more) return html`<span class="y-chair" style="${pose}"><span class="face">+${more}</span></span>`;
      return username ? html`<button class="y-chair ${selected === username ? "on" : ""}" type="button" style="${pose}"
        data-act="who" data-val="${username}" aria-label="Show ${username}" aria-pressed="${String(selected === username)}">${face(username, 48)}</button>`
        : html`<button class="y-chair y-free" type="button" style="${pose}" data-act="invite" aria-label="Invite another person">${ico("plus")}</button>`;
    })}<i class="y-under"></i><span class="y-disc" aria-hidden="true">${ico("people")}</span></div></div></div>`;
}

function actions(p, s, bar) {
  const name = p.username;
  if (bar && name === s.me.username) return btn("Your profile", { to: "./profile" });
  if (s.readOnly || !owner(s.me) || p.status !== "ACTIVE") return "";
  return html`${!bar && btn("Set roles", { act: "roles", val: name })}
    ${name !== s.me.username && !s.shared && btn("New password", { act: "reset", val: name })}
    ${btn(bar ? `Take ${name} out` : "Revoke", { act: "revoke", val: name, quiet: true })}`;
}

function roster(s, active, chosen) {
  return html`${chosen && html`<section class="pane y-bar"><div class="y-who" role="group" aria-label="The people">
    ${active.map(p => html`<button type="button" data-act="who" data-val="${p.username}" aria-pressed="${String(p === chosen)}"
    aria-label="${p.username === s.me.username ? "You, " : ""}${p.username}">${face(p.username, 44)}<span>${p.username}</span></button>`)}</div>
    <p class="y-tell" data-tell role="status"><strong>${chosen.username}</strong> · ${rolesOf(chosen.roles)}</p>
    <div class="y-do">${actions(chosen, s, true)}</div></section>`}
    <section class="block"><div class="head"><h2>Users</h2>
    ${!s.readOnly && owner(s.me) && btn("Add", { act: "add" })}</div><div class="card table-wrap">
    <table class="y-users"><thead><tr><th>Name for signing in</th><th>Roles</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody id="userRows">${s.users.map(p => html`<tr><td>${p.username}</td><td>${rolesOf(p.roles)}</td>
    <td>${p.status === "ACTIVE" ? "Active" : "Taken out"}</td><td><div class="y-do">${actions(p, s, false)}</div></td></tr>`)}</tbody></table>
    </div></section>`;
}

export function view(s) {
  const pending = waiting(s, "People and roles");
  if (pending) return pending;
  const see = s.me.roles.includes("OWNER");
  const active = see ? s.users?.filter(p => p.status === "ACTIVE") ?? [] : [];
  const chosen = active.find(p => p.username === (s.selected ?? s.me.username)) ?? active[0];
  const write = owner(s.me) && !s.readOnly && Array.isArray(s.users);
  const invite = write && !s.shared && !s.disabled;
  const start = active.length === 1;
  const title = see && !s.users ? "AMC cannot read the list of people." : population(see ? s.users : null, s.count);
  return html`<div class="y-alone"><div>${lead(title, !see ? "An owner can see who is here." : start ? "A regulated job needs two more people." : "People and roles",
    start ? "One of them checks the rules." : "In a regulated job, nobody can approve a plan they wrote.")}
    ${s.readOnly && html`<p role="alert">${s.problem || locked}</p>`}
    ${!account(s.me) && html`<p>Sign in with your own account.</p>`}
    <div class="actions">${invite ? btn("Invite someone", { act: "invite", go: true, icon: "plus" })
    : write ? btn("Add a person", { act: "add", go: true }) : btn("Your profile", { to: "./profile", go: true })}
    ${btn(start ? "Describe the job first" : "Open the plan", { to: "./a4", quiet: true })}</div></div>
    ${chosen && chairs(active, chosen.username, invite)}</div>
    ${s.message && html`<p data-result>${s.message}</p>`}${s.stale && html`<p role="status">${s.stale}</p>`}
    ${see && s.users && roster(s, active, chosen)}
    <section class="y-foot"><div class="note"><h2>Plans and sign-offs</h2><p>Plans normally need one or two people within 14 days. Rules and going live need two. An auditor must check the rules.</p></div>
    <div class="note"><h2>Who may decide</h2>${approvals(s.policy)}</div>
    <div class="note"><h2>House rules</h2><a class="link" href="./house-rules">Open the house rules</a></div></section>
    ${see && html`<p>A second owner needs one step in the terminal. Run <code>amc user protect &lt;name&gt;</code> and give them the setup code.</p>
    ${cmd("amc user list", "Accounts and their roles.")}
    ${cmd("amc user add --username <name> --role OWNER --password-file first.txt --full-name \"<full name>\"", "Add a second owner.")}
    ${cmd("amc user role set <name> --roles APPROVER,AUDITOR", "Replace all roles and end this person’s sign-ins.")}
    ${cmd("amc user revoke <name>", "Take this person out for good. The records stay.")}
    ${cmd("amc user password <name> --as-user <your-name>", "Set a password for another person. All their sign-ins end.")}`}`;
}
