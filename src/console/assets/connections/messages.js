import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { add, choices, events, names, privateAddress } from "./addChannel.js";
import { when } from "./facts.js";
import { back, lede, open, plug } from "./parts.js";
import { canManage } from "./review.js";

export function channels(s) {
  if (!s.status?.signature?.valid) return [];
  const { channels: list, recentDeliveries } = s.status.status;
  return list.map(c => {
    const last = c.lastDeliveredTs ?? recentDeliveries?.find(d => d.channelId === c.id && d.delivered)?.ts;
    return { ...c, channelId: c.id, id: "channel:" + c.id, kind: "channel", name: names[c.type] || c.id,
      icon: "bell", stop: !c.enabled, text: c.id, fig: c.example ? "Example. Not sent." : [c.enabled ? "On" : "Off", last && `Last message ${when(last,s.now)}`].filter(Boolean).join(" · ") };
  });
}

export function delivery(c, answer, now) {
  const id = c.channelId;
  if (answer.dispatched?.some(d => d.channelId === id)) return `AMC sent a test message at ${when(now,now)}. Look for it in ${c.name}.`;
  const queued = answer.queued?.find(d => d.channelId === id);
  if (queued) return `It could not be delivered now. AMC tries again at ${when(queued.nextAttemptTs,now)}.`;
  const reason = answer.skipped?.find(item => item.startsWith(id + ":"))?.slice(id.length+1);
  if (!reason) return "AMC sent nothing. It does not know this place any more.";
  if (/timeout|status-missing|finalization/i.test(reason)) return `AMC cannot confirm delivery. Look in ${c.name} before trying again.`;
  if (reason === "disabled") return "This place is switched off.";
  if (reason === "unsupported-event") return "This place cannot show a test message.";
  if (reason === "owner-mode-required") return "AMC runs in a mode that sends nothing.";
  if (reason === "dispatch-artifacts-missing") return "AMC could not write down the result. Check the destination before trying again.";
  if (reason.startsWith("missing-")) return "AMC cannot find the web address in its key store. An owner has to save it again.";
  return "AMC could not send it. Check the address and try again.";
}

export const canSend = (s,c) => canManage(s) && c.enabled && !c.example && Boolean(c.channelId);
const test = (c,go) => btn("Send a test message", { act:"message", val:c.id, go });
const overview = go => btn("Messages to people", { to:"./integrations?view=messages", go });

function routes(s,c) {
  const old = ["webhook","slack_webhook"].includes(c.type);
  const edit = canManage(s) && privateAddress(c.type);
  const rows = [...new Set([...Object.keys(events), ...c.routedEvents])].map(key => {
    const unavailable = old ? /^(GUARD_DENIED|INCIDENT_|PROJECT_WAITING|AGENT_QUIET|WORKSPACE_STOPPED|QUESTION_WAITING|SCHEDULE_ENDED|TEST_FAILED)/.test(key) : !Object.hasOwn(events,key);
    const on = c.enabled && c.routedEvents.includes(key);
    const label = Object.hasOwn(events,key) ? events[key] : key;
    return [key, label, unavailable ? "Not available" : edit && c.enabled ?
      html`<button class="l-sw" type="button" role="switch" aria-label="${label} for ${c.channelId}" aria-checked="${String(on)}"
        data-act="channel" data-val="${key}"><i></i>${on ? "On" : "Off"}</button>` : on ? "On" : "Off"];
  });
  return html`<section class="block" data-channel="${c.id}"><h2>What goes to ${c.name} · ${c.channelId}</h2>
    <p>${old ? "This address gets the whole event, including details." :
      "A message can take a minute. People decide in AMC. A place hears about a stop when AMC may send again."}</p>
    ${edit && c.enabled && html`<p>Select a switch to review that change before saving.</p>`}
    ${choices(rows)}
    ${edit && html`<p>Pausing or removing a channel cancels waiting messages. To reconnect, use a new name and address.</p>
      <div class="actions">${c.enabled && btn("Pause this channel",{act:"channel",val:"disable"})}
        ${btn("Remove this channel",{act:"channel",val:"remove"})}</div>`}
    ${!edit && !old && !privateAddress(c.type) && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(c.channelId) &&
      cmd("amc integrations remove " + c.channelId,"Remove this destination in Terminal")}
    ${old && html`<p class="pro">To switch it off, an owner sets <code>enabled: false</code> in .amc/integrations.yaml and runs <code>amc integrations sign</code>.</p>`}
  </section>`;
}

export function channelDetails(s,c) {
  return { title: c.name + ".", text: `${c.channelId} · ${c.fig}`,
    primary: canSend(s,c) ? test(c,true) : overview(true),
    lines: plug({ name: "Your requests", icon: "approvals", text: "Open in AMC", to: "./approvals" }),
    more: html`${canSend(s,c) && overview(false)}${routes(s,c)}${add(s,false)}` };
}

function queue({ status: { status, signature }, now }) {
  const q = status.queueStats;
  return html`<div class="block pro"><h2>Message delivery</h2>
    <p>${signature.valid ? "The signature matches." : signature.reason === "integrations config missing" ? "Not set up." : "Check the signature."}</p>
    ${q && table(["Waiting","Delivered","Undelivered","Oldest waiting","Newest undelivered"], [[q.pending, q.delivered, q.deadLetter,
      q.oldestPendingTs ? when(q.oldestPendingTs,now) : "—", q.newestDeadLetterTs ? when(q.newestDeadLetterTs,now) : "—"]])}
    ${table(["Destination","Event","Time","Result"], [...status.recentDeliveries ?? [], ...status.unresolvedDeadLetters ?? [],
      ...status.queueDeadLetters ?? []].map(d => [d.channelId, d.eventName, when(d.ts ?? d.createdTs,now), d.delivered ? "Delivered" : "Undelivered"]))}</div>`;
}

export function messages(s, { channels: list }) {
  const chosen = list.find(c => canSend(s,c));
  return html`${back}<div class="l-tale"><div class="l-words">${lede("AMC can tell you in Slack, in Teams or at a web address.", "",
    "An owner opens a place. Then each person chooses the news about their own work.")}
    ${list.map(c => html`<div class="actions">${btn(`${c.name} · ${c.channelId} · ${c.fig}`,{to:open(c.id)})}
      ${canSend(s,c) && test(c,c===chosen)}</div>`)}
    <div class="actions">${btn("Choose my own news",{to:"./settings#messages.outside",go:!canManage(s)})}${btn("Open Approvals",{to:"./approvals"})}</div></div>
    <div class="l-scene"><div class="paper l-msg" data-lamp="1"><p>Example. Not sent.</p>
    <h2>AMC approval requested</h2><p>Time · Agent · Request · Status</p><p>Open AMC</p></div></div></div>
    ${list.map(c=>routes(s,c))}
    ${add(s,!chosen)}
    ${cmd("amc integrations verify","Check the signed list")}
    ${cmd("amc integrations test --channel teams --dry-run", "Preview a test for the destination named teams")}
    ${s.status && queue(s)}`;
}
