import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { when } from "./facts.js";
import { back, lede, open, plug } from "./parts.js";

const names = { teams: "Microsoft Teams", slack_webhook: "Slack", jira: "Jira", splunk_hec: "Splunk",
  servicenow: "ServiceNow", webhook: "Web address", https_json: "Web address" };

export function channels(s) {
  if (!s.status?.signature?.valid) return [];
  const { channels: list, recentDeliveries } = s.status.status;
  return list.map(c => {
    const last = c.lastDeliveredTs ?? recentDeliveries?.find(d => d.channelId === c.id && d.delivered)?.ts;
    return { ...c, channelId: c.id, id: "channel:" + c.id, kind: "channel", name: names[c.type] || c.id,
      icon: "bell", stop: !c.enabled, text: c.id, fig: !c.enabled ? "Off" : c.example ? "Example" : last ? `Last message ${when(last,s.now)}` : "On" };
  });
}

export function delivery(c, answer, now) {
  const id = c.channelId;
  if (answer.dispatched?.some(d => d.channelId === id)) return `AMC sent a test message at ${when(now,now)}. Look for it in ${c.name}.`;
  const queued = answer.queued?.find(d => d.channelId === id);
  if (queued) return `It could not be delivered now. AMC tries again at ${when(queued.nextAttemptTs,now)}.`;
  const reason = answer.skipped?.find(item => item.startsWith(id + ":"))?.slice(id.length+1);
  if (!reason) return "AMC sent nothing. It does not know this place any more.";
  if (reason === "disabled") return "This place is switched off.";
  if (reason === "unsupported-event") return "This place cannot show a test message.";
  if (reason === "owner-mode-required") return "AMC runs in a mode that sends nothing.";
  if (reason === "dispatch-artifacts-missing") return "AMC sent it, but could not write down that it did.";
  if (reason.startsWith("missing-")) return "AMC cannot find the web address in its key store. An owner has to save it again.";
  return "AMC could not send it. Check the address and try again.";
}

const events = {
  APPROVAL_REQUEST_CREATED: "A program asks for a tool, or somebody proposes a source",
  APPROVAL_DECISION_RECORDED: "Somebody answered a request", APPROVAL_QUORUM_MET: "Enough people agreed",
  APPROVAL_DENIED: "Somebody refused a request", APPROVAL_CANCELLED: "Somebody took a request back",
  APPROVAL_CONSUMED: "The program used the approval",
  APPROVAL_EXPIRED: "Somebody opens a request after it ends",
  GUARD_DENIED: "AMC refused an action of an agent it runs",
  VERIFICATION_FAILED: "A check failed", PASSPORT_VERIFICATION_FAILED: "A passport check failed",
  UPDATE_POLICY_REFUSED: "The rules refused an update", INTEGRATION_TEST: "A test message",
  INCIDENT_CREATED: "A report opens", INCIDENT_CLOSED: "A report closes", A4_GATE_OPENED: "A plan waits for a decision"
};
function routes(c) {
  const old = ["webhook","slack_webhook"].includes(c.type);
  const rows = [...new Set([...Object.keys(events), ...c.routedEvents])].map(key => {
    const unavailable = old ? /^(GUARD_DENIED|INCIDENT_)/.test(key) : key === "A4_GATE_OPENED" || !Object.hasOwn(events,key);
    return [events[key] ?? html`Another event <span class="pro">${key}</span>`,
      unavailable ? "Not available" : c.enabled && c.routedEvents.includes(key) ? "On" : "Off"];
  });
  return html`<section class="block"><h2>What goes to ${c.name} · ${c.channelId}</h2>
    <p>${old ? "This address gets the whole event, including details." :
      "A message can take a minute. People decide in AMC. A request can stay in AMC even when its answer goes out."}</p>
    ${table(["What happened","Message"], rows)}</section>`;
}

const canSend = (s,c) => c.enabled && !s.offline && s.can && !s.can.demo && !s.me.thisComputer && s.me.roles.some(r => ["OWNER","OPERATOR"].includes(r));
const test = c => btn("Send a test message", { act: "message", val: c.id, go: true });
const overview = go => btn("Messages to people", { to: "./integrations?view=messages", go });

export function channelDetails(s,c) {
  return { title: c.name + ".", text: `${c.channelId} · ${c.fig}. You decide in AMC.`,
    primary: canSend(s,c) ? test(c) : overview(true),
    lines: plug({ name: "Your requests", icon: "approvals", text: "Open in AMC", to: "./approvals" }),
    more: html`${canSend(s,c) && overview(false)}${routes(c)}
      ${!["webhook","slack_webhook"].includes(c.type) && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(c.channelId) &&
        html`<p>An owner can remove this destination. It stops future messages. AMC keeps previous records.</p>
        ${cmd("amc integrations remove " + c.channelId, "Remove this destination in Terminal")}`}
      <p>To switch it off, an owner sets <code>enabled: false</code> in .amc/integrations.yaml and runs <code>amc integrations sign</code>.</p>` };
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
  const chosen = list.find(c => canSend(s,c)), missing = s.status?.signature?.reason === "integrations config missing";
  return html`${back}<div class="l-tale"><div class="l-words">${lede("AMC can tell you in Microsoft Teams.", "",
    "Some requests stay in AMC. Open Approvals to see what waits for you.")}
    <div class="actions">${chosen ? html`<span>${chosen.name} · ${chosen.channelId}</span>${test(chosen)}` :
      btn("Open Approvals", { to: "./approvals", go: true })}</div>
    ${!s.me.roles.some(r => ["OWNER","OPERATOR"].includes(r)) && html`<p>Only an owner or operator can send a test message.</p>`}
    ${list.map(c => btn(`${c.name} · ${c.channelId} · ${c.fig}`, { to: open(c.id) }))}</div>
    <div class="l-scene"><div class="paper l-msg" data-lamp="1"><p>Microsoft Teams · Example · Not sent</p>
    <h2>AMC approval requested</h2><p>Event · Time (UTC) · Agent ID · Event ID · Record ID · SHA-256 · Action class · Status · Severity</p>
    <p>Open AMC</p></div></div></div>
    ${list.map(routes)}
    <section class="block"><h2>Set up messages</h2>
      ${missing && html`<p>First run <code>amc integrations init</code> in the workspace.</p>`}
      <p>Ask the person who set up AMC to follow <code>docs/CONNECTORS.md</code>. Save the Teams address in AMC’s key store.
      Keep its private path out of commands and logs. Open AMC needs an HTTPS address.</p>
      <p>For a destination called teams, replace both example hosts. The key store entry holds the origin and the full Teams address.</p>
      <pre>amc integrations add teams --type teams --url https://workflow.example.com --secret-ref vault:integrations/teams/credential --link-base-url https://amc.example.com</pre>
      <p>When changing the list, review the rules in <code>.amc/integrations.yaml</code> before signing.</p>
      ${cmd("amc integrations verify","Check the signed list")}
      ${cmd("amc integrations sign","Sign the reviewed list")}
      ${cmd("amc integrations test --channel teams --dry-run", "Preview a test for the destination named teams")}</section>
    ${s.status && queue(s)}`;
}
