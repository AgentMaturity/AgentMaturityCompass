// The form for a place that gets messages, and the words for what may go there.
import { html } from "../look/html.js";
import { btn, seg } from "../look/kit.js";
import { table } from "../look/parts/table.js";
import { canManage } from "./review.js";

export const names = { teams: "Microsoft Teams", slack: "Slack", web: "Web address", slack_webhook: "Slack", jira: "Jira", splunk_hec: "Splunk",
  servicenow: "ServiceNow", webhook: "Web address", https_json: "Web address" };

/** News about the work of one person. It goes out only for somebody who chose it (messages.outside in the settings). */
export const ownNews = {
  ANSWER_READY: "An answer is ready",
  QUESTION_WAITING: "A question waits for that person",
  SCHEDULE_ENDED: "Work by plan ended",
  TEST_FAILED: "A test by plan did not pass"
};
export const events = {
  APPROVAL_REQUEST_CREATED: "An agent waits for a yes",
  PROJECT_WAITING: "A plan or new rules wait for you",
  WORKSPACE_STOPPED: "Somebody stops every agent",
  AGENT_QUIET: "An agent gives no contact",
  ...ownNews,
  APPROVAL_DECISION_RECORDED: "Somebody answered a request", APPROVAL_QUORUM_MET: "Enough people agreed",
  APPROVAL_DENIED: "Somebody refused a request", APPROVAL_CANCELLED: "Somebody took a request back",
  APPROVAL_CONSUMED: "The program used the approval",
  APPROVAL_EXPIRED: "Somebody opens a request after it ends",
  GUARD_DENIED: "AMC refused an action of an agent it runs",
  VERIFICATION_FAILED: "A check failed", PASSPORT_VERIFICATION_FAILED: "A passport check failed",
  UPDATE_POLICY_REFUSED: "The rules refused an update",
  INCIDENT_CREATED: "A report opens", INCIDENT_CLOSED: "A report closes"
};
const FIRST = 4;
const mainEvents = Object.keys(events).slice(0, FIRST);

/** @param {[string, unknown, unknown][]} rows the event, its words, and what stands beside them */
export function choices(rows) {
  const headings = ["What happened", "Message"], own = rows.filter(([key]) => Object.hasOwn(ownNews, key)), rest = rows.filter((row) => !own.includes(row));
  const list = (some) => table(headings, some.map(([, words, value]) => [words, value]));
  return html`${list(rest.slice(0, FIRST))}
    <h3>News for one person</h3>
    <p>AMC sends these only for people who chose them in Settings, under Sounds and messages. A message names the agent and the time, and no person and no words of a chat.</p>
    ${list(own)}
    <details><summary>More</summary>${list(rest.slice(FIRST))}</details>`;
}

const KINDS = {
  teams: { label: "Teams workflow address", say: "Copy the private address from your Teams workflow.", example: "Clinic", steps: [
    "In Teams, open the channel menu and choose Workflows.",
    "Choose the workflow that posts to a channel when it receives a webhook. Sign in and confirm the channel.",
    "Save the workflow. Copy its webhook address and paste it above. Keep it private."] },
  slack: { label: "Slack webhook address", say: "Copy the private address that Slack made for one channel. It begins with https://hooks.slack.com/services/.", example: "Team-Slack", steps: [
    "Open api.slack.com/apps, choose Create New App, and begin from nothing.",
    "Choose Incoming Webhooks, switch them on, and add one to a channel of your workspace.",
    "Copy the webhook address and paste it above. Keep it private."] },
  web: { label: "Web address", say: "AMC sends each message there as JSON. It must begin with https:// and be open to the internet. An address in your own network does not work.", example: "My-page", steps: [
    "Many services make such an address for you, often under the name webhook. Look in their settings.",
    "For Discord, make a webhook in the settings of the channel, copy its address and write /slack at its end.",
    "AMC sends the field text with one sentence, and beside it the event, the agent, the time and how it ended.",
    "Whoever has the address can send to it, so keep it private."] }
};
export const privateAddress = (type) => Object.hasOwn(KINDS, type);
const ownerNote = html`<p>Only the owner on the computer running AMC can change channels or send a test message.</p>`;

export function add(s, go) {
  if (!canManage(s)) return ownerNote;
  const kind = privateAddress(s.place) ? s.place : "teams", { label, say, example, steps } = KINDS[kind];
  const rows = Object.entries(events).map(([key, words]) => [key,
    html`<label for="event-${key}">${words}</label>`,
    html`<label class="l-sw"><input id="event-${key}" role="switch" type="checkbox" name="events" value="${key}" ${mainEvents.includes(key) && "checked"}>
      <i aria-hidden="true"></i></label>`]);
  return html`<form class="block pane l-teams" data-act="addChannel" data-place="${kind}" autocomplete="off">
    <h2>Add a place for messages</h2>
    ${seg("place", kind, Object.keys(KINDS).map((key) => [key, names[key]]), "Where the messages go")}
    <label for="teams-address">${label}</label>
    <div class="l-address"><input class="l-input" name="address" id="teams-address" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required maxlength="4096">
    ${btn("Show", { act: "showAddress" })}</div>
    <p>${say} AMC keeps it in the key store. Only the host appears in the review.</p>
    <details><summary>Where do I get this address?</summary><ol>${steps.map((step) => html`<li>${step}</li>`)}</ol></details>
    <label for="teams-name">Name for this place</label>
    <input class="l-input" name="channel" id="teams-name" required maxlength="64" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]*" placeholder="${example}">
    <fieldset><legend>What may AMC send there?</legend>${choices(rows)}</fieldset>
    <div class="actions"><label for="teams-test"><input id="teams-test" name="test" type="checkbox"> Send a test message now</label></div>
    <p>If selected, AMC sends the test only after you save.</p>
    <button type="submit" class="btn${go ? " go" : ""}">Show me what changes</button></form>`;
}
