import { apiGet, apiPost, logout } from "../api.js";
import { PAGE_NAMES, CANONICAL_NAV } from "../shell.js";
import { issue, stillHere } from "../self/reads.js";
import { canName, signature } from "../self/signature.js";
import { commandName, recoveryCode } from "../login/facts.js";
import { html } from "../look/html.js";
import { ico, word } from "../look/icons.js";
import { btn, cmd, initials, shownAs } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { account, connectionNote, owner, time } from "../self/facts.js";
import { lead, close, waiting } from "../self/parts.js";
import { identity, note, chatUse } from "./facts.js";
import { passwordActs } from "./password.js";
import { shownActs } from "./shown.js";
import { dayWords } from "../people/facts.js";

/** `own` is how the person chose to be shown. The name under the decisions then stands below. */
function badge(person, workspace, personal, own) {
  return html`<div class="y-hang" data-lamp="1.2"><i class="y-strap"></i><i class="y-strap"></i><i class="y-clip"></i>
    <div class="y-badge ${personal ? "" : "new"}"><i class="y-slot"></i>
    <span class="y-ring" aria-hidden="true"><b${own.colour && html` style="--h:var(--face-${own.colour})"`}>${(own.letters ?? initials(person.name)) || ico("person")}</b></span>
    <strong><bdi>${own.name ?? person.name}</bdi></strong><span>${person.roles}</span><span class="soft">${workspace}</span>
    <p>${word(28)}<span>${personal ? own.name ? html`Decisions are recorded under <bdi>${person.name}</bdi>` : "Decisions are recorded under this name" : "Sign in with your own account."}</span></p></div></div>`;
}

function ways(isOwner, second) {
  const rows = [["pass", 12, "Your password", "At least 12 characters. When you change it, all your other sign-ins end.", "Change it", "password-open"]];
  if (second) rows.push(["phone", 6, "Six numbers from your phone", `An app on your phone shows them. ${isOwner ? "An owner needs" : "You need"} them at sign-in.`, "How to use another phone", "how"],
    ["codes", 8, "Eight recovery codes", recoveryCode]);
  else rows.push(["phone", 6, "A second step", "An app on your phone shows six numbers. With them, your password alone lets nobody in.", "Add a second step", "step-open"]);
  return html`<div><h2>How you sign in</h2><ul class="y-ways">${rows.map(([key, n, title, text, how, act]) => html`
    <li><span class="y-${key}" aria-hidden="true">${Array.from({ length: n }, () => html`<i>${key === "phone" ? "•" : ""}</i>`)}</span>
    <div><h3>${title}</h3><p>${text}</p>${how && btn(how, { act })}</div></li>`)}</ul></div>`;
}

const plates = (ais) => ais === undefined ? "Looking for your AIs…" : ais === null ? "AMC cannot read your AIs now."
  : ais.length ? ais.map(name => html`<span class="y-plate">${name}</span>`) : "AMC found no saved AI key or signed-in ChatGPT plan.";

const SOON = "One moment."; // for a part that AMC still reads
const password = name => `amc user password ${commandName(name)}`;

const aboutLink = PAGE_NAMES["about-you"] || CANONICAL_NAV.some(link => link.href === "./about-you");

function aboutYou({ about, used }) {
  return html`<section class="block"><h2>What AMC knows about you</h2><p>${about === undefined ? SOON : note(about)}</p>
    ${aboutLink && btn("About you", { to: "./about-you" })}
    ${!Array.isArray(used) ? html`<p>${used === undefined ? SOON : "AMC cannot check which chats used these lines."}</p>` :
      used.length ? html`<h3>Last chats that used your lines</h3><ul class="card">${used.map(chat => html`<li class="y-session">
        <a class="link" href="./chat?chat=${encodeURIComponent(chat.chat)}">Chat on ${time(chat.at)}</a>
        <span>${chatUse(chat.kinds)}</span></li>`)}</ul>` :
      html`<p>Chats that use your lines will appear here.</p>${btn("Start a chat", { to: "./chat?chat=new" })}`}
  </section>`;
}

function signIns({ sessions }, person) {
  const rows = Array.isArray(sessions) ? sessions : [];
  return html`<section class="y-in block"><div class="head"><h2>Where you are signed in</h2>
    ${rows.some(row => !row.here) && btn("End all the others", { act: "endOthers" })}</div>
    ${rows.length ? html`<ul class="card">${rows.map(row => html`<li class="y-session">
      <div><strong>${row.here ? "This window" : row.browser ? `${row.browser} ${row.place}` : "Another sign-in"}</strong>
      <p>${row.browser && row.system !== "a computer" && `${row.here ? `${row.browser} on` : "On"} ${row.system}. `}Since ${time(row.since)}. Ends by itself on ${time(row.until)}.</p></div>
      ${btn("End it", { act: "endSession", val: row.id })}</li>`)}</ul>` :
      html`<div class="card y-session"><div><strong>This window</strong><p>${person.window}</p>
      <p>${sessions === undefined ? SOON : "AMC cannot read your sign-ins now."}</p></div>${btn("End it", { act: "amc-out" })}</div>`}
  </section>`;
}

export function view(state) {
  const pending = waiting(state, "Your profile");
  if (pending) return pending;
  const { me, workspace = "Local workspace", ais } = state;
  const person = identity(me), personal = account(me), isOwner = owner(me);
  const rows = [["Name for signing in", me.username || person.name], ["Role in the files", me.roles.join(", ")], ["A sign-in lasts", person.length]];
  if (isOwner || me.secondStep) rows.push(["Phone code", "Six numbers, new every 30 seconds"], ["Recovery codes", "AMC keeps only their hashes."]);
  return html`<div class="y-me"><div>${lead(isOwner ? "You are the owner." : "This is you in AMC.", personal ? "Your name stands beside every decision you make." : "This is not a personal account.")}
    <div class="y-may"><div><h2>You may</h2><ul>
    ${person.may.map(([text, path]) => html`<li>${ico("check")}<a class="link" href="${path}">${text}</a></li>`)}
    <li>${ico("check")}<a class="link" href="./evidence">read the records</a></li></ul></div>
    <div><h2>Nobody may</h2><ul><li class="no">${ico("close")}<span>approve their own plan in a regulated job</span></li></ul></div></div>
    ${me.lent && html`<p>${me.lent.for ? `You answer for ${me.lent.for}` : "You have more rights"} until ${dayWords(me.lent.untilTs)}. You do it under your own name, and never for your own questions.</p>`}
    ${me.endsTs && html`<p>The last day of this account is ${dayWords(me.endsTs)}.</p>`}
    <div class="actions">${personal ? btn("Settings", { go: true, to: "./settings" }) : btn("Sign in", { go: true, to: "./login" })}${personal && btn("Change how you are shown", { act: "shown-open" })}${canName(me) && btn("Set my name for signatures", { act: "name" })}</div></div>
    ${badge({ ...person, name: me.fullName || person.name }, me.createdTs ? `${workspace}, since ${time(me.createdTs).split(",")[0]}` : workspace, personal, shownAs(me))}</div>
    ${personal && html`<div class="y-two">${ways(isOwner, isOwner || me.secondStep)}
    <section class="paper y-last"><h2>Your AIs</h2><div class="y-plates">${plates(ais)}</div>
    ${isOwner && !state.remote ? btn("Connect an AI", { to: "./connect?what=ai" }) : html`<p>${connectionNote(me)}</p>`}</section></div>
    ${isOwner && html`<section id="pair" class="block"><h2>Pair another device</h2>
      <p>When this workspace requires pairing on your network (LAN), make a single-use code for the other device. It lasts ten minutes.</p>
      ${btn("Create pairing code", { act: "pair" })}</section>`}
    ${aboutYou(state)}${signIns(state, person)}
    ${state.message && html`<p data-result>${state.message}</p>`}
    <section class="block pro"><h2>What AMC keeps about you</h2><div class="card">${table(["What", "Value"], rows)}</div></section>
    ${cmd(password(person.name), "Sets a new password. AMC signs you out everywhere.")}`}`;
}

async function end(api, id) {
  if (api.state.saving || !account(api.me)) return;
  const selected = api.state.sessions.find(row => row.id === id);
  if (id !== undefined && !selected) return;
  api.set({ saving: true });
  try {
    if (!await stillHere(api)) return;
    if (selected?.here) {
      await logout();
      return location.assign("./login");
    }
    await apiPost("/auth/logout", selected ? { id } : { everywhere: true });
    const sessions = await apiGet("/auth/sessions").catch(() => null);
    api.draw({ sessions, message: selected ? "This sign-in has ended." : "All other sign-ins have ended." });
  } catch (error) {
    api.toast(error.status === 404 ? "That sign-in has already ended." : issue(error), { stay: true });
  } finally { api.set({ saving: false }); }
}

export const acts = {
  ...signature,
  async pair(_, button, api) {
    if (!owner(api.me) || api.state.saving) return;
    api.set({ saving: true });
    try {
      if (!await stillHere(api)) return;
      const created = await apiPost("/pair/create", { ttlSeconds: 600 });
      if (created?.mode !== "LAN_LOGIN" || typeof created.code !== "string" || !/^\d{8,10}$/.test(created.code) || !time(created.expiresTs) || created.expiresTs <= Date.now()) {
        return api.toast("AMC could not confirm the code. Check LAN pairing and try again.", { stay: true });
      }
      if (!await stillHere(api)) return;
      api.ask("Pair another device", html`Keep this code private. On the other device, open the sign-in page for this workspace.
        Choose Advanced: pairing code and enter <strong>${created.code}</strong>. It expires on ${time(created.expiresTs)}.`, close("Done"));
    } catch (error) {
      api.toast(error.status === 400 ? "Check that LAN mode is on and requires pairing, then try again." : issue(error), { stay: true });
    } finally { api.set({ saving: false }); }
  },
  endSession: (id, _, api) => end(api, id),
  endOthers: (_, button, api) => end(api),
  ...passwordActs,
  ...shownActs,
  how(_, __, { ask }) {
    ask("Use another phone", recoveryCode + " Sign out, then sign in again with your password. Press “Use a recovery code” and type one recovery code. The old phone stops working and all sign-ins end immediately. Finish linking your new phone and keep the eight new codes.",
      html`${btn("Sign out now", { act: "amc-out" })}${close()}`);
  }
};
