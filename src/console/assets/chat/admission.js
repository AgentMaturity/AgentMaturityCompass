import { apiNativeRequest, getAdminToken, getCurrentUser } from "../api.js";
import { assertNativeTaskRequestSize, captureNativeSubmission, definiteNativeSubmissionRefusal,
  nativeSubmissionAcknowledged, nativeSubmissionScopeMatches } from "../nativeTaskSubmission.js";
import { startOptions } from "./send.js";
import { taskView } from "./poll.js";
import { chats, options, read } from "./server.js";
import { agent } from "./taskAddress.js";
import { tellWindows } from "./windows.js";
import { html } from "../look/html.js";

const scope = () => ({ workspaceScope: location.pathname, agentId: agent(), adminToken: getAdminToken(),
  csrfToken: getCurrentUser()?.nativeCsrfToken });
const base = "/api/v1/native-tasks";

export function capture(sent, ai, task) {
  const body = task ? { expectedRevision: task.revision, clientRequestId: sent.id, ...(sent.way && { way: sent.way }), ...(sent.wayBefore && { wayBefore: sent.wayBefore }), ...(sent.byItself && { byItself: true }), ...sent.body }
    : { agentId: agent(), provider: ai.provider, ...(ai.model && { model: ai.model }), clientRequestId: sent.id,
      ...startOptions(sent), ...sent.body };
  assertNativeTaskRequestSize(body);
  const url = task ? `${base}/${task.taskId}/turn?agentId=${encodeURIComponent(agent())}` : base;
  return captureNativeSubmission({ url, body, ...scope(), taskId: task?.taskId || null, draftPrompt: sent.text, attachments: sent.files });
}

export async function admit(api, sent, submission, retry = false) {
  if (!nativeSubmissionScopeMatches(submission, scope())) throw new Error("Your sign-in changed. Check the original chat.");
  try {
    const view = taskView(await apiNativeRequest(submission.url, { method: "POST", body: submission.body,
      nativeCsrfToken: submission.csrfToken, signal: AbortSignal.timeout(120000) }));
    if (!nativeSubmissionAcknowledged(submission, view, true)) throw new Error("This answer belongs to another message.");
    tellWindows();
    return view;
  } catch (error) {
    // AMC looks for the earlier request first, and for a pause of the chat after that. So with this refusal AMC does not have the message.
    if (definiteNativeSubmissionRefusal(error, retry) || error?.code === "NATIVE_CHAT_PAUSED") throw error;
    if (api.state.sent?.id === sent.id) api.draw({ pending: submission, wish: null, checking: false, retryReady: false,
      notice: "Submission outcome unknown. Refresh status to see whether AMC took it.", admissionError: error.message });
    return null;
  }
}

export async function reconcile(api) {
  const { pending: p } = api.state;
  if (!p || api.state.checking) return;
  api.draw({ checking: true, retryReady: false, admissionError: "" });
  try {
    await options();
    if (!nativeSubmissionScopeMatches(p, scope())) throw new Error("Return to the original sign-in.");
    const list = p.taskId ? [(await read(p.taskId)).task] : await chats(true);
    if (api.state.pending !== p) return;
    const found = list.find(t => nativeSubmissionAcknowledged(p, t));
    if (found) return found;
    if (p.taskId && list[0]?.revision !== p.body.expectedRevision)
      throw new Error("Another window changed the chat. Check the record. AMC will not send the message again.");
    api.draw({ checking: false, retryReady: true, notice: "AMC could not confirm delivery. Retry sends only the original message." });
  } catch (error) {
    if (api.state.pending === p) api.draw({ checking: false, admissionError: error.message });
  }
}

export const retryBox = ({ pending, checking, retryReady, admissionError }) => pending && html`<div class="c-work">
  ${admissionError && html`<p id="nativeTaskError" role="alert">${admissionError}</p>`}
  <button class="btn" id="nativeTaskRefresh" data-act="reconcile"${checking && html` disabled`}>Refresh status</button>
  <button class="btn" id="nativeTaskRetry" data-act="retry-original"${(!retryReady || checking) && html` disabled`}>
    Retry original submission</button></div>`;
