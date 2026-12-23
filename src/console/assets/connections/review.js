import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { count, when } from "./facts.js";
import { info, lede } from "./parts.js";

export const canManage = s => Boolean(s.direct && s.can && !s.can.demo && !s.remote && !s.offline &&
  !s.me.thisComputer && s.me.userId !== "local-demo" && s.me.roles.includes("OWNER"));

const reasons = {
  REVIEW_CHANGED: "The review ended or the settings changed. Check the current settings and review them again.",
  UNTRUSTED: "AMC cannot check these settings. Ask the owner to repair them first.",
  HOOK_DRIFT: "These lines changed since AMC wrote them. Check the files before you continue.",
  LEGACY_HOOK: "This older setup has no backup. Stop watching before setting it up again.",
  UNSUPPORTED_MODE: "AMC can only watch this program here. Choose Only watch.",
  LAST_CHANNEL: "This is the last destination. Pause it instead.",
  LOCKED: "AMC is locked. Unlock it with your passphrase and review the change again.",
  SLOW_DOWN: "There are too many requests. Wait a few minutes before trying again.",
  WRITE_INCOMPLETE: "Only part of the change may be saved. Look again before trying anything else.",
  A4_LOCAL_OWNER_ONLY: "Only the owner can do this on the computer running AMC. Open AMC there and sign in as the owner.",
  AGENT_MODE: "AMC is running for agents. Open it in owner mode.",
  A4_PREVIEW_DISABLED: "Connection changes are switched off. Ask the owner to turn them on.",
  DELIVERY_STATUS_UNAVAILABLE: "AMC could not check message delivery. Open Approvals and ask the owner to check the destinations and waiting messages.",
  INPUT_INVALID: "AMC could not use these details. Check the name, folder or Teams address and try again.",
  NOT_FOUND: "AMC cannot find this connection. Look again to see the current list."
};
export const refusal = code => Object.hasOwn(reasons,code) ? reasons[code] :
  "AMC could not confirm what happened. Check the current settings before trying again.";

export function ends(value) {
  if (!value) return "";
  const date = new Date(value);
  const day = date.toLocaleDateString("en-GB",{weekday:"long"});
  return `Watching ends on ${day}, ${date.toLocaleDateString("en-GB",{day:"numeric",month:"long"})}.`;
}

export function watchRecord(h,s,now) {
  const event = h?.evidence?.lastEvent;
  if (h?.status !== "observed" || !event || event.eventId === s.previous || !Number.isFinite(Date.parse(event.observedAt)) || Date.parse(event.observedAt) < s.started) return "";
  return `First record at ${when(event.observedAt, now)}.`;
}

export const waiting = "Nothing has arrived yet. Ask the program something in that folder.";
export const testResult = value => ({
  accepted:"Teams accepted the test. Look for it there.", queued:"The test is waiting. AMC will try again.",
  failed:"The test failed. Check the Teams workflow.", unknown:"AMC cannot confirm delivery. Check Teams before trying again."
})[value] ?? "";

export function notice(answer) {
  if (answer.manualRepair) return "AMC cancelled the pass and kept your changed files. Check them by hand.";
  if (answer.installed === false) return "AMC stopped watching this program.";
  if (answer.installed) return ends(answer.expiresAt) + " " + waiting;
  if (answer.recovered) return (answer.saved ? "AMC finished the earlier save." : "AMC restored the earlier settings.") + " Review your change again.";
  if (answer.removed) return `AMC removed ${answer.id}.`;
  if (!answer.enabled) return `AMC paused ${answer.id}. To reconnect, use a new name and address.`;
  return `AMC saved ${answer.id}. ${testResult(answer.test)}`.trim();
}

const labels = { install:"Start watching", renew:"Renew for seven days", mode:"Change how AMC watches", remove:"Stop watching",
  add:"Save this channel", event:"Save this choice", disable:"Pause this channel", recover:"Finish the earlier save" };

export function timeLeft(end, now) {
  const n = Math.ceil((end - now) / 60000);
  return n <= 0 ? "This look has ended." : `This look ends in ${n} minute${n === 1 ? "" : "s"}.`;
}

function operation(file) {
  if (file.operation === "keep") return "Kept";
  if (file.operation === "remove") return "Taken out";
  if (file.operation === "create" || (file.operation === "write" && !file.beforeSha256)) return "New";
  return "Changed";
}

function fileRow(file, pro) {
  const name = file.path.split(/[\\/]/).pop();
  return html`<details ${pro && "open"} class="l-file">
    <summary><span class="soft">${operation(file)}</span><strong>${name}</strong><span><span>Show the file</span><span>Hide the file</span></span></summary>
    <code>${file.path}</code><pre tabindex="0" aria-label="${file.path}">${file.diff}</pre>
  </details>`;
}

function watchTitle(r) {
  const separator = r.programDir.includes("/") ? "/" : "\\";
  const files = r.files.filter(f => f.path.startsWith(r.programDir + separator) && operation(f) !== "Kept");
  if (!files.length) return "AMC keeps the files in this folder.";
  const kinds = new Set(files.map(operation));
  const verb = kinds.size > 1 ? "changes" : ({"Taken out":"takes out",New:"adds",Changed:"changes"})[operation(files[0])];
  const prep = verb === "adds" ? "to" : verb === "takes out" ? "from" : "in";
  return `AMC ${verb} ${count(files.length,"file").toLowerCase()} ${prep} this folder.`;
}

function watchSummary(r) {
  const name = r.provider === "codex" ? "Codex" : "Claude Code";
  const at = Math.max(r.programDir.lastIndexOf("/"),r.programDir.lastIndexOf("\\")) + 1;
  const folder = html`<bdi><span class="soft">${r.programDir.slice(0,at)}</span><strong>${r.programDir.slice(at)}</strong></bdi>`;
  const sentence = r.op === "remove" ? `AMC stops watching ${name}. It keeps earlier records.` :
    r.mode === "control" ? `AMC checks each tool before ${name} uses it. If AMC stops, ${name} refuses actions.` :
    `${name} then tells AMC each time it uses a tool. It can keep working if AMC stops.`;
  return html`<div data-result>${lede(watchTitle(r),"",sentence)}</div>
    ${info([["Folder",folder],["Agent",r.agentId],r.expiresAt && ["Until",when(r.expiresAt,0,true)],
      ["Mode",r.mode === "control" ? "Watch and refuse" : "Only watch"],["AMC folder",r.workspace]])}`;
}

export function reviewPage(s) {
  const r = s.review, watch = s.reviewKind === "watch";
  const label = !watch && r.op === "remove" ? "Remove this channel" : labels[r.op];
  const expired = s.expired || r.expiresTs <= s.now;
  return html`<section class="paper l-review" data-lamp="1">
    ${watch ? watchSummary(r) : html`<div data-result>${lede(r.op === "recover" ? "An earlier save stopped." : "What will change?")}</div>
      <h2>Microsoft Teams · ${r.id}</h2>${s.host && r.op === "add" && html`<p>${s.host}</p>`}
      ${s.choice && ["add","event"].includes(r.op) && html`<p>${s.choice}</p>`}
      ${r.test && html`<p>AMC will send a test message when you save.</p>`}`}
    <div class="l-files">${r.files.map(file => fileRow(file,s.pro))}</div>
    ${r.warnings.map(word => word.startsWith("amc ") ? cmd(word,"Check the files") : html`<p class="l-warning">${word}</p>`)}
    ${watch && r.command && html`<p class="pro">Paste this in the terminal, in the folder where the program works.</p>${cmd(r.command,"In the program folder")}`}
    ${expired && html`<p role="alert">${refusal("REVIEW_CHANGED")}</p>`}
    <div class="actions l-confirm">${!expired && btn(label,{act:"applyReview",val:r.reviewId,go:true})}
      ${btn(expired ? "Look again" : "Go back",{act:"dismissReview",go:expired})}
      <span role="timer">${timeLeft(r.expiresTs,s.now)}</span></div>
  </section>`;
}

export function problem(s) {
  const detail = s.drift;
  return html`<section class="l-result" role="alert" data-result><p>${refusal(s.failure)}</p>
    ${detail && html`${table(["File","Expected","Now"],detail.differences.map(d=>[d.path,d.expected ?? "Missing",d.actual ?? "Missing"]))}
      <p>This command checks the files. It leaves your edits in place.</p>
      ${cmd(detail.repair,"Check the changed files")}${btn("Copy the repair command",{act:"amc-copy",val:detail.repair})}`}
    ${btn("Look again",{act:"lookAgain"})}
    ${s.failure === "WRITE_INCOMPLETE" && s.recoverId && canManage(s) && btn("Check for an unfinished save",{act:"recover"})}
    ${s.failure === "DELIVERY_STATUS_UNAVAILABLE" && btn("Open Approvals",{to:"./approvals"})}</section>`;
}
