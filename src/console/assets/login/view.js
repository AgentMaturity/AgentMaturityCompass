import { html } from "../look/html.js";
import { btn, face } from "../look/kit.js";
import { seal } from "../look/parts/seal.js";
import { companyLine } from "../look/parts/company.js";
import { dial, startView, waitsBehind } from "../look/parts/start.js";
import { owner } from "../self/facts.js";
import { loginHelp } from "../loginView.js";
import { codesAdvice } from "../ownerCheck.js";
import { lockedView, ownPasswordView } from "./locked.js";
import { accountName, recoveryCode, remaining, setupCommand } from "./facts.js";

const error = html`<p id="ownerError" role="alert" hidden></p>`;
const retry = btn("Reload", { act: "reload", go: true });
const back = html`<button class="btn quiet" type="button" id="ownerCancel" data-act="cancel">Start sign-in again</button>`;

export function lock(title, body, name = "", lit = 0) {
  return html`<div class="w-lock auth-card"><div class="w-ring" data-lamp="2" aria-hidden="true">${dial(lit)}</div>
    <section class="w-lens">${face(name, 72)}<h1 tabindex="-1">${title}</h1>${body}</section></div>`;
}

function credentials(first, owner) {
  return html`${first && (owner ? html`<input id="firstOwnerCode" name="setupCode" type="hidden" autocomplete="off">` :
    html`<div class="field-in"><label for="firstOwnerCode">Setup code</label>
    <input id="firstOwnerCode" name="setupCode" type="password" autocomplete="off" required>
    <small>Use the private code from AMC within ten minutes.</small></div>`)}
    <div class="field-in"><label for="loginUser">Username</label>
      <input id="loginUser" name="username" required autocomplete="username" autocapitalize="off" spellcheck="false"
        ${first && html`maxlength="64" aria-describedby="nameRule"`}>
      ${first && html`<small id="nameRule">Use letters, numbers, dots, dashes, underscores or @. Leave out spaces.</small>`}</div>
    <div class="field-in w-pass"><label for="loginPass">${first ? "New password" : "Password"}</label>
      <input id="loginPass" name="password" type="password" required autocomplete="${first ? "new-password" : "current-password"}"
        ${first && html`minlength="12" maxlength="1024" aria-describedby="w-len"`}>
      <button type="button" class="link" data-act="peek" aria-controls="loginPass">Show it</button>
      ${first && html`<small id="w-len" aria-live="polite">${remaining(0)}</small>`}</div>
    ${error}<button id="loginBtn" type="submit" class="btn go full">${first ? "Go on" : "Sign in"}</button>`;
}

/** What few people need stands behind one line. The pairing code belongs to the form above, which sends it along. */
const moreWays = (code) => html`<details id="moreWays"><summary>More ways to sign in</summary>
    ${code && html`<p><strong>A pairing code.</strong> An owner gives you one when you open AMC from another computer. Type your username and password above too.</p>
      <div class="field-in"><label for="pairCode">Pairing code</label><input id="pairCode" name="pairingCode" form="loginForm" autocomplete="off"></div>`}
    <p><strong>Pair another device.</strong> An owner lets this network in: Settings, This computer, “Open AMC from another computer”.
      Open this address on the other device and enter the pairing code.</p>
    <div id="pairQr"></div><p>Ask a signed-in owner to open their profile and choose Create pairing code.</p>
    <p><strong>The admin token.</strong> For emergencies only, when a username and password cannot open AMC.</p>
    <form data-act="admin" method="post" class="field-in"><label for="adminTokenInput">Admin token</label>
      <input id="adminTokenInput" name="adminToken" type="password" autocomplete="off" required>
      <button id="adminTokenBtn" type="submit" class="btn">Use admin token</button></form></details>`;

/** The line for a forgotten password. The button puts the name in that stands in the field. */
const spareLine = html`<code>amc user password &lt;you&gt; --spare-code</code>${btn("Copy the line", { act: "copySpare", icon: "copy" })}`;

function password({ step, host, demo, team, company, companies = [], onlyCompany, refused, next }) {
  const command = step === "command";
  return lock(command ? "Make your account" : waitsBehind(next)?.title ?? "Welcome back.", html`
    ${command && html`<p>Keep AMC running. In another terminal in this workspace, type <code>amc account</code>.
      Open the link it gives you. If you have already made your account, sign in below.</p>
      <details><summary>Set up an owner by hand</summary><p>In the workspace folder run
      <code>amc user init --username owner</code>, choose a password and run <code>amc user protect owner</code>.
      Sign in below and use the setup code when asked.</p></details>`}
    ${demo && html`<p>The local demo signs you in on this computer. If this page stays open, reload it once.</p>`}
    ${team && (onlyCompany || !companies.length) && html`<p>Use the account your ${onlyCompany ? "company" : "team"} gave you to open a workspace.</p>`}
    ${refused && html`<p role="alert">${refused}</p>`}
    ${companies.map(({ name, href }) => html`<a class="btn full${onlyCompany ? " go" : ""}" href="${href}">Sign in with ${name}</a>`)}
    ${companies.length > 0 && !onlyCompany && html`<p>Or with a name and a password:</p>`}
    ${!onlyCompany && html`<form id="loginForm" method="post" data-act="login">${credentials(false, false)}</form>`}
    ${companyLine(company)}<div class="w-help">${!command && !demo && !onlyCompany && loginHelp(host, spareLine)}${!team && moreWays(!onlyCompany)}</div>`);
}

const roleWord = role => role[0] + role.slice(1).toLowerCase();

function space({ workspaceId, name, status, roles, readiness }) {
  const words = html`${face(name, 44)}<span><strong dir="auto" data-named>${name}</strong>
    <small>${roles.map(roleWord).join(", ")} · <bdi data-named>${workspaceId}</bdi></small>
    ${readiness?.ready === false && status === "ACTIVE" && html`<small>AMC found a problem here. Tell your administrator.</small>`}</span>`;
  return html`<li>${status === "ACTIVE" ? html`<a href="/host/api/workspaces/${encodeURIComponent(workspaceId)}/open">${words}<span class="btn">Open</span></a>` :
    html`<div>${words}<span>${status === "SUSPENDED" ? "Paused" : "Closed"}</span></div>`}</li>`;
}

function spaces({ me, workspaces }) {
  return html`<div class="w-spaces" data-lamp="1.3"><h1 tabindex="-1">${workspaces.length ? "Your workspaces" : "No workspace yet"}</h1>
    <p>${workspaces.length ? "Each one has its own agents, people and records." :
      "Ask your administrator to give you access to one. Then reload this page."}</p>
    ${workspaces.length > 0 && html`<ul class="glass">${workspaces.map(space)}</ul>`}
    <div class="w-me">${face(me.username, 28)}<span>${me.username}</span>${signOut}</div></div>`;
}

function second({ step, host, prompt, company, me }) {
  const link = step === "link", recovery = step === "recovery";
  const label = link ? "Setup code" : recovery ? "Recovery code" : "Six-digit code";
  return html`<form id="ownerForm" method="post" data-act="check">
    ${link && html`<p>Ask the person who runs this workspace for a private setup code. It expires in ten minutes.</p>
      <details><summary>I run this workspace</summary><p>Run this in the workspace folder and enter the code it gives you.</p>
      <code id="ownerLinkCommand">${setupCommand(prompt.username, host)}</code></details>`}
    ${recovery && html`<p>${recoveryCode} Enter one saved recovery code. Replacing your authenticator signs out your other sessions and turns off your old authenticator.</p>`}
    <div class="field-in"><label for="ownerCode">${label}</label>
      ${link || recovery ? html`<input id="ownerCode" name="ownerCode" type="password" autocomplete="off" maxlength="256" required>` :
      html`<span class="w-six">${Array.from({ length: 6 }, () => html`<i></i>`)}
        <input id="ownerCode" name="ownerCode" type="text" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" required></span>
        <small>Enter the six numbers your authenticator app shows for AMC.</small>`}</div>
    ${error}<button id="ownerContinue" type="submit" class="btn go">${link || step === "enroll" ? "Continue" : recovery ? "Replace authenticator" : "Sign in"}</button>
    ${!link && step !== "enroll" && html`<button type="button" class="btn quiet" id="ownerSwitch" data-act="switchCode">
      ${recovery ? "Use my authenticator" : "Use a recovery code"}</button>`}${me && !me.thisComputer ? btn("Not now", { to: "./profile", quiet: true }) : back}${companyLine(company)}</form>`;
}

function folder({ step, codes }) {
  if (step === "first") return html`<b>My workspace</b><i></i>${seal({ size: 118, state: "grey", label: "AMC" })}`;
  if (step === "enroll") return html`<b>Point your app here</b>
    <canvas id="ownerQr" class="w-qr" role="img" aria-label="Scan with an authenticator app"></canvas>`;
  return html`<b>My recovery codes</b><ul id="ownerBackup" class="w-spare">${codes.map(value =>
    html`<li><code>${value.slice(0, 18)}<wbr>${value.slice(18)}</code></li>`)}</ul>`;
}

function protectForm(data) {
  if (data.step === "first") return html`<form id="loginForm" method="post" data-act="login">${credentials(true, data.owner)}
    ${data.me?.thisComputer && btn("Do this later", { to: "./chat", quiet: true })}</form>
    ${!data.owner && html`<p>Code expired or already used? Refresh this page for the next step.</p>`}${moreWays(false)}`;
  if (data.step === "enroll") return html`<p>Open your authenticator app, add an account and scan the picture.</p>
    <details><summary id="ownerManual">Can’t scan? Enter a setup key</summary>
      <p>Choose a time-based key. Name the account AMC.</p>
      <code id="ownerManualKey">${data.prompt.manualKey?.match(/.{1,4}/g)?.join(" ")}</code>
      ${btn("Copy the code into my app", { act: "copyKey", icon: "copy" })}</details>${second(data)}`;
  return html`<p><strong>AMC shows them only now.</strong> ${codesAdvice(data.host)}</p>
    ${btn("Copy them", { act: "copyAll", icon: "copy" })}
    <label class="kept" for="ownerKept"><input type="checkbox" id="ownerKept" name="kept"> I saved my codes somewhere safe</label>
    <button type="button" class="btn go full" id="ownerConfirm" data-act="finish" disabled>Open my workspace</button>`;
}

function protect(data) {
  const [n, title, reason] = {
    first: [0, "Make your account", "Your name stands beside each decision. Next, add your phone."],
    enroll: [1, data.replacing ? "Add your new phone" : data.prompt?.member ? "Add your phone" : "Protect your workspace", data.prompt?.member ? "From now on AMC asks for six numbers from it when you sign in." : "Add your phone so AMC can check it is you."],
    backup: [2, "Save your recovery codes", "One code and your password let you add a new phone."]
  }[data.step];
  return html`<div class="auth-card"><div class="w-runh">
    ${data.creating && html`<span class="w-of">Make it yours, ${n + 1} of 3</span>`}
    <h1 tabindex="-1">${title}</h1><p>${reason}</p></div>
    <div class="w-make w-m${n}" data-lamp="1.3"><div class="w-file"><i class="w-tab"></i>
      <div class="paper w-paper">${folder(data)}</div><div class="w-front deep" aria-hidden="true">
      <small>My workspace</small><strong id="w-name" dir="auto">${data.prompt?.username || "Your name"}</strong></div>
      ${n === 1 && html`<span class="w-cell" aria-hidden="true"><small>AMC</small>•••<br>•••</span>`}</div>
      <section class="pane w-form">${protectForm(data)}</section></div></div>`;
}

/** @returns {import("../look/html.js").Html} */
export function view(data) {
  const { step, me, mac, prompt } = data;
  switch (step) {
    case "workspaces": return spaces(data);
    case "limited": case "loading": case "requestFailed": case "linkDone": case "offline": return startView(step, mac);
    case "password": case "command": return password(data);
    case "locked": return lockedView(data.locked);
    case "own": return ownPasswordView(data.locked, data.madeBy, data.given);
    case "first": case "enroll": case "backup": return protect(data);
    case "code": case "recovery": case "link":
      return lock(step === "link" ? "Link your authenticator" : step === "code" ? "Six numbers" : "One spare code",
        second(data), prompt.username, 16);
    case "uncertain": return lock("AMC could not confirm account creation.", html`<p>Sign in to check whether your account was created. If you still need an account, run amc account again.</p>${btn("Sign in", { go: true, to: "./login" })}`);
    case "retrySetup": return lock("AMC did not accept the setup.", html`<p>Check the name and use a password of at least 12 characters. Run amc account again for a new link.</p>${retry}`);
    case "created": return lock("Your account was created.", html`<p>Sign in to finish linking your phone. If you need a new setup code, type amc account in the terminal.</p>${btn("Sign in", { go: true, to: "./login" })}`);
    case "creating": return lock("Creating your account", html`<p>Finish setup in the window where you entered your code. Then reload this page.</p>${retry}`);
    case "desktop-restart": return lock("Your setup code expired", html`<p>Close and reopen AMC to get a new code.</p>${retry}`);
    case "computer": return lock(accountName(me), html`${btn("Keep my work", { go: true, act: "keep" })}
      ${btn("Back to Chat", { to: "./chat", quiet: true })}${signOut}`);
    case "signed": return lock("Signed in as " + accountName(me), html`<p>${me.roles?.join(", ") || "No roles"}
      ${me.roles?.length && me.roles.every(role => role === "VIEWER") ? " (view only)" : ""}</p>
      ${btn("Back to Home", { go: true, to: "./home" })}
      ${owner(me) && btn("Pair another device", { to: "./profile#pair" })}${signOut}`, me.username, 32);
    default: return lock("AMC could not check your sign-in.", html`<p>Try again in a moment.</p>${retry}`);
  }
}
const signOut = html`<button class="btn quiet" type="button" id="loginSignOutBtn" data-act="cancel">Sign out</button>`;
