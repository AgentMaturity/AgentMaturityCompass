// The way to live work: three platforms, two gates, and one next step. Ready is the quarter "Go live". The test place
// is reached when a person has written down a start there. Live is only what the project itself names as deployed.
// The pack, the keys and the receipts are the Release card of a4Activate.js. It stands below, with every check it has.
import { safetyWords, TEST_SCOPE } from "../a4Plain.js";
import { chatWith, worksHere } from "../home/facts.js";
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn, face } from "../look/kit.js";
import { chatRole } from "../self/facts.js";
import { inBox } from "./box.js";
import { originOf } from "./chatBrief.js";
import { backTo, lead } from "./briefView.js";
import { serverBox } from "./needs.js";
import { codesOf, day, headline, openGate } from "./planWords.js";

const list = (value) => (Array.isArray(value) ? value : []);
const done = (readiness, id) => ["READY", "COMPLETE"].includes(list(readiness?.items).find((item) => item.id === id)?.status);
let note = "";

/** 0: not at Go live yet. 1: ready. 2: runs in the test place. 3: live. */
export function reached({ project, readiness, stage }) {
  if (project.deployedReleaseId) return 3;
  if (project.stage !== "activate") return 0;
  return stage === "activate" && done(readiness, "deployment.receipt") ? 2 : 1;
}
const serverHere = ({ options, readiness }) => options?.workspace?.start?.deployFromHere === true
  || list(readiness?.items).some((item) => item.id === "deployment.same_host" && ["READY", "COMPLETE"].includes(item.status));

/** The second request of the release: not asked, open, agreed or closed. */
const second = (readiness) => codesOf(readiness, "release_effect").find((code) => code.startsWith("APPROVAL_STATUS:"))?.slice(16) ?? null;
const HOW = "They say yes a second time, for the pack. That request stays open for a short time only, so tell them first.";

const testHours = ({ stageRevision }) => {
  const hours = stageRevision?.spec?.proposal?.leases?.staging?.ttlHours;
  return Number.isFinite(hours) ? ` The key works for ${hours} hours.` : "";
};
/** [quiet line, loud line, one sentence] for the place where the agent stands now. */
export function releaseWords(ctx, move) {
  const { project, readiness } = ctx, name = project.name ?? "This agent", at = reached(ctx), gate = openGate(ctx);
  if (at === 3 && project.step !== "reviewed") return [`${name} is live.`, "Its records go on here.", "Only what a person has written down says so. AMC never starts anything itself."];
  if (!serverHere(ctx)) return worksHere(project) ? [`${name} works here.`, "Live work needs a server.", "Give it something to do in Chat. To work without you, it needs a server where AMC runs."]
    : ["Job, Setup and Rules work here.", "Live work needs a server.", "A live agent runs on the computer where AMC itself runs, and that must be a server. A person starts it there."];
  if (ctx.stage !== project.stage || project.hold) return [...headline(ctx, move), ""];
  if (project.step === "proposed" && gate?.status === "QUORUM_MET") {
    if (second(readiness) === "PENDING") return ["The second question is open.", "They must say yes again.", HOW];
    if (second(readiness) === "QUORUM_MET") return ["They said yes again.", "AMC can pack it.", `AMC looks for passwords in the pack, seals it, and shows a test key once.${testHours(ctx)}`];
    return ["They said yes to the plan.", "Now it needs their yes again.", `An owner asks a second time. ${HOW}`];
  }
  if (project.step === "built") return at === 2 ? ["It runs in the test place.", "Look at it yourself, then ask.", "A person wrote down that it started there. AMC cannot see which version runs."]
    : ["The pack is ready.", "Someone starts it on your server.", "AMC does not do this step. The person at the server follows the steps that come with the pack."];
  if (project.step === "reviewed" && gate?.status === "QUORUM_MET") return ["Everybody signed off.", "Now make it live.", "This press makes the live key and shows it once. The agent is live only when a person writes down that it runs."];
  if (project.step === "completion_approved") return ["The live key is made.", "Write down when it runs for real.", "Only then does AMC call it live."];
  return [...headline(ctx, move), ""];
}

/* ---- the picture ---- */

const RR = html`<rect x="-88" y="-88" width="176" height="176" rx="36"/>`;
/** A place an agent can stand on. Solid: it was there. Frosted and dashed: not yet. */
const slab = (solid) => html`<svg class="m-slab${solid && " on"}" viewBox="0 0 340 232" aria-hidden="true">${solid && html`<g transform="translate(0 26)"><g transform="matrix(.866 .5 -.866 .5 170 104)" class="m-side">${RR}</g></g>
  <path class="m-side" d="M39 116v14q8 14 26 24l80 46q25 14 50 0l80-46q18-10 26-24v-14Z"/>`}<g transform="matrix(.866 .5 -.866 .5 170 104)" class="m-face">${RR}</g></svg>`;
const needle = html`<svg class="m-needle" viewBox="0 0 24 24" width="72" height="72" aria-hidden="true"><path d="M12 2 4 21l8-4.6Z"/><path d="M12 2l8 19-8-4.6Z"/></svg>`;
const place = (index, at, [title, text], name) => html`<li class="m-place${index < at && " on"}"${index === at - 1 && html` aria-current="step"`}>${slab(index < at)}${index === Math.min(at, 2) && at < 3 && needle}${index === at - 1 && html`<span class="m-here" aria-hidden="true" dir="auto">${name}</span>`}
  <div><h2>${title}${index < at && html`<span class="sr">, reached</span>`}</h2><p>${text}</p></div></li>`;
function door(open, people, text) {
  return html`<li class="m-door${open && " open"}"><svg viewBox="0 0 96 150" width="96" height="150" aria-hidden="true"><path class="m-frame" d="M4 148V30Q4 4 48 4t44 26v118"/><path class="m-leaf" d="${open ? "M12 146V34L34 44v92Z" : "M12 146V32Q14 12 48 12t36 20v114Z"}"/></svg>
    <span class="m-faces">${people.map((name) => html`<span class="m-yes on">${face(name, 34)}<span class="sr">${name} said yes</span></span>`)}</span><p>${text}</p></li>`;
}
/** Only people who have already voted yes appear at a door. */
function people(ctx, kind) {
  const gate = list(ctx.gates).filter((row) => row.gate === kind && row.stage === "activate").at(-1);
  const voted = list(gate?.decisions).filter((vote) => String(vote.decision).startsWith("APPROVE")).map((vote) => vote.username).filter(Boolean);
  return { gate, faces: voted.slice(0, 3), agreed: ["QUORUM_MET", "CONSUMED"].includes(gate?.status) };
}
function way(ctx, at) {
  const name = ctx.project.name ?? "This agent";
  const target = ctx.stageRevision?.spec?.proposal?.deploymentTarget?.destinationRef, keys = ctx.stageRevision?.spec?.proposal?.leases?.production?.ttlHours;
  const first = people(ctx, "direction"), last = people(ctx, "completion"), packed = ctx.project.stage === "activate" && ["built", "reviewed", "completion_approved"].includes(ctx.project.step);
  return html`<ol class="m-way" data-lamp aria-label="The way to live work">${place(0, at, ["Ready", at ? "Job, Setup and Rules are done" : "After Job, Setup and Rules"], name)}
    ${door(packed, first.faces, packed ? "The plan had its yes, twice." : first.agreed ? "The plan has its yes. The pack needs one too." : "Other people say yes to the plan, then to the pack.")}
    ${place(1, at, ["Test place", target ? `On ${target}, with a test key` : "On your server, with a test key"], name)}
    ${door(at === 3 || ctx.project.step === "completion_approved" && at > 1, last.faces, last.agreed ? "The result is signed off." : last.gate?.expiresTs && last.gate.status === "PENDING" ? `The request to sign off ends on ${day(last.gate.expiresTs)}.` : "Other people look at the result and sign off.")}
    ${place(2, at, ["Live", Number.isFinite(keys) ? `For real work, ${Math.round(keys / 24)} days at a time` : "For real work"], name)}</ol>`;
}

/* ---- what it gets, and who answers for it ---- */

const facts = (title, rows) => rows.length > 0 && html`<div><h2>${title}</h2><dl>${rows.map(([label, value]) => html`<dt>${label}</dt><dd dir="auto">${value}</dd>`)}</dl></div>`;
export function releaseFacts(spec) {
  const plan = spec?.proposal, live = plan?.leases?.production;
  if (!plan) return "";
  const gets = [["AI", list(live?.modelAllowlist).join(", ")], ["At most", live?.caps?.requestsPerMinute && `${live.caps.requestsPerMinute} AI requests a minute`],
    ["Live key", live?.ttlHours && `${Math.round(live.ttlHours / 24)} days, then a new one`]].filter(([, value]) => value);
  const who = [["Owner", plan.ownership?.releaseOwner], ["To call", plan.ownership?.onCall], ["To undo it", plan.rollbackPlan?.releaseId ? "Take its key away, or go back to the version before. Going back needs a yes from other people." : "Take its key away. No earlier version ran for real."]].filter(([, value]) => value);
  return html`<section class="m-facts">${facts("What it gets", gets)}${facts("Who answers for it", who)}</section>`;
}

const CARD = "[data-card=release]", RECORDS = `${CARD} [data-a4-action=load-views]`, FORM = "[data-card=deploy]";
/** One step of the release in plain words. Its press works a control of the Release card below, where a key appears once. */
const panel = (title, text, label, target, press = true, more = "") => html`<h2 id="a4StartTitle" tabindex="-1">${title}</h2><p class="a4-now">${text}</p>
  <div class="actions"><button type="button" class="btn go a4-primary" data-a4-go="${target}"${press && html` data-a4-press`}${more}><span>${label}</span></button></div>`;
const wait = (title, text, slot) => html`<h2 id="a4StartTitle" tabindex="-1">${title}</h2><p class="a4-now">${text}</p><div class="actions">${slot("buttons")}</div>`;

/** The second question to the same people: ask, answer, wait, pack. */
function packing({ readiness, allowed }, { move }, slot, votePlace) {
  const status = second(readiness);
  if (status === "QUORUM_MET") return allowed?.release?.allowed === true
    ? panel("Pack it for the test place", "The test key appears once, in the form below. Copy it for the person at the server.", "Pack it", `${CARD} [data-a4-action=release]`)
    : wait("An owner packs it next", "You do not have to do anything.", slot);
  if (status === "PENDING") return move.act?.focus?.includes("release-reason")
    ? html`<h2 id="a4StartTitle" tabindex="-1">Say yes a second time</h2><p class="a4-now">Your first yes was for the plan. This one is for the pack.</p>${slot("people")}${votePlace(move.act.focus)}`
    : wait("They decide once more", "Their first yes was for the plan and does not count here. Send them this page.", slot);
  const text = `Their first yes was for the plan. The pack needs its own.${status ? " The question before this one ended without enough answers." : ""}`;
  return allowed?.openEffect?.allowed === true ? panel("Ask them once more", text, "Ask them again", `${CARD} [data-a4-action=open-release]`)
    : wait("An owner asks once more", text, slot);
}
/** null: the plan's own words are good enough, or the server names something that must happen first. */
function releaseStep(ctx, pieces, at, slot, votePlace) {
  const { project, stage, readiness, allowed } = ctx, agreed = openGate(ctx)?.status === "QUORUM_MET";
  if (stage !== "activate" || project.hold || codesOf(readiness, "release_effect").includes("ASSURANCE_REQUIRED")) return null;
  if (at === 3 && project.step === "completion_approved") return html`<h2 id="a4StartTitle" tabindex="-1">It runs for real</h2>
    <p class="a4-now">A person wrote down when it started. AMC cannot see which version runs.${!chatRole(ctx.me) && " In Chat you talk to it here, with its rules."}</p>
    <div class="actions">${!chatRole(ctx.me) && btn("Talk to it", { to: chatWith(project.agentId), go: true, icon: "chat" })}
      <button type="button" class="btn a4-primary" data-a4-go="${RECORDS}" data-a4-press><span>See its records</span></button></div>`;
  if (project.step === "completion_approved" || project.step === "built" && at === 1) {
    const live = project.step === "completion_approved";
    return panel(live ? "Does it run for real?" : "Has it started in the test place?", `${live ? "The person at the server puts the live key in place and starts it."
      : "The person at the server unpacks it, puts the test key in place and starts it."} Then write that down here, with your name. AMC does not look by itself.`, "Write down that it started", RECORDS, true, html` data-act="m-receipt" data-a4-also="${FORM}"`);
  }
  if (project.step === "proposed" && agreed) return packing(ctx, pieces, slot, votePlace);
  if (project.step === "reviewed" && agreed && allowed?.progress?.allowed === true) return panel("Make the live key",
    "The live key appears once, in the form below. Give it to the person at the server.", "Make it live", `${CARD} [data-a4-action=complete-activate]`);
  return null;
}

const chatNow = (ctx) => html`<section class="pane m-q a4-step-panel" data-state="act" aria-label="What to do now"><h2 id="a4StartTitle" tabindex="-1">Give it something to do</h2>
  <p class="a4-now">It knows its job and what it must never do. You ask in Chat, and AMC records what it answers and does.</p>
  <div class="actions">${btn("Open a chat with it", { to: chatWith(ctx.project.agentId), go: true, icon: "chat" })}</div>
  <p class="a4-now">Real work without you needs a server. An agent cannot move there yet: you make it once more, with the same answers.</p>
  <div class="actions">${btn("Read the steps", { act: "m-steps", quiet: true })}${btn("Copy the steps for your server person", { act: "m-server", quiet: true })}</div></section>`;
const cannot = (ctx) => worksHere(ctx.project) ? chatNow(ctx) : html`<section class="pane m-q a4-step-panel" data-state="stop" aria-label="What to do now"><h2 id="a4StartTitle" tabindex="-1">Stopped here</h2>
  <p class="a4-now">An agent cannot move to another computer yet. Your answers here stay readable, and you make the agent once more on the server.</p>
  <div class="actions">${btn("Copy the steps for your server person", { act: "m-server", go: true })}${btn("Read the steps", { act: "m-steps", quiet: true })}</div>
  ${ctx.stage === ctx.project.stage && html`<p class="tiny">This part starts on the server. Nothing here can be sent for approval.</p>`}</section>`;

export function dressRelease(ctx, pieces, { quarters, proPart, step, slot, rulesOf, historyOf, votePlace, untold, number }) {
  const at = reached(ctx), here = serverHere(ctx) || at === 3, [quiet, loud, text] = releaseWords(ctx, pieces.move);
  note = ctx.options?.workspace?.start?.deployNote ?? pieces.move.how ?? "";
  return html`<div class="a4-start m-top" role="region" aria-labelledby="a4StartTitle">${backTo("./fleet", "Your agents")}
    <p class="m-where">${ico(here ? "check" : "stopped", 18)}<span>${here ? "This server can do all of it: the parts, the test place and real work." : "This computer can do Job, Setup and Rules. The test place and real work need a server."}</span></p>
    ${lead(quiet, loud, text)}${originOf(ctx)}<div class="m-bar">${quarters(ctx)}${number && html`<strong>${number}</strong>`}${slot("notices")}</div>
    <div class="m-live">${here || pieces.move.act?.href && !pieces.move.questions ? html`<section class="pane m-q a4-step-panel" data-state="${pieces.state}" aria-label="What to do now">${openGate(ctx)?.kind === "direction" && openGate(ctx)?.status === "QUORUM_MET" && rulesOf(ctx)}${releaseStep(ctx, pieces, at, slot, votePlace) ?? step(ctx, pieces)}</section>` : cannot(ctx)}${way(ctx, at)}</div>
    ${untold && html`<p class="m-where" role="status"><span>${untold}</span></p>`}
    <p class="m-where"><span>${safetyWords(ctx.project.safetyTest)} ${TEST_SCOPE}</span></p>
    ${releaseFacts(ctx.stageRevision?.spec)}${historyOf(ctx)}${proPart(ctx)}<div class="m-tools">${slot("tools")}</div></div>`;
}
/** The form for a start stands in the card under the records, and is there only once these are read. */
let toForm = false;
export function openForm() {
  const field = toForm && document.querySelector(`${FORM} [name="receipt-overlay"]`);
  if (!field) return;
  toForm = false;
  field.closest(".a4-form").scrollIntoView({ block: "center" });
  field.focus({ preventScroll: true });
}
export const releaseActs = {
  "m-receipt": () => { toForm = true; }, // a4.js reads the records at the same press, then draws
  "m-server": (_value, _button, api) => api.copy(`AMC should run on a server, so that our agent can go live.\n${note}`),
  "m-steps": (_value, _button, api) => inBox(api, "What a server needs", serverBox(note || null))
};
