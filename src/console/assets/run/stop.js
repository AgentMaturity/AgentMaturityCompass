import { apiPatch } from "../api.js";
import { read } from "../home/read.js";
import { stillHere } from "../self/reads.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { dial } from "../look/parts/dial.js";
import { clock, demo, projects, stamp } from "../home/facts.js";
import { facts, linked, pins } from "./stopFacts.js";
import { entry, role, get, send, post, projectPath, problem, reports, recordPath, reportLink,
  note, again, submit, requireWords, field, result } from "./common.js";

const path = "/api/v1/runtime/kill-switch";
async function check() {
  try { return await get(path + "?ended=20", 8000); }
  catch (error) {
    if ([401,403,429].includes(error.status)) throw error;
    return get(path, 8000);
  }
}
const reasons = ["It did something wrong", "I do not understand what it does", "This is a test"];
const can = s => role(s, "OWNER") && !s.writing;
const list = () => get(reports + "?agent=workspace&limit=100", 8000);
const waitFor = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function stop(reason, write = post, readBack = check, wait = waitFor) {
  const body = { scope: { kind: "workspace", id: "workspace" }, mode: "stop_all", reason };
  let id, error;
  try {
    const response = await write(path, body).catch(async e => {
      if (e.status !== 429) throw e;
      await wait(2000);
      return write(path, body);
    });
    if (response?.ok) id = response.data?.killId;
  } catch (e) { error = e; }
  const kill = await readBack().catch(() => null);
  const { all, known } = facts(kill);
  const matched = id && all.some(k => k.killId === id);
  return { kill, checked: Date.now(), uncertain: !known, signedOut: error?.status === 401,
    message: matched ? "AMC confirmed this stop." : [error && problem(error), "AMC could not confirm your request.",
      all.length ? "A workspace stop is in effect." : known ? "No stop of every agent was found." :
        "Check again or end the agents’ own programs."].filter(Boolean).join(" ") };
}

function ring(rows, stopped) {
  const xy = ["130 118", "510 118", "130 482", "510 482"];
  const shown = rows.slice(0, 4);
  return html`<div><div class="r-ring ${stopped && "r-cut"}" data-lamp=".9">
    <svg viewBox="0 0 640 600" aria-hidden="true">${shown.map((r,i) => html`<path d="M320 300 ${xy[i]}" class="${r.kind}"/>`)}</svg>
    ${dial({ id: "all", done: shown.length * 8, next: null, size: 380, look: stopped ? "stopped" : "" })}
    <ul>${shown.map((r,i) => html`<li class="r-pin r-p${i} ${r.kind}"><i>${ico(r.kind === "r-far" ? "eye" :
      r.kind === "r-red" ? "stopped" : "agents", 22)}</i><strong>${r.name}</strong><span>${r.status}</span></li>`)}</ul>
    </div>${rows.length > 0 && html`<details id="all-agents"><summary>All agents (${rows.length})</summary>
      ${rows.map(r => html`<p>${r.name} · ${r.status} ${r.unregistered && "· Not registered"}</p>`)}</details>`}</div>`;
}

function before(s) {
  return html`<form data-act="halt"><h2 class="r-q">Why?</h2>
    <div class="pills">${reasons.map(w => btn(w, { act: "why", val: w, off: !can(s) }))}</div>
    <label for="why">Or in your own words</label><input name="why" id="why" maxlength="500" autocomplete="off">
    <p class="small soft">Keep private information out of the record.</p>
    <div class="actions r-answers"><button type="submit" class="btn halt-now" ${(!can(s) || s.uncertain) && html`disabled`}>
      ${ico("stopped")} Stop every agent</button>${btn("Go back", { to: "./fleet", quiet: true })}</div></form>`;
}

function after(s, all) {
  return html`${all.map(k => {
    const id = linked(k, s.reports);
    return html`<p>${stamp(k.issuedTs)} · ${k.issuedBy} · “${k.reason}”
      ${id && btn("Open the report", { to: reportLink(id), quiet: true })}</p>`;
  })}
  ${can(s) && s.me.userId !== "bootstrap-admin" ? html`<form class="card pad" data-act="open">
    <h2>Open work again</h2><p>Lift the workspace stops above and close their reports. Separate stops stay in place.</p>
    ${field("ended", "What did you find?")}${submit("Open work again", true)}</form>` :
    !s.writing && html`<p>Sign in as an owner with your own account to open work again.</p>`}`;
}

function details(s, rows) {
  return html`${rows.filter(r => r.own).map(r => html`<p>${r.name} has a stop of its own.</p>`)}
    ${projects(s).filter(p => p.hold).map((p,i) => html`<section class="card pad"><h2>${p.name} is on hold</h2><p>${p.holdReason}</p>
      ${can(s) && s.kill?.active === false && html`<form data-act="resume" data-val="${p.projectId}">
        ${field("resume" + i, "Why may this project go on?")}${submit("Let it go on")}</form>`}</section>`)}
    ${s.projects === null && !(demo(s.me) && s.projectsError === "DEMO_REFUSED") && html`<p>AMC could not check for projects still on hold.</p>`}
    ${s.reports === null && html`<p>AMC could not read the reports.</p>`}
    <section class="pro"><h2>Past stops</h2>${(Array.isArray(s.kill?.ended) ? s.kill.ended.filter(Boolean) : []).map(k => html`<p>${k.scope?.id} · ${k.mode} ·
    ${stamp(k.issuedTs)} · ${k.issuedBy} · ${k.reason} · Lifted ${stamp(k.releasedTs)} · ${k.releasedBy} · ${k.releaseReason}</p>`)}
    <h2>In the terminal</h2><p>A stop also refuses an action that already has a yes. No command starts or ends a stop of every agent yet.</p>
    ${cmd('amc freeze lift --agent AGENT --incident ID --reason "Checked"', "Lift a separate stop for one agent")}
    ${cmd('amc incident create --title "Stopped work" --severity high --agent workspace', "Write a report")}</section>`;
}

export function view(s) {
  const { all, known, broken, other, headline } = facts(s.kill);
  const halted = !!all.length, rows = pins(s, halted);
  return entry(s, "Stop every agent") || html`<div class="r-stop"><div class="r-halt"><div class="r-words">
    <header class="lede"><h1>${headline}${!halted && html`<span class="dim">${s.space ? " in " + s.space : ""}?</span>`}</h1></header>
    ${result(s)}${note(s)}
    ${!known && html`<p>${broken ? "AMC cannot read a stop record. It refuses work until an owner checks it." :
      "AMC has not confirmed the stop status."}</p>`}
    ${other && html`<p>${other}</p>`}
    ${!role(s,"OWNER") && html`<p>Only an owner can stop every agent.</p>`}
    ${halted ? after(s, all) : before(s)}
    <ul class="r-signs"><li>${ico("stopped")}<span>AMC stops only what goes through AMC. A full stop refuses every next action and every next question to an AI. Your own chats stop too.</span></li>
    <li>${ico("unknown")}An action that is already running may finish. Claude Code may finish its answer.</li>
    <li>${ico("eye")}Programs AMC only watches can go on. Close them where they run.</li>
    ${rows.filter(r => r.outside.length).map(r => html`<li>${r.name} · Close ${r.outside.join(", ")} where it runs.</li>`)}
    <li>${ico("person")}Only an owner can open work again.</li>
    <li>${ico("send")}AMC sends no message about a stop. Tell the people who need to know.</li></ul>
    ${s.inventory === null && html`<p>AMC could not list the agents.</p>`}
    ${s.inventory && !rows.length && html`<p>No agents listed. A stop also affects chats.</p>`}
    <div class="r-note">${s.checked && html`<span class="soft">Checked at <span id="stop-time">${clock(s.checked)}</span></span>`}
      ${again()}${btn("Reports",{to:"./incident",quiet:true})}</div></div>${ring(rows, halted)}</div>
    ${details(s, rows)}</div>`;
}

async function refresh(api) {
  const ticket = {};
  api.set({ ticket });
  const kill = await check().catch(() => null);
  if (api.state.ticket !== ticket || api.state.writing) return;
  const changed = !api.state.checked || JSON.stringify(kill) !== JSON.stringify(api.state.kill);
  const patch = { kill, checked: Date.now(), uncertain: api.state.uncertain && !facts(kill).known };
  if (!changed && patch.uncertain === api.state.uncertain) {
    api.set(patch);
    const when = document.getElementById("stop-time");
    if (when) when.textContent = clock(patch.checked);
  }
  if (changed || patch.uncertain !== api.state.uncertain) {
    document.querySelector("#ended")?.form.reset();
    api.draw({ ...patch, message: "", reports: undefined, reason: "", review: null });
  }
  if (facts(kill).all.length && api.state.reports === undefined) {
    const rows = await list().catch(() => null);
    if (api.state.ticket === ticket) api.draw({ reports: Array.isArray(rows?.incidents) ? rows.incidents : null });
  }
}

async function extra(api) {
  for (const key of ["inventory", "projects", "waiting"]) {
    const patch = await read(key, api.state);
    if (api.state.signedOut) return;
    api.draw({ [key]: null, ...patch });
  }
}

export function mount(root, api) {
  if (api.state.signedOut) return;
  const ended = root.querySelector("#ended");
  if (ended && !ended.value && api.state.reason) ended.value = api.state.reason;
  requireWords(root);
  const tick = () => {
    if (!document.hidden && !api.state.writing && !document.querySelector("dialog[open]")) void refresh(api);
  };
  if (!api.state.started) {
    api.set({ started: true });
    tick();
    void extra(api);
  }
  const timer = setInterval(tick, api.state.kill?.active ? 5000 : 30000);
  document.addEventListener("visibilitychange", tick);
  return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
}

async function halt(value, form, api) {
  if (!can(api.state) || api.state.uncertain) return;
  const reason = value || form.elements.why.value.trim();
  if (!reason) return api.ask("Why do you stop them?", "Press one reason to stop every agent now.",
    html`${reasons.map(w => btn(w, { act: "halt", val: w }))}${btn("Do not stop them", { act: "amc-shut" })}`);
  api.shut();
  api.draw({ writing: true, reason: "", review: null, ticket: null, message: "Stopping…" });
  const patch = await stop(reason);
  if (api.state.signedOut) return;
  api.draw({ ...patch, reports: undefined, writing: false });
  if (patch.kill?.active) void refresh(api);
}

async function reportFor(k) {
  if (k.incidentId) return k.incidentId;
  const rows = await list();
  if (!Array.isArray(rows.incidents) || rows.warnings?.length) throw new Error();
  const id = linked(k, rows.incidents);
  if (id) return id;
  const response = await post(reports, { agentId: "workspace", title: "Workspace stop " + k.killId,
    severity: "HIGH", description: k.reason });
  if (!response.ok || !response.data?.incidentId) throw new Error();
  return response.data.incidentId;
}

async function release(api, all, reason, skip) {
  const messages = [];
  for (const k of all) {
    if (api.state.signedOut) break;
    const review = api.state.review;
    if (skip && skip === k.killId && review?.killId !== skip) throw new Error();
    const id = review?.killId === k.killId ? review.id : await reportFor(k);
    const url = recordPath(id);
    if (skip !== k.killId) {
      try {
        if (!(await post(url + "/oversight", { decision: "CLOSED", rationale: reason })).ok) throw new Error();
      } catch (e) {
        if (e.status === 401 || !api.me) throw e;
        return { ask: k.killId, review: { killId: k.killId, id }, message: "AMC could not confirm the signed review. The stop has not been lifted here." };
      }
    }
    if (!api.me) break;
    const release = await post(path + "/release", { killId: k.killId, incidentId: id, reason });
    if (!release.ok || !release.data?.release || release.data.killId !== k.killId) throw new Error();
    try {
      if ((await apiPatch(url, { resolution: reason })).data?.state !== "RESOLVED") throw new Error();
    } catch (e) {
      if (e.code !== "INCIDENT_ALREADY_CLOSED") messages.push("Check report " + id + ". AMC could not confirm its closure.");
    }
  }
  return { message: messages.join(" ") };
}

async function open(skip, form, api) {
  const s = api.state, all = facts(s.kill).all;
  const reason = skip ? s.reason : form.elements.ended.value.trim();
  if (!can(s) || !all.length || !reason || s.me.userId === "bootstrap-admin") return;
  api.shut();
  api.draw({ ticket: null, writing: true, reason, message: "Checking the stops…" });
  let answer = {};
  try {
    if (!await stillHere(api)) return;
    const current = facts(await check()).all;
    answer = JSON.stringify(current) === JSON.stringify(all) ? await release(api, all, reason, skip) :
      { message: "It changed while you were reading. Open it again." };
  } catch (e) { answer = { message: problem(e) }; }
  const kill = await check().catch(() => null);
  if (api.state.signedOut) return;
  const unchanged = JSON.stringify(facts(kill).all) === JSON.stringify(all);
  const status = !facts(kill).known ? "AMC could not check the stops. Look again." :
    kill.active ? "A stop still applies." : "Agents may work again. Separate stops still apply.";
  api.draw({ writing: false, review: answer.review, reason: unchanged ? reason : "", kill, checked: Date.now(), message: [answer.message, status].filter(Boolean).join(" ") });
  if (answer.ask && unchanged) api.ask("Go on without a confirmed review?",
    "AMC will still record your reason with the release.", html`${btn("Open work again", { act: "open", val: answer.ask })}
      ${btn("Keep it stopped", { act: "amc-shut" })}`);
  void extra(api);
}

export const acts = { halt, open, again(_, __, api) { void refresh(api); void extra(api); },
  why(value, _, api) {
    const input = document.getElementById("why");
    input.value = value;
    input.focus();
    api.say(value);
  },
  async resume(id, form, api) {
    const p = projects(api.state).find(item => item.projectId === id);
    if (!can(api.state) || !p?.hold || !await stillHere(api)) return;
    try {
      await send(api, projectPath(p) + "/resume", { expectedHeadSeq: p.headSeq, clientRequestId: crypto.randomUUID(),
        reason: form.querySelector("textarea").value.trim() });
      api.draw({ message: "AMC recorded your request. Check the project." });
    } catch (e) { api.draw({ message: problem(e) }); }
    void extra(api);
  }
};
