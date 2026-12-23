import { commandName } from "../login/facts.js";
import { html } from "../look/html.js";
import { ico, word } from "../look/icons.js";
import { btn, cmd, initials } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { account, owner } from "../self/facts.js";
import { lead, command, close, waiting } from "../self/parts.js";
import { identity } from "./facts.js";

function badge(person, workspace, personal) {
  return html`<div class="y-hang" data-lamp="1.2"><i class="y-strap"></i><i class="y-strap"></i><i class="y-clip"></i>
    <div class="y-badge ${personal ? "" : "new"}"><i class="y-slot"></i>
    <span class="y-ring" aria-hidden="true"><b>${initials(person.name) || ico("person")}</b></span>
    <strong><bdi>${person.name}</bdi></strong><span>${person.roles}</span><span class="soft">${workspace}</span>
    <p>${word(28)}<span>${personal ? "Decisions are recorded under this name" : "Sign in with your own account."}</span></p></div></div>`;
}

function ways(isOwner) {
  const rows = [["pass", 12, "Your password", "At least 12 characters. Change it in the terminal.", "How to change it"]];
  if (isOwner) rows.push(["phone", 6, "Six numbers from your phone", "An app on your phone shows them. An owner needs them at sign-in.", "How to use another phone"],
    ["codes", 8, "Eight spare codes", "An unused code can link a new phone if you lose yours. AMC then makes eight new codes."]);
  return html`<div><h2>How you sign in</h2><ul class="y-ways">${rows.map(([key, n, title, text, how]) => html`
    <li><span class="y-${key}" aria-hidden="true">${Array.from({ length: n }, () => html`<i>${key === "phone" ? "•" : ""}</i>`)}</span>
    <div><h3>${title}</h3><p>${text}</p>${how && btn(how, { act: "how", val: key })}</div></li>`)}</ul></div>`;
}

const plates = (ais) => ais === undefined ? "Looking for your AIs…" : ais === null ? "AMC cannot read your AIs now."
  : ais.length ? ais.map(name => html`<span class="y-plate">${name}</span>`) : "AMC found no saved AI key or signed-in ChatGPT plan.";

const password = name => `amc user password ${commandName(name)}`;

export function view(state) {
  const pending = waiting(state, "Your profile");
  if (pending) return pending;
  const { me, workspace, ais } = state;
  const person = identity(me), personal = account(me), isOwner = owner(me);
  const rows = [["Name for signing in", person.name], ["Role in the files", me.roles.join(", ")], ["A sign-in lasts", person.length]];
  if (isOwner) rows.push(["Phone code", "Six numbers, new every 30 seconds"], ["Spare codes", "AMC keeps only their hashes."]);
  return html`<div class="y-me"><div>${lead("This is you in AMC.", personal ? "Your name stands beside every decision you make." : "This is not a personal account.")}
    <div class="y-may"><div><h2>You may</h2><ul>
    ${person.may.map(([text, path]) => html`<li>${ico("check")}<a class="link" href="${path}">${text}</a></li>`)}
    <li>${ico("check")}<a class="link" href="./evidence">read the records</a></li></ul></div>
    <div><h2>Nobody may</h2><ul><li class="no">${ico("close")}<span>approve their own plan in a regulated job</span></li></ul></div></div>
    <div class="actions">${personal ? btn("Preferences", { go: true, to: "./settings" }) : btn("Sign in", { go: true, to: "./login" })}</div></div>
    ${badge(person, workspace, personal)}</div>
    ${personal && html`<div class="y-two">${ways(isOwner)}
    <section class="paper y-last"><h2>Your AIs</h2><div class="y-plates">${plates(ais)}</div>
    ${btn("Open Run a task", { to: "./native-tasks" })}</section></div>
    <section class="y-in block"><h2>Where you are signed in</h2><div class="card y-session"><div><strong>This window</strong>
    <p>${person.window}</p></div>${btn("Sign this one out", { act: "amc-out" })}</div></section>
    <section class="block pro"><h2>What AMC keeps about you</h2><div class="card">${table(["What", "Value"], rows)}</div></section>
    ${cmd(password(person.name), "Sets a new password. AMC signs you out everywhere.")}`}`;
}

export const acts = {
  how(value, _, { ask, me }) {
    if (value === "pass") return ask("Change your password",
      "This works only in the terminal, on the computer where AMC runs. AMC then signs you out everywhere.",
      html`${command(password(me.username), "Enter the passwords in the terminal.")}
      ${owner(me) && command(`${password(me.username)} --spare-code`, "If you forgot your password, use one unused spare code.")}${close()}`);
    ask("Use another phone", "Sign out, then sign in again with your password. Press “Use a recovery code” and type one spare code. The old phone stops working and all sign-ins end immediately. Finish linking your new phone and keep the eight new codes.",
      html`${btn("Sign out now", { act: "amc-out" })}${close()}`);
  }
};
