// What earlier answers say: one line in a question, ideas for owners, and how the answers were given. It always comes
// after the page, because counting reads the whole month. A list that AMC cannot give leaves its part out.
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";

const PATH = "/api/v1/approvals/standing/earlier";

/** The line for a question that waits, or "". */
export const readEarlier = ({ request, status }) => status !== "PENDING" ? Promise.resolve("")
  : apiNativeRequest(`${PATH}?agentId=${encodeURIComponent(request.agentId)}&approvalRequestId=${encodeURIComponent(request.approvalRequestId)}`)
    .then(({ line }) => typeof line === "string" ? line : "").catch(() => "");

export const readTeaching = () => apiNativeRequest(PATH).catch(() => null);

export function ideasPart(teaching) {
  const { shown = [], others = 0, unread = 0 } = teaching?.ideas ?? {};
  if (!shown.length && !others) return "";
  return html`<section class="block d-ideas"><h2>Ideas for fewer questions</h2>
    ${shown.length > 0 && html`<p>These commands always got a yes in the last 30 days. “Yes, for this chat” saves the questions until a chat ends. “Always” makes a rule for every chat, and AMC shows it to you before you sign.</p>
      <ul>${shown.map(({ command, folder, words, mayRule }) => html`<li><code>${command}</code><p>${folder !== "." && `In ${folder}. `}${words}</p>
        ${mayRule && btn("Always, in this folder", { act: "rule-idea", val: command })}</li>`)}</ul>`}
    ${others > 0 && html`<p>${others} ${others === 1 ? "command" : "commands"} from the chats of other people always got a yes as well. AMC does not show their words here.</p>`}
    ${unread > 0 && html`<p>AMC left out ${unread} ${unread === 1 ? "question" : "questions"}, because the words are deleted or locked.</p>`}</section>`;
}

export function answersPart(teaching) {
  if (!teaching?.answers?.length) return "";
  return html`<section class="pro block"><div class="d-ideas"><h2>How answers were given</h2><p>The last 30 days, at most 500 questions.</p>
    <ul>${teaching.answers.map(({ who, words }) => html`<li><strong>${who ?? "You"}.</strong> ${words}</li>`)}</ul>
    ${teaching.partly && html`<p>AMC could not check every record, so some answers are missing.</p>`}</div></section>`;
}
