import { actionErrors } from "../actionErrors.js";
import { apiGet, apiNativeRequest, apiPost } from "../api.js";
import { issue } from "../self/reads.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { demo } from "../home/facts.js";

export const enc = encodeURIComponent;
export const projectPath = p => "/api/v1/a4/projects/" + enc(p.projectId);
export const reports = "/api/v1/incidents";
export const recordPath = id => reports + "/" + enc(id);
export const reportLink = id => "./incident?id=" + enc(id);
export const post = (url, body) => apiPost(url, body, { signal: AbortSignal.timeout(15000), expectStatus: 201 });
export const send = (api, url, body) => apiNativeRequest(url, { method: "POST", body, nativeCsrfToken: api.me.nativeCsrfToken });
export async function get(url, timeout = 30000) {
  const body = await apiGet(url, { signal: AbortSignal.timeout(timeout) });
  if (!url.startsWith("/api/v1/")) return body;
  if (body?.ok !== true || !body.data) throw new Error("Unreadable answer");
  return body.data;
}

export function problem(e) {
  if (e?.status === 401) return "You are signed out. Sign in again.";
  if (e?.status === 429) return "AMC is busy. Try again in a moment.";
  if (e?.status === 403 && /origin|host|address/i.test(e.message)) return "Open AMC under its own address.";
  if (Object.hasOwn(actionErrors, e?.code)) return actionErrors[e.code];
  if (!e?.status || e.status >= 500) return "AMC did not answer clearly. Nobody knows yet if this counts. Look again.";
  return ({
    KILL_REASON_REQUIRED: "Give a short reason without private information.",
    KILL_NOT_SIGNED: "AMC could not sign this. Ask an owner to check the keys.",
    KILL_NOT_ACTIVE: "This stop changed. Check the remaining stops.",
    KILL_REPORT_MISMATCH: "The report does not match this stop. Open it again.",
    INCIDENT_ALREADY_CLOSED: "Somebody already closed the report.",
    A4_STALE_HEAD: "The project changed. Open it again.",
    A4_ON_HOLD: "This project is on hold. An owner can let it go on.",
    FREEZE_ACTIVE: "This agent is stopped. Open its work again first.",
    A4_REVIEW_CHANGED: "It changed while you were reading. Open it again.",
    SECRET_IN_INPUT: "Take keys and passwords out of your words.",
    A4_TRIAL_DRAFT: "New tests work only while the job is being written.",
    A4_LOCAL_OWNER_ONLY: "Only the owner who made it can try it on this computer."
  })[e.code] || issue(e);
}

export function entry(s, title) {
  const text = s.signedOut ? "You are signed out. Sign in again." : s.loading ? "One moment." : "";
  return text && html`<h1>${title}</h1><p>${text}</p>`;
}
export const role = (s, ...roles) => !demo(s.me) && !s.readOnly && !s.me?.thisComputer &&
  s.me?.roles?.some(r => roles.includes(r));
export const note = s => html`${s.readOnly && html`<p>AMC cannot make changes now. Ask an owner to check the list of people.</p>`}
  ${s.offline && html`<p>AMC did not answer. Start AMC again or end the agents’ own programs.</p>`}`;
export const again = () => btn("Look again", { act: "again", quiet: true });
export function requireWords(root) {
  for (const field of root.querySelectorAll("[data-needs]")) {
    const button = field.form.querySelector("button[type=submit]");
    field.oninput = () => { button.disabled = !field.value.trim(); };
    field.oninput();
  }
}
export const field = (id, label, max = 500) => html`<label for="${id}">${label}</label>
  <textarea id="${id}" name="${id}" maxlength="${max}" rows="3" required data-needs aria-describedby="${id}-hint"></textarea>
  <p id="${id}-hint" class="small soft">Enter text to continue. Keep private information out of the record.</p>`;
export const result = s => html`<p${s.message && html` data-result`}>${s.message}</p>`;
export const submit = (label, go = false) => html`<button class="btn${go ? " go" : ""}" type="submit">${label}</button>`;
