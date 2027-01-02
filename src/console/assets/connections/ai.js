import { wayOut } from "../look/parts/aiRules.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { table } from "../look/parts/table.js";
import { installed } from "../home/routes.js";
import { account } from "../self/facts.js";
import { nameOf, PLAN, same, SMALL } from "../chat/ais.js";
import { amount, buckets, count, family, when } from "./facts.js";
import { endWarning } from "../chat/aiFacts.js";
import { anotherAddress, best, firmServer, inMenu, left, webSearch } from "./aiMore.js";
import { askProgram } from "./program.js";
import { back, chat, info, lede, open, plug } from "./parts.js";

const doors = [
  ["chatgpt","person","Continue with ChatGPT","Your plan, for your own chats."],
  ["key","key","Paste a key","Pay as you go."],
  ["local","computer","This computer","Use an AI that runs here."],
  ["openrouter","globe","OpenRouter","Choose a spending limit."]
];
export const jobs = { write: "texts", research: "research", code: "code", data: "data", plan: "plans" };
export const editable = s => s.about && !s.about.damaged && s.can && !s.can.demo && !s.offline;
export const exact = c => ({ provider: c.provider, model: c.model });
export const canChoose = c => Boolean(!c.blocked && c.model && c.model.length <= 200);

function plate(c, i, list, s) {
  const mover = (name, step) => html`<button type="button" class="btn quiet" data-act="move" data-val="${i} ${step}"
    aria-label="${name} ${c.ai}">${name}</button>`;
  return html`<li class="l-ai ${!i && !c.stop ? "on" : ""}" data-ai="${c.id}" style="--i:${i}">
    <div class="l-face"><b class="l-no"><span class="sr">Place </span>${i+1}</b>
    <a class="l-name" href="${open(c.id)}">${c.ai}</a><i class="l-hole" aria-hidden="true"></i>
    <ul><li>${c.stop || c.pay}</li><li>${c.text}</li>${c.price && !c.extra && html`<li>${amount(c.price)}</li>`}</ul></div>
    <div class="l-moves">${editable(s) && canChoose(c) && html`${i > 0 && canChoose(list[i-1]) && mover("Earlier",-1)}
      ${i+1 < list.length && canChoose(list[i+1]) && mover("Later",1)}`}
      ${c.blocked && wayOut(c, s.me?.roles?.includes("OWNER"))}${s.can && !s.can.demo && !c.blocked && !canChoose(c) && btn("Choose model", { act: "model", val: c.id })}</div></li>`;
}

function work(s, list) {
  if (!editable(s) || !list.some(canChoose)) return "";
  const key = s.job;
  return html`<section class="block l-work"><h2>Who does what</h2>
    <p>Save a preference for each kind of work. The buttons above your first question use it.</p>
    <div class="actions">${Object.entries(jobs).map(([kind,name]) => {
      const one = s.about.work[kind];
      return btn(`For ${name} · ${one ? list.find(c => same(c, one))?.ai ?? nameOf(one) : "the first one"}`, { act: "job", val: kind });
    })}</div>
    ${key && html`<div data-result><h3>Which AI for ${jobs[key]}?</h3>
      <p>Changing the AI also removes any note that set the old choice.</p><div class="actions">
      ${list.filter(canChoose).map(c => btn(c.ai, { act: "work", val: c.id }))}
      ${btn("The first one", { act: "work", val: "" })}</div></div>`}
    ${installed("about-you") && btn("About you", { to: "./about-you" })}</section>`;
}

function helpers(s) {
  if (s.me.thisComputer || (!s.connect && !s.helpers?.helpers.some(row => row.enabled))) return "";
  const codex = s.helpers?.helpers.find(row => row.id === "codex");
  const state = codex?.enabled ? "Available. Codex uses its own sign in." :
    codex?.reason || (s.helpers === null ? "AMC could not check Codex on this computer." : "An owner can check Codex on this computer.");
  return html`<section class="block l-helps"><div><h2>Programs that work by themselves</h2>
    <p class="soft">These programs use their own sign-in. You can ask an available one a question in a new chat.</p></div>
    <div class="l-term ${!codex?.enabled && "l-off"}"><h3>Codex on this Mac</h3><p>${state}</p>
      ${s.pro && codex?.path && info([["Company",codex.company],["Program",codex.path],["Fingerprint",codex.digest]])}
      <span class="l-side">${codex?.enabled && btn("Ask Codex", { to: "./chat?ai=codex" })}${s.connect && btn("Watch Codex",{to:"./connect?what=agent&app=codex"})}</span></div>
    <div class="l-term l-off"><h3>Claude Code</h3><p>Open Claude Code in your folder. AMC can watch it there.</p>
      <span class="l-side">${s.connect && btn("Watch Claude Code",{to:"./connect?what=agent&app=claude-code"})}</span></div></section>`;
}

export function shelf(s, { ai, known }) {
  const many = ai.length > 4 || ai.some(c => c.ai.length > 18);
  const free = !s.connect || !s.keys ? [] : !ai.length ? doors : ai.length < 4 ? [["","plus","Add one more","Connect another AI."]] : [];
  return html`${back}<div class="title-row l-top">
    ${lede(!known[0] ? "Your AIs." : ai.length ? `${count(ai.length, "AI")}.` : "No AI yet.",
      ai[0]?.rank === 1 ? `${ai[0].ai} is your first choice.` : "", "For your own chats. Each agent keeps its own AI.")}
    ${!s.connect ? html`<p>${s.note}</p>` : s.keys ? btn(ai.length ? "Connect another AI" : "Connect an AI", { to: "./connect?what=ai", go: true }) : chat()}</div>
    <div class="l-ais ${many ? "l-many" : ""}" style="--n:${Math.max(1, ai.length+free.length)}" data-lamp="1.1">
    <div class="l-you pane"><small>You ask, for example</small><p>How do I write a short invitation?</p></div>
    <i class="l-beam ${ai.length ? "" : "l-idle"}" aria-hidden="true"></i><ol class="l-row">
    ${ai.map((c,i) => plate(c,i,ai,s))}${free.map(([way,icon,title,text],i) =>
      html`<li class="l-ai l-free" style="--i:${ai.length+i}"><div class="l-face">${ico(icon,44)}
      <a class="l-name" href="./connect?what=ai&amp;way=${way}">${title}</a><i class="l-hole" aria-hidden="true"></i>
      <ul><li>${text}</li></ul></div></li>`)}</ol></div>${work(s,ai)}
    ${helpers(s)}
    <div class="block pro">${table(["AI","Exact model","Answer limit"], ai.map(c =>
      [c.name, c.model || "Choose in Chat", c.kind === PLAN ? "Set by OpenAI" : c.provider === SMALL ? "1,024 tokens" :
        s.can?.limits?.maxTokens ? `${s.can.limits.maxTokens} tokens` : "Not known"]))}
      ${s.can?.proxy && html`<p>${s.can.proxy.words}</p>`}</div>${known[0] && s.about && account(s.me) && best(s)}${askProgram(s)}${firmServer(s)}${webSearch(s)}`;
}

function notes(s, c) {
  const a = s.about, company = a?.companies.find(x => x.ais.includes(c.provider));
  if (!company || c.kind === "local") return "";
  const forced = c.provider === "openrouter" && a.hiddenFrom.some(id => id !== c.provider);
  return html`<section><h2>May ${company.name} read the note about you?</h2>
    <p>${a.reason || (!a.on ? "Your notes are paused. No AI gets them now." : forced ?
        "OpenRouter passes words on. It gets no lines while another company is switched off." :
        company.gets && a.allowed ? `${a.always?.on ? "Your text and " : ""}${count(a.goesAlong?.lines ?? 0, "line")} to share.` : "No lines go there.")}
      ${company.name === "OpenAI" && "This choice covers OpenAI, ChatGPT and Codex."}</p>
    ${!forced && editable(s) && html`<button type="button" class="l-sw" role="switch" data-act="note" data-val="${c.id}"
      aria-label="Share the note with ${company.name}" aria-checked="${String(company.gets)}"><i></i>${company.gets ? "Yes" : "No"}</button>`}</section>`;
}

export function aiDetails(s, c) {
  const plan = c.kind === PLAN, local = c.kind === "local", env = c.from === "env", can = s.keys && s.can && !s.can.demo;
  const pairs = plan || c.provider === SMALL || !s.usage?.known ? [] :
    buckets(s.usage.pairs?.filter(row => family(row.provider) === family(c.provider)), row => row.agentId);
  const asks = !local && !plan && s.keys?.companies?.find(({ id }) => id === family(c.provider))?.asks;
  const text = plan ? `Your own chats only. Your words go to OpenAI. ${s.plan.renews ? "You stay signed in on this computer." :
    s.plan.expiresAt ? `It ends at ${when(s.plan.expiresAt,s.now)}.` : "It lasts at most one hour."}` :
    local || c.host && !c.keyName ? c.text : `${c.text} ${env ? "AMC reads this key from the computer. Change it where AMC starts." : asks ? `AMC asks ${asks} for this key and keeps none.` :
      "AMC never shows the saved key again."}`;
  const ends = s.models?.models.find(({ id }) => id === c.model)?.ends;
  const buttons = html`${plan && html`<a class="btn" href="https://chatgpt.com/codex/settings/usage" target="_blank"
    rel="noopener noreferrer">Manage usage</a>`}
    ${can && !plan && !local && !env && !c.host && btn("Use a new key", { act: "choose", val: "key" })}
    ${can && !c.blocked && !plan && c.canList !== false && c.provider !== SMALL && btn("Look for its models", { act: "models", val: c.id })}
    ${(local ? editable(s) && c.rank > 0 : can && !env && !c.host) && btn(plan ? "Sign out of ChatGPT" : local ? "Take out of my order" : "Take out " + c.name,
      { act: "remove", val: c.id, quiet: true })}`;
  return { text, title: plan ? "Your ChatGPT plan." : local ? c.ai + "." : c.host ? c.name + ", at another address." : c.name + ", your key.",
    primary: c.blocked ? wayOut(c, s.me?.roles?.includes("OWNER")) : can && c.kind === "key" && c.saved === true ? btn(c.host ? "Test the address" : "Test the key", { act: "testKey", val: c.id, go: true }) : chat(),
    lines: html`${plug({ name: "Your own chats", icon: "chat", text: c.model || "Choose an AI in Chat", to: "./chat?chat=new" })}
      ${pairs.map(row => plug({ name: s.names?.[row.agentId]?.agentName || row.agentId, icon: "agents", text: "Used it this month",
        fig: amount(row), to: "./agent?agent=" + encodeURIComponent(row.agentId) }))}`,
    more: html`${ends && html`<p role="status">${ico("alert", 18)} ${endWarning({ ...c, ends })}</p>`}<div class="l-do"><section><h2>${plan ? "How much is left?" : local ? "Where does it run?" : c.host ? "Does the address answer?" : "Does the key still work?"}</h2>
      <p>${plan ? "OpenAI sets your limits and shows your usage." : local ? c.text : "The test costs nothing. No AI gets a question."}</p>
      ${!plan && s.usage?.known && html`<p>${c.price ? amount(c.price) + " this month." : "No question yet this month."}
        ${pairs.length > 0 && count(pairs.length, "agent") + " used it this month."}</p>`}
      <div class="actions">${buttons}</div>
      ${s.me?.roles?.includes("OWNER") && c.kind === "key" && c.provider !== SMALL && !c.address?.startsWith("http:") && html`<div class="pro"><p>AMC can look whether somebody opens the traffic to ${c.host || c.name} on its way. It sends no key and no words.</p>
        ${btn("Look who opens the traffic", { act: "way", val: family(c.provider) })}</div>`}</section>${left(s,c)}
      ${inMenu(s, c, editable(s) && canChoose(c), can && !c.blocked && btn("Use in a new chat", { act: "model", val: c.id }))}${notes(s,c)}</div>${askProgram(s, c)}${anotherAddress(s, c)}
      <div class="pro block">${info([["Exact model", c.model || "Not chosen"], (c.variable || c.keyName) && ["Key name", c.variable || c.keyName], c.address && ["Address", c.address]])}${!local && s.can?.proxy && html`<p>${s.can.proxy.words}</p>`}</div>` };
}

export function chooser(s) {
  return html`${back}<div class="l-top" data-lamp="1">${lede("Which AI should answer?", "", "Choose an AI for your next chat.")}
    <div class="actions">${s.can.demo ? chat() : btn("Choose an AI", { act: "choose", val: s.way, go: true })}
    ${btn("Your AIs", { to: "./integrations?view=ais" })}</div></div>
    ${helpers(s)}
    ${cmd("amc credentials list","Names of keys")}${cmd("ollama list","AIs in Ollama")}`;
}
