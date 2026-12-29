import { html } from "../look/html.js";
import { roomAdvice } from "../chat/aiFacts.js";
import { chatRole, connectionNote, owner } from "../self/facts.js";
import { btn } from "../look/kit.js";
import { accountView, macApp } from "../look/parts/account.js";
import { ais, hooks, pick, tools, when } from "./facts.js";
import { again, back, lede, seat } from "./parts.js";
import { canManage, problem, reviewPage } from "./review.js";
import { board } from "./board.js";
import { aiDetails, chooser, shelf } from "./ai.js";
import { channelDetails, channels, messages } from "./messages.js";
import { servers } from "./servers.js";
import { addServer } from "./serverAdd.js";
import { passes } from "./passes.js";
import { agent, bring, hookDetails, started, tool, toolDetails, wall } from "./plug.js";

function facts(s) {
  const ai = ais(s), watched = hooks(s), places = tools(s), list = channels(s);
  const missing = [], signature = s.status?.signature, integrity = s.tools?.integrity;
  const known = [
    !!s.can && s.keys?.store !== "locked" && (!s.me.roles.includes("OWNER") && !s.me.thisComputer || Boolean(s.keys && s.plan)),
    Boolean(s.health && s.status && watched.every(p => p.h)),
    !!s.can && Boolean(integrity?.status === "trusted" || integrity?.reasonCodes?.includes("TOOL_CONTEXT_CONFIG_MISSING")),
    Boolean(signature?.valid || signature?.reason === "integrations config missing")
  ];
  if ((!s.can && s.view !== "bring") || (!known[0] && s.keys !== undefined)) missing.push("your AIs");
  if (s.status === null && !s.statusError) missing.push("programs and messages");
  if (s.status && !known[3]) missing.push("the signed list of destinations");
  if (s.tools !== undefined && !known[2]) missing.push("the signed list of tools");
  if (s.health && !s.open && !s.view) missing.push(...watched.filter(p => !p.h).map(p => p.name));
  if (s.about === null || s.about?.damaged) missing.push("your choices");
  if (s.usage === null || s.usage?.known === false) missing.push("what AI costs");
  if (s.stop === null || s.stop?.unverifiable) missing.push("which stops apply");
  return { ai, watched, places, channels:list, known, missing };
}

function one(s,data) {
  const c = [...data.ai,...data.watched,...data.places,...data.channels].find(item => item.id === s.open) ?? pick(data.ai, s.open);
  if (s.removed) return html`${back}${lede(s.removed, "AMC keeps the old records.")}
    ${s.open?.startsWith("tools:") ? btn("Give agents another place", { to:"./connect?what=tool", go:true }) : btn("Connect another AI", { to:"./connect?what=ai", go:true })}`;
  if (!c || (c.kind === "hook" && !c.h)) {
    const loading = s.open?.startsWith("hook:") && !s.health;
    return html`${back}${lede(loading ? "Checking records…" : data.missing.length ? "AMC could not read this connection." :
      "AMC does not know this connection.")}${again()}`;
  }
  const details = ({ hook:hookDetails, started, tools:toolDetails, channel:channelDetails })[c.kind] ?? aiDetails;
  const d = details(s,c);
  return html`${back}<div class="l-one l-board"><svg class="l-wires" aria-hidden="true"></svg>
    <div class="l-words">${lede(d.title, "", d.text)}${d.primary && html`<div class="actions">${d.primary}</div>`}</div>
    ${seat(c)}<div class="l-bank">${d.lines}</div></div>
    ${s.models && html`<section data-result><h2>Which model?</h2>
      ${s.models.complete === false && html`<p>AMC could only read part of this list.</p>`}
      ${!s.models.models.length && html`<p>No models found. Start the program and look again.</p>`}
      <div class="actions">${s.models.models.map((m,i) => {
        const pickModel = btn(`${m.name || m.id}${m.leaves === true ? " · Your words leave this computer" :
          m.leaves === false ? " · Your words stay here" : ""}`, { act:"take", val:i });
        const advice = roomAdvice({ provider:c.provider, reads:m.reads });
        return advice ? html`<div>${pickModel}<p>${advice}</p></div>` : pickModel;
      })}</div></section>`}
    ${d.more}`;
}

const screens = { messages, passes, servers, "add-server":addServer, ais:shelf, one, agent, wall, bring, tool, ai:chooser };
export function view(s) {
  if (s.signedOut) return html`${lede("You are signed out.")}${btn("Sign in", { to:"./login", go:true })}`;
  if (!s.me || s.loading) return html`${lede("Your connections.")}<p role="status">Checking connections…</p>`;
  if (s.me.thisComputer && (["messages","tool","agent","bring","servers","add-server"].includes(s.view) || s.view === "one" && /^(hook|tools|channel):/.test(s.open))) {
    return html`<div class="l-page">${back}${accountView("connect", "Connect something", macApp())}</div>`;
  }
  const connect = !s.remote && !s.me.isAdmin && !s.can?.demo && (s.me.thisComputer ? !s.me.account : owner(s.me));
  const note = s.can?.demo ? "Practice uses a sample AI." : connectionNote(s.me);
  if (!connect && ["wall","ai","agent","tool","bring","servers","add-server"].includes(s.view)) {
    return html`<div class="l-page">${back}${lede("Your connections.", "", note)}
      ${!chatRole(s.me) && btn("Open Chat", { to:"./chat?chat=new" })}</div>`;
  }
  s = { ...s, connect, note, view: s.me.thisComputer && s.view === "wall" ? "ai" : s.view };
  if (s.changing) return html`${lede("One moment.")}<p role="status">Waiting for AMC…</p>`;
  if (s.review && canManage(s)) return html`<div class="l-page">${reviewPage(s)}</div>`;
  if (s.completed) {
    const watch = s.completed === "watch";
    if (watch && (s.watching || s.watchExpiry)) return html`<div class="l-page">${started(s)}</div>`;
    const to = "hook:" + s.app;
    return html`<div class="l-page">${back}${lede(watch ? "Watching a program" : "Messages to people")}
      <section class="paper l-result" data-result><p>${s.result}</p>
        ${s.host && html`<p>${s.host}</p>`}
      </section><div class="actions">
        ${btn(watch ? "Open the program" : "Messages to people",{to:watch ? "./integrations?open="+encodeURIComponent(to) : "./integrations?view=messages",go:true})}
      </div></div>`;
  }
  if (!s.statusError && !s.can && (s.view === "ai" || (s.status === null && !s.tools))) return html`${lede("Your connections.")}<p>AMC could not read your choices.</p>${again()}`;
  const data = facts(s), render = Object.hasOwn(screens,s.view) ? screens[s.view] : board;
  return html`<div class="l-page">
    ${s.offline && html`<p role="alert">AMC did not answer. As of ${when(s.now,s.now)}.</p>${again()}`}
    ${(s.failure || s.statusError) && problem({...s,failure:s.failure || s.statusError})}
    ${s.status?.noticeWarning && html`<p role="status">${s.status.noticeWarning}</p>`}
    ${s.offerChat && btn("Ask it something", { to:"./chat?chat=new" })}
    ${s.result && html`<p class="l-result" data-result>${s.result}</p>`}
    ${data.missing.length > 0 && html`<p role="status">AMC could not read ${data.missing.join(", ")}.
      ${btn("Try again", { act:"amc-again", quiet:true })}</p>`}
    ${(s.stop === null || s.stop?.unverifiable > 0) && html`<p>AMC cannot check the stop. It treats everything as stopped.</p>`}
    ${s.keys?.store === "locked" && html`<p>${s.keys.reason}</p>`}
    ${s.keyError === "A4_VAULT_LOCKED" && html`<p>AMC is locked. An owner opens it with the passphrase.</p>`}
    ${s.keyError === "A4_PREVIEW_DISABLED" && html`<p>Connecting an AI is switched off on this computer.</p>`}
    ${s.remote && !s.failure && s.view && s.view !== "ais" && html`<p>${note}</p>`}
    ${s.offline ? html`<div inert>${render(s,data)}</div>` : render(s,data)}</div>`;
}
