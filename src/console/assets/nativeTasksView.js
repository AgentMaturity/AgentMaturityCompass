import { stamp } from "./look/dates.js";
import { icon, picture } from "./iconSet.js";
import { plainErrorText } from "./plainError.js";
import { routeTrack, noticeChip } from "./pageKit.js";

const esc = value => String(value ?? "unknown").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const labels = { starting: "Starting", idle: "Ready for another turn", running: "Running", "cancel-requested": "Stop requested", releasing: "Finishing…", released: "Ready to continue", failed: "Task failed", verifying: "Verifying recorded evidence…", closed: "Closed" };
export const providerLabel = id => ({ ondevice: "Built-in Qwen3 4B", codex: "Codex · ChatGPT plan", chatgpt: "ChatGPT plan", stub: "Stand-in model (canned replies)", openai: "OpenAI · Chat", "openai-responses": "OpenAI · Responses", anthropic: "Anthropic", deepseek: "DeepSeek · Chat", gemini: "Gemini", "gemini-audio": "Gemini · Audio", ollama: "Ollama · local model server",
  lmstudio: "LM Studio · local", vllm: "vLLM · local", llamacpp: "llama.cpp · local", groq: "Groq", mistral: "Mistral",
  xai: "xAI", openrouter: "OpenRouter", together: "Together", fireworks: "Fireworks" })[id] || id;
const time = value => Number.isFinite(value) ? stamp(value) : "unknown";

/** Words for the stand-in model chip and the "not checked for correctness" chip on a task's result. */
export const STAND_IN_NOTICE = "This answer came from AMC's stand-in model, which gives canned replies. It is not a real AI model, so it says nothing about how a real agent would do.";
export const CORRECTNESS_NOTICE = "AMC records what happened in this task. It does not assess whether the answer is correct.";

/** Ideas a person can start from: a short label, and the text it puts in the box (never sent by itself). */
export const RUN_SUGGESTIONS = [
  ["Say hello", "Say hello and repeat this sentence back to me."],
  ["What can you do?", "In a few plain sentences, say what you can and cannot do for me."],
  ["Draft an update", "Draft a short status update for my team about this week."]
];

/** True only when the last turn ended normally ("complete"); every other or unknown ending is not an answer. */
export const answerShown = task => task?.turnEndReason === "complete";
/** The last turn's ending in words, after the task's state; a complete turn needs none. Unknown endings stay generic. */
export function turnEndingWords(reason) {
  if (reason === "complete") return "";
  return ` ${({ cancelled: "The last turn was stopped.", blocked: "The last turn was blocked.", max_tokens: "The last turn reached its output limit.",
    max_steps: "The last turn reached its step limit.", error: "The last turn ended in an error.", interrupted: "The last turn was interrupted." })[reason]
    || "The last turn ended for a reason this page does not know."}`;
}
/** How a turn that did not complete is named on the route (at most two words); unknown endings read "No answer". */
const ENDING_STEPS = { cancelled: "Stopped", blocked: "Blocked", max_tokens: "Cut short", max_steps: "Cut short" };
/** Only these two verdicts check the whole record; the prefix verdict checks part of it. */
const CHECK_STEPS = { "workspace-key-consistency": { label: "Checked", state: "done" }, "externally-anchored": { label: "Checked", state: "done" },
  "anchored-prefix": { label: "Partly checked", state: "done", hint: "Only the first part of the record was checked" },
  failed: { label: "Check failed", state: "stop" } };
// Unknown or mixed failures remain failed. Only the recorder can identify the missing pin as the sole reason.
export const waitingForPin = task => task?.verification === "failed" && task.verificationReason === "MONITOR_PIN_REQUIRED";

/**
 * The task as a route of four waypoints, from the task's own fields only. A read that is not confirmed (stale, or
 * history AMC could not authenticate) shows nothing as done; pending or unreadable approvals wait; a failed or
 * stopping task stops; Answer is done only after a complete turn and Checked only after a full verification verdict.
 */
export function taskRouteSteps(task, { stale = false } = {}) {
  const steps = [{ label: "Your task", state: "now" }, { label: "Working", state: "todo" }, { label: "Answer", state: "todo" }, { label: "Checked", state: "todo" }];
  if (!task) return steps;
  if (stale || task.history?.status === "unavailable") return steps.map(step => ({ ...step, state: "todo" }));
  steps[0].state = "done";
  const state = task.state, ending = task.turnEndReason;
  if (task.approvals?.length) steps[1] = { label: "Needs approval", state: "wait", hint: "A person must review a request in Approvals" };
  else if (task.approvalError) steps[1] = { label: "Check approvals", state: "wait", hint: "Pending approvals could not be read. Refresh status." };
  else if (["starting", "running"].includes(state)) steps[1].state = "now";
  else if (state === "cancel-requested") steps[1] = { label: "Stopping", state: "stop" };
  else if (state === "failed") steps[1] = { label: "Did not finish", state: "stop" };
  else if (ending) steps[1].state = "done";
  if (steps[1].state !== "done") return steps;
  if (!answerShown(task)) steps[2] = { label: ENDING_STEPS[ending] || "No answer", state: "stop" };
  else steps[2] = state === "idle" ? { label: "Answer", state: "now", hint: "Read it, send a follow-up, or close and check" } : { ...steps[2], state: "done" };
  if (state === "verifying") steps[3].state = "now";
  else if (waitingForPin(task)) steps[3] = { label: "Recorded, not yet verified", state: "wait", hint: task.error };
  else if (CHECK_STEPS[task.verification]) steps[3] = { ...CHECK_STEPS[task.verification] };
  else if (["closed", "released"].includes(state)) steps[3].hint = "Not checked yet";
  return steps;
}

export function renderTaskRoute(task, options) {
  return routeTrack(taskRouteSteps(task, options), { label: "This task", className: "run-route" });
}

/** The chips under a finished answer: each opens its full sentence. */
export function completionWords(task) {
  const check = task.completion;
  if (!check) return "Check the answer";
  if (check?.status === "checks-passed") {
    return check.reason === "workspace-checks" ? "Checks passed after the last change" : "Selected checks passed";
  }
  if (check?.status === "not-checkable") return "No check available";
  if (check?.reason === "checks-failed") return "Not verified. A check failed";
  if (check?.reason === "checks-modified") return "Not verified. The AI changed test files or checks";
  if (check?.reason === "editable-check") return "Not verified. A command can use files the agent could change";
  if (check?.reason === "day-limit") return "Not verified. This workspace reached its limit for today, so the check did not run";
  if (check?.reason === "effects-unsettled") {
    return task.execution?.phases?.["side-effect-completion"] === "refused" ? "Not verified. One step did not run" : "Not verified. An action still needs review";
  }
  return "Not verified";
}

export function renderOutcomeChips(task) {
  return `${task?.provider === "stub" ? noticeChip("Stand-in model", STAND_IN_NOTICE) : ""}${noticeChip(completionWords(task), CORRECTNESS_NOTICE)}`;
}

const more = (summary, html, id = "") => `<details class="more-info"${id ? ` id="${id}"` : ""}><summary>${esc(summary)}</summary><div class="more-info-body">${html}</div></details>`;

export function nativeTasksShell(agentId) {
  return `<section class="native-tasks" data-run="empty" aria-labelledby="nativeTasksTitle">
    <header class="native-tasks-heading run-head">${picture("run") ?? ""}<h2 id="nativeTasksTitle">What should your agent do?</h2><p class="run-lead">Type a task. AMC records each step it takes.</p></header>
    <div id="nativeTaskRoute" class="run-route-wrap"></div>
    <p id="nativeTaskNotice" class="native-task-notice" role="status" aria-live="polite">Loading task setup…</p>
    <div id="nativeTaskError" class="card status-bad" role="alert" hidden></div>
    <section class="card native-task-conversation" aria-labelledby="nativeTranscriptTitle">
      <div class="native-task-row"><h3 id="nativeTranscriptTitle">Conversation</h3><span id="nativeTaskState" class="pill">No task selected</span></div>
      <div id="nativeTaskApprovalBanner" class="native-task-approval-banner" role="status" aria-live="polite" hidden></div>
      <section id="nativeTaskApprovalsCard" class="native-task-approvals" aria-labelledby="nativeTaskApprovalsTitle" hidden><h4 id="nativeTaskApprovalsTitle">${icon("approvals", { size: 18 })}Waiting for approval</h4><div id="nativeTaskApprovals"><p class="muted">No pending requests.</p></div></section>
      <p id="nativeTaskRetention" class="muted" hidden></p><div id="nativeTaskTranscript" class="native-task-transcript" role="log" aria-label="Recorded task conversation" aria-live="off"><p class="muted" id="nativeTaskEmpty">Your task will appear here after you choose Run task.</p></div>
      <button id="nativeTaskNewMessages" class="secondary" hidden>Jump to new activity</button>
      <div id="nativeTaskResult" class="native-task-result" hidden><p id="nativeTaskOutcome" class="native-task-outcome" role="status" aria-live="polite" hidden></p><div id="nativeTaskOutcomeChips" class="native-task-chips"></div></div>
      <p id="nativeTaskActionHelp" class="native-task-next" hidden></p>
      <div class="native-task-observation"><button id="nativeTaskReconnect" type="button" class="secondary" hidden>Reconnect and refresh status</button>
        ${more("Live status", `<p id="nativeTaskConnection" role="status" aria-live="polite">Loading setup…</p><p id="nativeTaskObservedAt" class="muted"></p><p class="muted">Stop requests cancellation of the active turn. Release for later preserves an eligible session; Close and verify ends it.</p><p class="muted">Updates below are recorded blocks, not a token preview. Full evidence verification is separate.</p>`)}</div>
    </section>
    <section class="card composer" aria-label="Your task">
      <div class="composer-pickers"><label>Model<select id="nativeTaskProvider" disabled><option value="">Choose a provider</option></select></label><label>Model name<input id="nativeTaskModel" maxlength="200" autocomplete="off" spellcheck="false" placeholder="Enter the model name" disabled></label>
      <label>Tools<select id="nativeTaskTools" disabled><option value="none">No tools</option><option value="workspace">Signed workspace tools</option></select></label></div>
      <div id="nativeTaskDetachedChoice" hidden>
        <label class="native-task-check"><input id="nativeTaskDetached" type="checkbox" aria-describedby="nativeTaskDetachedHelp"> Keep working after I leave this page</label>
        <p class="muted" id="nativeTaskDetachedHelp">Preview for fictional text tasks. Omit personal details and secrets. Keep Studio running. AMC saves the request, waits for any required approvals and closes the run when done. After an interruption it may ask the model for a summary. Each request can use your provider allowance.</p>
      </div>
      <p id="nativeTaskCredential" class="muted composer-note"></p><p id="nativeTaskShell" class="native-task-approval-banner" role="status" hidden></p>
      <form id="nativeTaskPromptForm"><label for="nativeTaskPrompt" class="visually-hidden">Task or follow-up</label><textarea id="nativeTaskPrompt" rows="3" placeholder="Ask your agent to do something" aria-describedby="nativeTaskDraftHint nativeTaskDraftBytes" required disabled></textarea>
        <div class="native-task-row native-task-run-row composer-actions"><button id="nativeTaskCancel" data-roles="OWNER,OPERATOR" type="button" class="danger" hidden>Stop task</button><button id="nativeTaskSubmit" data-roles="OWNER,OPERATOR" type="submit" disabled>Run task</button></div>
        <details id="nativeTaskAttachmentsDisclosure" class="native-task-disclosure"><summary>Attachments (optional)</summary><fieldset class="native-task-attachments"><legend>Attachments</legend><label for="nativeTaskAttachments">Attach UTF-8 text files</label><input id="nativeTaskAttachments" type="file" multiple accept=".txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.yaml,.yml,.log,.xml,.html,.css,.js,.mjs,.cjs,.ts,.tsx,.jsx,.py,.rs,.go,.java,.sh,.sql,.toml,.ini" aria-describedby="nativeTaskAttachmentHelp" disabled><p id="nativeTaskAttachmentHelp" class="muted">Up to 20 text files. Their text is included in the prompt when you submit, and may be sent to your chosen provider. Review it first; do not attach credentials or secrets. Text context is not a binary upload, filesystem grant, or authenticated attachment object. PDFs are unsupported.</p>
          <label for="nativeTaskMediaAttachments">Attach original images or WAV audio</label><input id="nativeTaskMediaAttachments" type="file" multiple aria-describedby="nativeTaskMediaHelp" disabled><p id="nativeTaskMediaHelp" class="muted">Select a provider and check setup for advertised original-media support.</p><p class="muted">Submission order: task text and text-file context first, followed by original media in the order below. Media filenames stay local; original bytes may be sent to the selected provider. Only basic headers are checked here; Studio validates original payloads and runtime negotiation. Model compatibility is not probed by setup. No conversion, OCR or transcription is used as a fallback.</p>
          <p id="nativeTaskAttachmentLoading" role="status" hidden>Reading selected files locally. Selecting files sends no request.</p><div id="nativeTaskAttachmentList"></div></fieldset>
          <details id="nativeTaskSubmissionPreview" hidden><summary>Review submitted text and media order</summary><pre id="nativeTaskSubmittedText" tabindex="0"></pre></details></details>
        <details id="nativeTaskSizeDisclosure" class="native-task-disclosure"><summary>Prompt size</summary><p id="nativeTaskDraftHint" class="muted">Enter adds a new line. Ctrl/⌘ + Enter submits. Drafts and selected files stay in this page only; reloading loses them.</p><p id="nativeTaskDraftBytes" class="muted"></p></details></form>
      <form id="nativeTaskSteerForm" class="native-task-row" aria-label="Steer the running turn" hidden><label for="nativeTaskSteerText">Steer the running turn</label><input id="nativeTaskSteerText" maxlength="16384" autocomplete="off" spellcheck="true" aria-describedby="nativeTaskSteerOut" placeholder="For example: use the staging database, not production"><button id="nativeTaskSteer" data-roles="OWNER,OPERATOR" type="submit" class="secondary">Send to the agent</button><p id="nativeTaskSteerOut" class="muted" role="status" aria-live="polite">The agent reads it at its next safe point, at most four times per turn.</p></form>
      <div class="native-task-retry"><button id="nativeTaskRetry" data-roles="OWNER,OPERATOR" type="button" class="secondary" aria-describedby="nativeTaskRetryHelp" hidden disabled>Retry original submission</button><p id="nativeTaskRetryHelp" class="muted" hidden></p></div>
      <div class="run-chips" role="group" aria-label="Ideas to start from">${RUN_SUGGESTIONS.map(([label, text]) => `<button type="button" class="chip-button" data-run-suggest="${esc(text)}">${esc(label)}</button>`).join("")}</div>
      ${more("Task settings", `<form id="nativeTaskSetup"><div class="native-task-fields"><label>Agent<input name="agent" id="nativeTaskAgent" value="${esc(agentId)}" maxlength="128" autocomplete="off" spellcheck="false" required></label><button type="submit" class="secondary">Check setup</button></div></form>
        <details id="nativeTaskValidationMore" class="native-task-disclosure"><summary>Validation checks (optional)</summary><div id="nativeTaskValidationSetup"></div></details>
        <details class="native-task-disclosure"><summary>Run limits and scope</summary><div class="native-task-fields"><label>Maximum steps<input id="nativeTaskMaxSteps" type="number" min="1" step="1" disabled></label><label>Maximum output tokens<input id="nativeTaskMaxTokens" type="number" min="1" step="1" placeholder="AMC chooses" disabled></label></div><p id="nativeTaskLimits" class="muted"></p>
        <div id="nativeTaskScope"></div><p id="nativeTaskBoundary" class="muted"></p></details>`, "nativeTaskSettingsMore")}
    </section>
    <section id="nativeTaskRecord" class="card native-task-record" tabindex="-1" aria-labelledby="nativeTaskRecordTitle"><h3 id="nativeTaskRecordTitle">This task</h3>
      <div class="native-task-actions"><button id="nativeTaskVerify" data-roles="OWNER,OPERATOR" class="secondary" hidden>Close and verify</button><button id="nativeTaskResume" data-roles="OWNER,OPERATOR" hidden>Resume session</button><button id="nativeTaskNew" class="secondary" disabled>New task</button><button id="nativeTaskRelease" data-roles="OWNER,OPERATOR" class="secondary" hidden>Release for later</button><button id="nativeTaskArchive" data-roles="OWNER,OPERATOR" class="secondary" aria-describedby="nativeTaskArchiveHelp" hidden>Archive closed task</button><button id="nativeTaskRefresh" class="secondary" disabled>Refresh status</button></div><p id="nativeTaskArchiveHelp" class="muted" hidden>Removes this closed task from your current list. Its signed history stays available under Show archived tasks.</p><div id="nativeTaskRecovery" class="native-task-recovery"></div>
      <div class="native-task-more">
      ${more("Task details", `<div id="nativeTaskIdentity"><p class="muted">No task has been started.</p></div><p><a href="./evidence?agent=${encodeURIComponent(agentId)}">Workspace evidence</a></p>`, "nativeTaskDetailsMore")}
      ${more("Is it recorded?", `<div id="nativeTaskVerification"><p class="muted">No verification has been requested.</p></div>`, "nativeTaskRecordedMore")}
      ${more("Tool activity", `<section class="native-task-tool-panel" aria-labelledby="nativeTaskToolTitle"><h4 id="nativeTaskToolTitle">Recorded tool activity</h4><div id="nativeTaskToolStatus"><p class="muted">No tool activity loaded.</p></div></section>`)}
      ${more("Agent's plan", `<div id="nativeTaskPlans"><p class="muted">No standing list loaded.</p></div>`)}
      ${more("Checks", `<h4>Public validation</h4><div id="nativeTaskValidation"><p class="muted">No checks requested.</p></div>`, "nativeTaskChecksMore")}
      ${more("Usage", `<h4>Recorded usage</h4><div id="nativeTaskUsage"><p class="muted">Usage unavailable until reported by Studio.</p></div>`)}
      </div>
    </section>
    <section class="native-task-history" aria-label="Your tasks">${more("Your tasks", `<label class="native-task-check"><input id="nativeTaskIncludeArchived" type="checkbox">Show archived tasks, chats that go on in a new one, and stopped examples with no attached session</label><div id="nativeTaskList"><p class="muted">Loading…</p></div>`, "nativeTaskHistory")}</section>
  </section>`;
}

/** @param {{tools: string, toolsDigest: string | null, toolNames?: readonly string[]} | null} [task] */

export function renderTaskScope(config, toolsMode, task = null) {
  const scope = config.scope;
  const current = !task || task.toolsDigest === scope.digest;
  const tools = current ? scope.tools.filter(tool => !task?.toolNames || task.toolNames.includes(tool.name)) : [];
  return `<p><strong>${toolsMode === "none" ? "No tools selected" : "Signed workspace tools"}</strong> · ${config.demo ? "Demo workspace: local demonstration only, no tools." : esc(scope.message)}</p>
    ${task?.tools === "workspace" && task.toolsDigest !== scope.digest ? '<p class="status-bad">The current policy differs from this task’s pinned scope. Review the current scope and create a new task; this session cannot silently adopt changed grants.</p>' : ""}
    <p class="muted">${toolsMode === "workspace" ? "Existing signed policy and approvals apply. This screen cannot create a tool grant." : "The task cannot use workspace tools with this selection."}</p>
    ${toolsMode === "workspace" && current ? `<details><summary>${task?.toolNames ? "Selected tools" : "Available signed tools"} (${tools.length})</summary><p class="muted">Scope summary; all remaining signed policy conditions and approvals still apply.</p>${tools.map(tool => `<article class="native-task-scope-item"><strong>${esc(tool.name)}</strong> · ${esc(tool.actionClass)}${[ ["Paths",tool.paths],["Denied paths",tool.deniedPaths],["Hosts",tool.hosts],["Binaries",tool.binaries] ].map(([label,items]) => `<p>${label}: ${items.length ? items.map(v=>`<code>${esc(v)}</code>`).join(", ") : "none declared"}</p>`).join("")}${tool.nativeSandbox ? `<p>Native confinement: ${esc(tool.nativeSandbox.kind)}</p><p>Writable directories: ${tool.nativeSandbox.writableDirectories.length ? tool.nativeSandbox.writableDirectories.map(v=>`<code>${esc(v)}</code>`).join(", ") : "none"}</p>` : ""}</article>`).join("") || '<p class="muted">No signed tools are available.</p>'}<p>Current policy digest: <code>${esc(scope.digest)}</code></p>${task ? `<p>Task’s pinned policy digest: <code>${esc(task.toolsDigest)}</code></p>` : ""}</details>` : ""}`;
}

export function renderTaskIdentity(task) {
  if (!task) return '<p class="muted">No task has been started.</p>';
  return `<dl class="native-task-identity"><dt>Agent</dt><dd>${esc(task.agentId)}</dd><dt>Provider / model</dt><dd>${esc(providerLabel(task.provider))} / ${esc(task.model ?? "stand-in model")}</dd><dt>Tools</dt><dd>${task.tools === "workspace" ? (task.toolNames?.map(esc).join(", ") ?? "Signed workspace scope") : "None"}</dd><dt>Task ID</dt><dd><code>${esc(task.taskId)}</code></dd><dt>Session ID</dt><dd><code>${esc(task.sessionId || "not accepted yet")}</code></dd><dt>Task last changed</dt><dd>${esc(time(task.updatedAt))}</dd><dt>Last recorded turn ending</dt><dd>${esc(task.turnEndReason ?? "not yet known")}</dd></dl>
    ${task.history ? `<p>Persisted history: <strong>${esc(task.history.status)}</strong>${task.history.backend ? ` · ${esc(task.history.backend)}` : ""}</p><p class="muted">${esc(task.history.message)}</p>` : ""}
    ${task.resumeBlockedReason ? `<p class="muted">${esc(task.resumeBlockedReason)}</p>` : ""}${task.error ? `<p class="${waitingForPin(task) ? "muted" : "status-bad"}">${esc(task.error)}</p>` : ""}${renderTaskDelegation(task.delegation)}`;
}
/** Whether the session can be picked up again, beside Resume (it used to sit in Task details, out of sight). */
export function renderTaskRecovery(task) {
  if (task?.queue) {
    const q = task.queue;
    const check = q.verdict;
    const claim = check?.claimed ? "AMC detected a possible completion claim." : "AMC did not detect a completion claim in the answer.";
    const verdict = q.state === "VERIFIED" && check?.status === "passed"
      ? `A separate checker confirmed ${check.count} file ${check.count === 1 ? "comparison" : "comparisons"} at read time.`
      : "A separate checker could not confirm every file. Check the result before relying on it.";
    const detail = check?.scope === "file-digests" ? `<p>${esc(claim)} ${esc(verdict)}</p>` : "";
    const cleanup = { sealed: "Session sealed", released: "Writer released", "not-started": "No session opened", unconfirmed: "Cleanup unconfirmed" }[q.teardown];
    return `<p><strong>${esc(taskStateLabel(task))}</strong> · Attempt ${esc(q.attempt)}${cleanup ? ` · ${esc(cleanup)}` : ""}</p>
      <p>${esc(queueWords(q))}</p>${detail}<p class="muted">Signed queue record <code>${esc(q.eventId)}</code></p>`;
  }
  if (!task?.recovery) return "";
  const words = { interrupted: "Interrupted session: recovery available", ready: "Session ready to resume" }[task.recovery.state] || "Recovery unavailable";
  return `<p data-native-recovery-state="${esc(task.recovery.state)}"><strong>${words}</strong></p><p class="muted">${esc(task.recovery.message)}</p>`;
}
/** P2-25: the signed delegation chain the runtime's lease binds, as Studio verified it on this read. */
export function renderTaskDelegation(delegation) {
  if (!delegation) return "";
  const status = { verified: "Verified now", refused: "Refused", unavailable: "Unavailable" }[delegation.status] || "Unknown";
  const links = delegation.links.map(link => `<li data-delegation-depth="${esc(link.depth)}"><code>${esc(link.principal)}</code> → <code>${esc(link.delegate)}</code> · scopes ${link.scopes.map(scope => `<code>${esc(scope)}</code>`).join(", ") || "none"} · until ${esc(time(link.notAfter))}</li>`).join("");
  return `<details data-native-delegation="${esc(delegation.status)}"><summary>Delegation chain: <strong class="${delegation.status === "verified" ? "" : "status-bad"}">${esc(status)}</strong></summary><p>Chain digest: <code>${esc(delegation.chainDigest)}</code></p>${delegation.reason ? `<p class="status-bad">${esc(delegation.reason)}</p>` : ""}<ol>${links}</ol><p class="muted">Who authorized this runtime, signed by the workspace's lease authority. Experimental; identity is not authorization.</p></details>`;
}
export function renderTaskValidationSetup(config, selectedIds, task) {
  const catalogue = config.validation;
  const pinned = task?.validationSelection;
  const changed = pinned && pinned.configSha256 !== catalogue.configSha256;
  return `<fieldset class="native-task-validation-selection"><legend>Public validation checks (optional)</legend>
    <p class="muted">${esc(catalogue.message)}</p>
    ${catalogue.checks.map(check => `<label><input type="checkbox" data-native-validation-id="${esc(check.id)}" ${selectedIds.includes(check.id) ? "checked" : ""}><span>${esc(check.title)} <code>${esc(check.id)}</code> · Needs ${check.requiredTool === "fs.read" ? "read access" : "command access"}</span></label>`).join("")}
    <p class="muted">Checks use existing tool permissions and approvals. They run only after a completed turn. A file check can run with read access alone. A command check needs command access.</p>
    ${pinned ? `<p>Pinned checks: ${pinned.checkIds.map(id => `<code>${esc(id)}</code>`).join(", ")}</p><details><summary>Accepted configuration</summary><code>${esc(pinned.configSha256)}</code></details>` : ""}
    ${changed ? '<p class="status-bad">The operator configuration changed. Review setup and create a new task; this task cannot silently run replacement checks.</p>' : ""}
    </fieldset>`;
}
export function renderTaskValidation(task) {
  if (!task) return '<p class="muted">No checks requested.</p>';
  if (task.history?.status === "unavailable") return '<p class="status-bad">Validation evidence is unavailable. No previous result or output is shown as current.</p>';
  const result = task.validation;
  const labels = { "not-requested": "Not requested", pending: "Pending", passed: "Selected checks passed", failed: "Selected checks failed", unavailable: "Validation unavailable" };
  return `<p class="${result.status === "failed" || result.status === "unavailable" ? "status-bad" : ""}"><strong>${esc(labels[result.status])}</strong></p>
    ${result.turn === null ? "" : `<p>Recorded turn: ${esc(result.turn)}</p>`}
    ${result.checks.map(check => `<article class="native-task-validation-result"><strong>${esc(check.title)}</strong><p>${esc(labels[check.status])}${check.exitCode === null ? "" : ` · exit ${esc(check.exitCode)}`}${check.timedOut ? " · timed out" : ""}</p>${check.reason ? `<p>${esc(check.reason)}</p>` : ""}${check.outputEventId ? renderValidationOutput(check, task.validationOutputs || []) : ""}</article>`).join("")}
    <p class="muted">Public checks assess only their configured assertions. Model completion, these results and evidence verification are separate; no hidden benchmark oracle is used.</p>`;
}
function renderValidationOutput(check, outputs) {
  const output = outputs.find(item => item.checkId === check.id && item.outputEventId === check.outputEventId);
  return `<details><summary>View check output</summary>${output?.status === "available" ?
    `<p class="muted">Authenticated payload display${output.redacted ? "; secret values redacted" : ""}${output.truncated ? "; shortened to 16 KiB" : ""}. The digest below identifies original payload bytes, not this display.</p><pre tabindex="0">${esc(output.text || "(empty output)")}</pre>` :
    `<p class="muted">${output?.status === "pruned" ? "This output was pruned under retention policy." : "Output is unavailable, too large, or could not be authenticated for display. Inspect runtime records; no output text is inferred."}</p>`}
    <p>Event: <code>${esc(check.outputEventId)}</code></p>${output ? `<p>Original payload digest: <code>${esc(output.payloadSha256)}</code></p>` : ""}</details>`;
}
/** The Run task button: "Awaiting admission…" until Studio acknowledges the submission, then the status read that follows. */
export function submitButtonLabel({ mutation, operationAction, pending, task }) {
  if (mutation && !operationAction) return pending ? "Awaiting admission…" : "Loading status…";
  return task ? "Send follow-up" : "Run task";
}
const queueLabels = {
  QUEUED: "Queued", CLAIMED: "Starting", RUNNING: "Running in Studio", WAITING_APPROVAL: "Waiting for approval",
  INTERRUPTED: "Interrupted", NEEDS_RECONCILE: "Check earlier actions", CANCELLING: "Stopping", CANCELLED: "Stopped",
  FAILED: "Could not finish", DEAD_LETTER: "Attempt limit reached", VERIFIED: "Selected checks passed",
  NOT_VERIFIED: "Checks unconfirmed", NOT_CHECKABLE: "Finished without checks"
};
export function queueWords(q) {
  if (q.reason === "FOLLOW_UP_AT") return "The first answer is recorded. Studio will review permissions again before the scheduled follow-up.";
  if (q.reason === "FOLLOW_UP_INCOMPLETE") return "Studio could not confirm both answers. Check the signed history before trying again.";
  if (q.teardown === "unconfirmed") return "AMC could not confirm that the worker stopped. Inspect the signed session and any changes before starting again.";
  if (q.reason === "START_DEFERRED") return "Studio stopped before sending your text. It will check access before it tries to start. You can cancel now.";
  if (q.reason === "START_CONTINUING") return "Studio will check your access again before it sends the text for the first time.";
  if (q.reason === "AUTHORITY_REVOKED") return "Permissions or workspace settings changed. Ask an owner to review access before you start another task.";
  if (q.reason === "APPROVAL_EXPIRED") return "The approval window closed. Inspect earlier actions before starting a new task.";
  if (q.reason === "APPROVAL_DENIED") return "A reviewer said no. AMC stopped before running the requested action.";
  if (q.reason === "APPROVAL_UNAVAILABLE") return "AMC could not confirm permission. Review the approval history before starting new work.";
  switch (q.state) {
    case "WAITING_APPROVAL": return "Waiting for a reviewer. AMC will stop if the approval expires.";
    case "INTERRUPTED": return "AMC is checking the last worker and recorded actions. It will not repeat a submitted prompt or tool call.";
    case "NEEDS_RECONCILE": return "An earlier action has an unknown result. Work is on hold. Inspect the affected system before starting again.";
    case "VERIFIED": return "The selected checks passed. Review the answer yourself before using it.";
    case "NOT_VERIFIED": return "Review the checks and signed session before relying on this work.";
    case "NOT_CHECKABLE": return "No acceptance check was selected. Read the answer and check it against the task.";
    case "CANCELLED": case "CANCELLING": return "Stopping a task leaves earlier changes in place. Review them before you start again.";
    case "FAILED": case "DEAD_LETTER": return "Review the signed session and any changes before starting a new task.";
    default: return "Studio is handling this task. You can leave this page and return to Your tasks.";
  }
}
export function queueActive(task) {
  return !!task?.queue && task.queue.teardown === null;
}
export function taskStateLabel(task) {
  if (task?.queue && !task.archived) return queueLabels[task.queue.state] || "Check task status";
  if (task?.state === "running" && task.approvals?.length) return "Waiting for approval";
  return task ? task.archived ? "Archived" : labels[task.state] || "Unknown task state" : "No task selected";
}
const ROLE_WORDS = { APPROVER: "an approver", OWNER: "the owner", AUDITOR: "an auditor", OPERATOR: "an operator" };
/** "Waiting for approval from an approver or the owner, expires 3:12:24 AM.", plus when the runtime's lifetime ends first. */
export function approvalWaitWords(request, runtimeStopsAt) {
  const roles = Array.isArray(request.rolesAllowed) && request.rolesAllowed.length
    ? request.rolesAllowed.map(role => ROLE_WORDS[role] || String(role).toLowerCase()).join(" or ") : "a reviewer";
  const stops = Number.isFinite(runtimeStopsAt) && runtimeStopsAt < request.expiresTs
    ? ` This task's runtime stops at ${time(runtimeStopsAt)} (its one-hour lifetime), which withdraws the request if nobody has decided by then.` : "";
  return `Waiting for approval from ${roles}, expires ${time(request.expiresTs)}.${stops}`;
}
export function renderTaskApprovals(task) {
  if (!task) return '<p class="muted">No task selected.</p>';
  if (task.history?.status === "unavailable") return '<p class="status-bad">Approval evidence is unavailable. Authenticate the original history before deciding in the signed inbox.</p>';
  return `${task.approvalError ? `<p class="status-bad">${esc(task.approvalError)} Refresh before making a decision.</p>` : ""}${task.approvals.map(request => `<article class="native-task-approval"><p class="native-task-wait"><strong>${esc(approvalWaitWords(request, task.runtimeStopsAt))}</strong></p><strong>${esc(request.toolName)}</strong><p>${esc(request.actionClass)} · ${esc(request.riskTier)} · ${esc(request.status)}</p><p>${esc(request.received)} of ${esc(request.required)} required decisions.</p>${Number.isFinite(request.expiresTs) && request.expiresTs <= Date.now() ? '<p class="status-bad">The expiry time has passed on this device. Refresh the signed inbox; only the server determines whether a decision is still admissible.</p>' : ""}<p class="muted">Review the actual request and decide in the signed Approvals inbox. A recorded vote does not mean the action has run.</p><a class="button secondary" target="_blank" rel="noopener" href="./approvals?agent=${encodeURIComponent(task.agentId)}&approval=${encodeURIComponent(request.approvalRequestId)}">Review approval <span class="native-task-sr">(opens another tab)</span></a><details><summary>Request identity</summary><code>${esc(request.approvalRequestId)}</code><p>Digest: <code>${esc(request.requestDigestSha256)}</code></p></details></article>`).join("") || (!task.approvalError ? '<p class="muted">No pending requests.</p>' : "")}`;
}
export function renderTaskVerification(task) {
  if (!task) return '<p class="muted">No task evidence yet.</p>';
  if (task.history?.status === "unavailable") return '<p class="status-bad">Current persisted history is unavailable. No previous verification verdict is current; restore the original evidence and refresh.</p>';
  const labels = { "not-verified": "Recorded; no current full verification verdict", "workspace-key-consistency": "Verified against workspace keys", "externally-anchored": "Verified against the configured monitor fingerprint", "anchored-prefix": "Anchored to the configured monitor fingerprint; verified prefix only", failed: "Evidence verification failed" };
  const prefix = task.verification === "anchored-prefix" && task.verificationScope?.scope === "verified-prefix"
    ? `<p class="muted">Scope: verified prefix. Sessions not finalized: ${esc(task.verificationScope.unfinalizedSessions.join(", "))}. This task's session is sealed and every recorded row was checked; nothing is claimed about how the listed sessions end.</p>` : "";
  // Not pinned and not evaluated are not tampering: each has its own words and its next step, and neither is a pass.
  const distinct = task.verification === "failed" && typeof task.error === "string"
    ? (waitingForPin(task) ? "Recorded, not yet verified" : task.error.startsWith("NOT EVALUATED:") ? "Not verified: some payloads could not be read" : null) : null;
  const label = distinct ?? labels[task.verification] ?? "Verification unavailable";
  const step = distinct || (typeof task.error === "string" && task.error.startsWith("NOT PINNED:")) ? `<p>${esc(task.error)}</p>` : "";
  return `<p class="${task.verification === "failed" && !waitingForPin(task) ? "status-bad" : ""}"><strong>${esc(label)}</strong></p>${step}${prefix}<p class="muted">This verdict concerns the recorded evidence and its stated trust scope. It does not assess whether the answer is correct.</p>${task.sessionId ? `<a href="./runtime?agent=${encodeURIComponent(task.agentId)}">Open runtime records</a>` : ""}`;
}
export function renderTaskList(tasks, selectedId) {
  return tasks.map(task => `<button type="button" class="secondary native-task-list-item" data-native-task-id="${esc(task.taskId)}" ${task.taskId === selectedId ? 'aria-current="true"' : ""}><strong data-named>${esc(task.title)}</strong><span>${esc(providerLabel(task.provider))} · ${esc(taskStateLabel(task))} · ${esc(time(task.updatedAt))}</span></button>`).join("") || '<p class="muted">No retained tasks for this agent.</p>';
}
export function appendTaskEvent(container, event) {
  const node = document.createElement("article");
  node.className = `native-task-event native-task-event-${event.kind}`;
  node.dataset.cursor = String(event.cursor);
  const heading = document.createElement("div"); heading.className = "native-task-event-heading";
  const label = document.createElement("strong"); label.textContent = ({user:"You",assistant:"AMC",tool:"Tool", "tool-update":"Tool update",plan:"Plan"})[event.kind];
  const badge = document.createElement("span"); badge.className = "muted"; badge.textContent = `Recorded${event.status ? ` · ${event.status}` : ""}`;
  heading.append(label,badge); node.append(heading);
  if (event.toolCallId) { const id=document.createElement("small"); id.textContent=event.toolCallId; node.append(id); }
  const body=document.createElement("pre");body.textContent=event.text;body.tabIndex=0;node.append(body);
  if (event.attachment) {
    const metadata = document.createElement("div"); metadata.className = "native-task-attachment-evidence";
    metadata.innerHTML = renderTaskAttachmentEvidence(event.attachment); node.append(metadata);
  }
  container.append(node);
}

export function renderTaskAttachments(attachments) {
  let mediaPosition = 0;
  return attachments.map((item, index) => {
    const media = item.type === "image" || item.type === "audio";
    const earlier = media && attachments.slice(0, index).some(row => row.type === "image" || row.type === "audio");
    return `<article class="native-task-attachment"><div class="native-task-row"><strong>${media ? `Media ${++mediaPosition} · ` : ""}${esc(item.name)}</strong><div>${earlier ? `<button type="button" class="secondary" data-native-move-attachment="${index}" aria-label="Move ${esc(item.name)} earlier in the media sequence">Move earlier</button>` : ""}<button type="button" class="secondary" data-native-remove-attachment="${index}" aria-label="Remove ${esc(item.name)}">Remove</button></div></div><p class="muted">${esc(item.bytes)} ${media ? `original bytes · ${esc(item.mimeType)}` : "UTF-8 text bytes"} · local draft selection, not a committed input receipt</p>${media ? '<p class="muted">Original file bytes retained in this page without conversion. For a committed payload digest, inspect task activity after Studio records the input.</p>' : `<details><summary>Preview text</summary><pre tabindex="0">${esc(item.text)}</pre></details>`}</article>`;
  }).join("");
}

export function renderTaskAttachmentEvidence(attachment) {
  return `<p><strong>Committed original ${esc(attachment.type)}</strong> · ${esc(attachment.mimeType)} · ${esc(attachment.byteLength)} bytes</p><details><summary>Original payload identity</summary><p>SHA-256: <code>${esc(attachment.sha256)}</code></p><p class="muted">Metadata supplied by Studio from authenticated original bytes. This display does not independently rehash the bytes, infer an original filename, or grant access to the payload. Full run verification remains separate.</p></details>`;
}

/** Last committed status per call. Missing endings are never promoted to completed work. */
export function collectNativeTaskTools(previous, events, limit = 128) {
  const tools = new Map(previous);
  for (const event of events) {
    if (event.kind !== "tool" && event.kind !== "tool-update") continue;
    const key = event.toolCallId || `unlinked-update-${event.cursor}`, prior = tools.get(key);
    const title = (prior?.title || (event.kind === "tool" ? event.text : "Tool update (opening not loaded)"));
    tools.delete(key);
    tools.set(key, { toolCallId: event.toolCallId || null, title: title.slice(0, 240), titleTruncated: title.length > 240 || prior?.titleTruncated === true,
      status: event.status || prior?.status || "unreported", cursor: event.cursor });
    while (tools.size > limit) tools.delete(tools.keys().next().value);
  }
  return tools;
}

export function renderTaskToolStatus(tools, available = true) {
  if (!available) return '<p class="muted">Tool status is unconfirmed. Refresh the original task history; no completion is inferred.</p>';
  if (!tools.size) return '<p class="muted">No tool activity in the loaded updates. This does not prove that no tool ran.</p>';
  const statuses = { pending: "Pending", in_progress: "In progress", completed: "Completed", failed: "Failed", unknown: "Outcome unknown", cancelled: "Cancelled", canceled: "Cancelled", unreported: "Status unreported" };
  const visible = [...tools.values()].slice(-20).reverse();
  return `<p class="muted">Latest recorded status for ${visible.length} retained calls; not a complete tool inventory or a live process check.</p>${visible.map(tool => `<article class="native-task-tool-status" data-native-tool-status="${esc(tool.status)}"><div class="native-task-row"><strong>${esc(tool.title || "Tool call")}${tool.titleTruncated ? "… (title shortened)" : ""}</strong><span class="pill">${esc(statuses[tool.status] || tool.status)}</span></div><small>${tool.toolCallId ? esc(tool.toolCallId) : "Call identity not reported"} · recorded update ${esc(tool.cursor)}</small></article>`).join("")}`;
}

/** Optional additive P10 projection: bounded recorded usage aggregates, not maxTokens or estimates. */
export function renderTaskUsage(task) {
  const unavailable = '<p class="muted">Usage unavailable. Studio has not supplied a usable recorded usage projection; absent counts are not zero.</p>';
  if (!task) return unavailable;
  if (task.history?.status !== "authenticated") return '<p class="muted">Usage withheld until the original session history is authenticated.</p>';
  if (task.provider === "stub") return '<p class="muted">Local demonstration only. Stub counts are synthetic, not measured provider usage or cost.</p>';
  const facts = usageFacts(task);
  if (!facts) return unavailable;
  const { usage, fields } = facts;
  return `<p><strong>${esc(usage.status)} · recorded session subtotals</strong></p><p>${usage.reportedRequests} of ${usage.requests - usage.syntheticRequests} non-synthetic requests reported usage; ${usage.completeRequests} complete reports, ${usage.pendingRequests} pending requests.</p><dl class="native-task-identity">${fields.map(([field, label]) => `<dt>${label} tokens</dt><dd>${usage.totals[field].observedTokens === null ? "Unreported" : esc(usage.totals[field].observedTokens)} <small>(${usage.totals[field].reportedRequests} reports)</small></dd>`).join("")}</dl><p class="muted">${usage.syntheticRequests} synthetic requests excluded. These are cumulative reported subtotals, not a whole-session estimate or evidence-verification verdict. Cache read and reasoning may overlap other token counts; do not add them into a billed total. Cost is unavailable; configured token limits are not measured usage.</p>`;
}

export function nativeTaskErrorText(error) {
  if (error?.status === 403 && error.message?.startsWith("requires role: ")) return plainErrorText(error);
  const hints = {
    NATIVE_STALE_REVISION: "Refresh status and review the newer turn before acting; the previous control is not automatically resent.",
    NATIVE_CURSOR_AHEAD: "Refresh status to reload committed updates from cursor zero.",
    NATIVE_CSRF_REQUIRED: "Refresh setup or sign in again; no submission is retried automatically.",
    NATIVE_CREDENTIAL_MISSING: "Configure the named credential on the Studio host, never in the prompt, then refresh setup.",
    NATIVE_SCOPE_CHANGED: "Review the signed scope and create a new task. This session cannot silently adopt new grants.",
    NATIVE_INPUT_UNSUPPORTED: "Review the pinned provider's advertised media formats. No conversion or provider fallback was used.",
    NATIVE_INPUT_NOT_NEGOTIATED: "Refresh setup and inspect runtime capability compatibility. No replacement prompt was submitted.",
    NATIVE_INPUT_TOO_LARGE: "Remove an attachment or shorten the text. Frame limits include base64 and metadata, not just original file bytes.",
    NATIVE_TIMEOUT: "The request timed out locally, not necessarily on the server. Refresh status before another action."
  };
  return `${error?.message || "Studio could not complete this request."}${error?.code ? ` (${error.code})` : ""}${hints[error?.code] ? ` ${hints[error.code]}` : [401, 403].includes(error?.status) ? " Sign in or refresh setup before another action." : ""}`;
}

/** Current signed list state is separate from transcript replay and approval authority. */
export function renderTaskPlans(task) {
  if (task?.history?.status !== "authenticated") return '<p class="muted">Standing lists withheld until the original session history is authenticated.</p>';
  if (!task.plans?.length) return '<p class="muted">No current todo or plan was committed in this turn.</p>';
  return `<p class="muted">Agent intent only. These lists do not grant approval or prove that an action ran.</p>${task.plans.map(plan => `<article><strong>${esc(plan.kind)} · revision ${esc(plan.revision)}</strong><pre tabindex="0">${esc(plan.text)}</pre><details><summary>Current record identity</summary><code>${esc(plan.recordSha256)}</code></details></article>`).join("")}`;
}

export function usageFacts(task) {
  if (task.history?.status !== "authenticated" || task.provider === "stub") return null;
  const usage = task.usage, count = value => Number.isSafeInteger(value) && value >= 0;
  const issueCount = usage?.issueCount === undefined ? (Array.isArray(usage?.issues) ? usage.issues.length : null) : usage.issueCount;
  const fields = [["inputTokens", "Input"], ["outputTokens", "Output"], ["cacheReadTokens", "Cache read"], ["cacheWriteTokens", "Cache write"], ["reasoningTokens", "Reasoning"]];
  if (!usage || usage.scope !== "recorded-session" || !["recorded", "partial"].includes(usage.status)
    || !count(issueCount) || issueCount !== 0
    || (usage.issues !== undefined && (!Array.isArray(usage.issues) || usage.issues.length !== issueCount))
    || ![usage.requests, usage.syntheticRequests, usage.reportedRequests, usage.completeRequests, usage.unreportedRequests, usage.pendingRequests].every(count)
    || usage.syntheticRequests > usage.requests || usage.reportedRequests > usage.requests - usage.syntheticRequests
    || usage.completeRequests > usage.reportedRequests || usage.pendingRequests > usage.requests
    || usage.reportedRequests < 1 || usage.reportedRequests + usage.pendingRequests > usage.requests
    || (usage.status === "recorded" ? usage.completeRequests !== usage.requests - usage.syntheticRequests
      : usage.completeRequests >= usage.requests - usage.syntheticRequests)
    || usage.unreportedRequests !== usage.requests - usage.syntheticRequests - usage.reportedRequests
    || !usage.totals || !fields.every(([field]) => {
      const metric = usage.totals[field];
      return metric && count(metric.reportedRequests) && metric.reportedRequests <= usage.reportedRequests
        && (metric.reportedRequests === 0 ? metric.observedTokens === null : count(metric.observedTokens));
    }) || usage.totals.inputTokens.reportedRequests !== usage.reportedRequests
    || usage.totals.outputTokens.reportedRequests !== usage.reportedRequests
    || usage.totals.reasoningTokens.observedTokens !== null && usage.totals.reasoningTokens.observedTokens > usage.totals.outputTokens.observedTokens) return null;
  return { usage, fields };
}
