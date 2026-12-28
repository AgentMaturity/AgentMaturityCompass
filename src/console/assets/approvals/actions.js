import { aiRequest, clock } from "../home/facts.js";
import { apiPost, apiNativeRequest, getCurrentUser } from "../api.js";
import { bindSignButtons } from "../approvalSign.js";
import { changed, closed, outcome, remaining } from "./facts.js";
import { choices, factsFor } from "./decision.js";
import { readEarlier } from "./earlier.js";
import { data, get, one, project, readQueue } from "./read.js";
import { message } from "./refusals.js";
export { message };

const answers = { yes: "APPROVE_EXECUTE", dry: "APPROVE_SIMULATE", no: "DENY" };
const verbs = { yes: "approve", no: "deny", change: "request-changes" };
const labels = { yes: "You said yes.", no: "You said no.", change: "You asked for a change.", dry: "You chose a dry run only.",
  cancel: "You took the question back.", accept: "You accepted the note.", reject: "You refused the note." };

function draft(s, value) {
  try {
    const key = JSON.stringify(["amc-answer", location.pathname, s.me.userId, s.id, s.record?.requestBindingDigestSha256 || s.gate?.bindingDigest]);
    if (value === undefined) return sessionStorage.getItem(key) || "";
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch { return ""; }
}

export function submission(s, reason) {
  if (!choices(s, factsFor(s)).includes(s.step)) throw new Error(changed);
  if (s.screen === "memory") {
    return { path: "/api/v1/memory/review", body: { memoryId: s.id, agentId: s.agent, itemSha256: s.item.itemSha256, decision: s.step } };
  }
  if (s.screen === "gate") {
    const { gate, readiness } = s;
    const body = { reason, expectedGateSeq: readiness.gates[gate.gate].requestedSeq, clientRequestId: crypto.randomUUID() };
    return { path: project(gate.projectId) + "/gates/" + encodeURIComponent(s.id) + "/" + verbs[s.step],
      body: s.step === "change" ? body : { ...body, expectedRequestDigestSha256: gate.bindingDigest, expectedReadinessBindingDigest: readiness.bindingDigest } };
  }
  if (s.step === "cancel") return { path: one(s.id) + "/cancel", body: {} };
  return { path: one(s.id) + "/decide", body: { decision: answers[s.step], ...(reason && { reason }), ...(s.lasts && { lasts: s.lasts, ...(s.weaker && { weaker: true }) }),
    expectedRequestDigestSha256: s.record.requestBindingDigestSha256 } };
}

export const stillHere = api => !api.state.signedOut && api.me?.userId && api.me.nativeCsrfToken === getCurrentUser()?.nativeCsrfToken &&
  api.me.userId === getCurrentUser()?.userId;

export function recorded(result, answer) {
  if (!answer?.sentence?.trim()) {
    if (answer?.happened === "unclear" || answer?.afterYes === "unknown")
      return { ...result, happened: "unclear", detail: "AMC cannot confirm what happened. Check the record." };
    return result;
  }
  return { ...result, happened: answer.happened, detail: answer.sentence + (result.lasts ?? "") };
}

// Keep the reviewed bytes only on this page and only for a verified, closed copy of the same request.
export function reviewedRecord(previous, next) {
  if (next.status === "PENDING" || !next.call?.unavailable || next.call.withheld || !previous.call?.lines ||
      !next.requestIntegrity?.valid || !next.chainIntegrity?.valid || !next.contextIntegrity?.valid ||
      !previous.requestBindingDigestSha256 || previous.requestBindingDigestSha256 !== next.requestBindingDigestSha256 ||
      previous.request.approvalRequestId !== next.request.approvalRequestId) return next;
  return { ...next, call: previous.call };
}

async function completed(api, result) {
  if (!stillHere(api)) return;
  const s = api.state;
  draft(s, "");
  window.dispatchEvent?.(new Event("amc-requests-changed"));
  api.draw({ busy: false, retry: null, error: "", result, step: "", reason: "", waiting: null });
  const [list, fresh] = await Promise.all([readQueue(s.me).catch(() => null),
    s.screen === "call" ? get(one(s.id)).catch(() => null) : null]);
  if (!stillHere(api) || api.state.result !== result) return;
  const matching = fresh?.request?.approvalRequestId === s.id && fresh.requestBindingDigestSha256 === s.record.requestBindingDigestSha256;
  const record = matching ? reviewedRecord(s.record, fresh) : s.record;
  api.draw({ ...list, agent: s.agent, record, result: matching ? recorded(result, record) : result });
}

async function confirm(api, s, out, reason) {
  const result = { title: labels[s.step], detail: "", step: s.step, reason };
  if (s.screen === "memory") {
    if (out?.memoryId !== s.id || out.decision !== s.step || !out.auditEventId) throw new Error();
    result.receipt = out.auditEventId;
    result.detail = s.step === "accept" ? "The note is accepted. Its use still depends on the agent’s permissions." : "AMC removed the text.";
  } else if (s.screen === "gate") {
    if (out?.projectId !== s.gate.projectId || !Number.isInteger(out.seq)) throw new Error();
    const latest = await get(project(s.gate.projectId) + "/gates").catch(() => null);
    const gate = latest?.data?.gates?.find(g => g.gateId === s.id);
    result.detail = s.step === "change" ? "The project goes back one step with your reason." : s.step === "no" ? "This version ends here."
      : gate?.status === "PENDING" ? remaining({ required: gate.quorum.required, received: gate.quorum.approvals })
        : gate?.status === "QUORUM_MET" ? "Enough people said yes. Open the project for the next step." : "Open the project to check the next step.";
  } else if (s.step === "cancel") {
    if (out?.request?.status !== "CANCELLED" || out.request.approvalRequestId !== s.id) throw new Error();
  } else {
    const a = out?.approval;
    if (a?.approvalRequestId !== s.id || !a.status) throw new Error();
    result.happened = out.happened;
    result.detail = aiRequest(s.record.request) && s.step === "yes" ? (a.status === "QUORUM_MET"
      ? "An owner can now use the new list under House rules." : "The present list stays until the other people agree and an owner uses the new list.") :
      out.sentence || (s.step === "no" ? "The request ended." : s.step === "dry" ? "It does not count as a yes."
      : a.status === "PENDING" && a.quorum ? [remaining(a.quorum), outcome(out)].join(" ")
        : "AMC cannot confirm what happened. Check the record.");
    // Kept apart, because AMC reads the record again and writes its sentence anew.
    if (s.lasts) result.detail += result.lasts = out.forChat?.until ? ` ${s.lasts === "small-changes" ? "Small changes run" : s.lasts === "commands" ? "Commands run" : s.record.request.toolName === "bash" ? "The same command runs" : "This tool runs"} without a question in this chat until ${clock(Date.parse(out.forChat.until))}.`
      : " AMC could not keep the yes for the whole chat, so it asks again next time.";
  }
  await completed(api, result);
}

async function failure(api, s, error, sent, reason) {
  if (!stillHere(api)) return;
  const failed = (text, again = false) => { if (stillHere(api)) api.draw({ error: text, busy: false, reason, again }); };
  if (error?.status === 429 || ["PASSWORD_REFUSED", "REASON_LOOKS_SECRET", "REASON_TOO_LONG", "CHAT_YES_REFUSED", "NAMES_COVERED"].includes(error?.code)) {
    api.draw({ busy: false, refusal: message(error), reason });
    return;
  }
  if (error?.status === 500 && (await data("vault/status").catch(() => null))?.unlocked === false) return failed(message({ status: 423 }), true);
  const unknown = !error?.status || error.status >= 500 || error.code === "INVALID_RESPONSE";
  if (s.screen === "gate" && (unknown || error.code === "LEASE_REVOKE_FAILED" || error.data?.detail?.leaseIds)) {
    if (stillHere(api)) api.draw({ error: unknown ? message(error) : message({ code: "LEASE_REVOKE_FAILED" }),
      retry: sent, reason, busy: false });
    return;
  }
  if (s.screen === "call" && unknown) {
    const view = await get(one(s.id) + "/view").catch(() => null);
    const found = view?.requestBindingDigestSha256 === s.record.requestBindingDigestSha256 && view?.chainIntegrity?.valid &&
      view.decisions?.some(d => d.userId === s.me.userId && d.username === s.me.username && d.decision === answers[s.step]
        && !s.record.decisions.some(old => old.approvalDecisionId === d.approvalDecisionId));
    if (found) return completed(api, { title: "Your answer is on record.", detail: view.sentence || closed[view.status] || "Open the record to check it." });
  }
  // No answer is on record as far as the page can see. AMC takes one answer from a person, so it can be sent again.
  failed(message(error), unknown);
}

async function submit(api, sent, password) {
  const s = api.state;
  if (!stillHere(api) || s.busy) return;
  api.set({ busy: true });
  document.querySelectorAll(".d-pane button").forEach(b => { b.disabled = true; });
  try {
    const out = s.screen === "call" ? await apiPost(sent.path, sent.body) :
      await apiNativeRequest(sent.path, { method: "POST", nativeCsrfToken: s.me.nativeCsrfToken,
        body: password ? { ...sent.body, password: password.value } : sent.body });
    await confirm(api, s, out, sent.body.reason);
  } catch (error) {
    if (password) password.value = "";
    await failure(api, s, error, sent, sent.body.reason);
  } finally {
    if (password) password.value = "";
  }
}

export const decisionActs = {
  step(step, button, api) {
    const s = api.state;
    if (!stillHere(api) || s.busy || !choices(s, factsFor(s)).includes(step)) return;
    api.draw({ step, reason: draft(s), refusal: "" });
    document.querySelector("#why, #d-password, #d-save")?.focus();
  },
  back(value, button, api) {
    if (!api.state.busy && stillHere(api)) api.draw({ step: "", refusal: "" });
  },
  async save(value, form, api) {
    const s = api.state;
    if (!form.isConnected || !stillHere(api) || s.busy) return;
    const reason = form.elements.reason?.value.trim() || "";
    if (s.screen === "gate" && !reason) return;
    if (s.screen === "memory" && !globalThis.isSecureContext) return api.draw({ error: message({ code: "TLS_REQUIRED" }) });
    if (Date.now() + s.offset >= factsFor(s).end) return api.draw({ error: "Time is up. Open the request again." });
    await submit(api, submission(s, reason), form.elements.password);
  },
  async retry(value, button, api) {
    if (api.state.retry) await submit(api, api.state.retry);
  },
  reload() { location.reload(); }
};

export function mountDecision(main, api) {
  const s = api.state;
  if (s.screen === "call" && s.record?.request && s.earlier === undefined) {
    api.set({ earlier: "" });
    void readEarlier(s.record).then(earlier => { if (earlier && api.state.record === s.record && !api.state.step && !api.state.busy) api.draw({ earlier }); });
  }
  const why = main.querySelector("#why");
  if (why) why.oninput = () => {
    draft(s, why.value);
    main.querySelector("#d-count").textContent = why.value.length + " of " + why.maxLength;
    main.querySelector("#d-save").disabled = s.screen === "gate" && !why.value.trim();
  };
  const sign = main.querySelector("[data-sign]");
  if (sign) {
    bindSignButtons(main, title => void completed(api, { title, detail: "Open the record to check what happened." }),
      () => { sign.parentElement.hidden = false; sign.focus(); });
    sign.addEventListener("click", () => { sign.parentElement.hidden = true; });
  }
}
