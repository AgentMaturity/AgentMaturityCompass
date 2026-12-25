// Adapt's Studio cards (P1-61, design §10.3): the compiled applicability under the catalog's own experimental notice (D-08),
// P2-22's plan-diff and blocker-inbox panels (the same BlockerKind vocabulary), the plan activation effect with the lockout
// notice and the lifecycle-bridge rows, the conformance statement's counts (slice A); the context plugin and its probe, the
// memory policy, the operating-profile widenings, the reporting clocks with CLOCK_REVIEW_STATUS and the data-handling
// declared-versus-enforced table (slice B). Read from the newest Adapt revision and the readiness Studio returns. Renderers
// are pure: every server string goes through esc(), statuses, reason codes and the catalog's notice are printed as Studio
// returned them, and no card names a maturity level or a percentage.
import { planStep } from "./a4PlanStep.js";
import { effectDecideButtons, engineDecision, rememberDecided } from "./a4Approvals.js";
import { registerStageAction, registerStageCard } from "./a4Cards.js";
import * as view from "./a4View.js";
import { declaredStorageHtml, firstStorageHtml, registerFirstStorage } from "./a4LocalStorage.js";
import { code as smallCode, itemLine, itemWithRecord, record, say, when } from "./a4Plain.js";

const { esc } = view;
const SPEC = "amc.a4-adapt-spec/v1";
const EFFECT = "a4.adapt.activate_plan";
const PRODUCED = "Adapt's producers run here: Studio records AMC's output (self-reported, never observed) and, beside it, what you write as your own statement.";
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value : []);
const specOf = (ctx) => (isObject(ctx.stageRevision?.spec) ? ctx.stageRevision.spec : {});
const itemOf = (ctx, id) => list(ctx.readiness?.items).find((item) => item.id === id) ?? null;
const codes = (values) => list(values).map((code) => `<code>${esc(code)}</code>`).join(" ");
/** One readiness item in words, its record (id, status, reason codes, next action) under "Show the record". */
const status = (ctx, id) => itemWithRecord(itemOf(ctx, id), id);
const table = (head, rows, empty) => (rows.length ? `<div class="scroll"><table><thead><tr>${head.map((cell) => `<th>${esc(cell)}</th>`).join("")}</tr></thead>
  <tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : `<p class="muted">${esc(empty)}</p>`);
const coded = (item, prefix) => list(item?.reasonCodes).filter((code) => String(code).startsWith(`${prefix}:`)).map((code) => String(code).slice(prefix.length + 1).split(":"));

function renderConversation(ctx) {
  return `${view.renderConversation(ctx).replaceAll(view.NO_PRODUCER, PRODUCED)}
    <p class="muted">Understand carries <code>markets</code> and <code>stations</code> from Aspire; change them there (reopen Aspire). An empty or
      "unknown" answer stays unknown and leaves the requirements it decides unresolved.</p>
    ${["ask_complete", "understanding_confirmed", "profile_facts_complete"].map((id) => status(ctx, id)).join("")}`;
}

/** The compiled applicability: per requirement with reasons, citations and the catalog's own status, under its notice. */
function renderApplicability(ctx) {
  const spec = specOf(ctx);
  const facts = isObject(spec.understanding?.facts) ? spec.understanding.facts : null;
  if (facts === null) return "<p class=\"muted\">Run Understand to compile the plan from your answers.</p>";
  const rows = list(facts.requirements).map((row) => [`<code>${esc(row.controlId)}</code>`, `<code>${esc(row.applicability)}</code>`,
    codes(row.missingFacts) || "none", `<code>${esc(row.support)}</code> / <code>${esc(row.reviewStatus)}</code>`,
    list(row.citations).map((citation) => `<code>${esc(citation.key)}</code> ${esc(citation.instrument)} (${esc(citation.jurisdiction)}; applies
      <code>${esc(citation.appliesWhen)}</code>; retrieval <code>${esc(citation.retrieval)}</code>)`).join("<br>")]);
  const register = list(facts.register).map((entry) => [`<code>${esc(entry.id)}</code>`, esc(entry.instrument), esc(entry.jurisdiction),
    `<code>${esc(entry.status)}</code>`, `<code>verified: ${esc(entry.verified)}</code>`]);
  return `<p><strong>${esc(facts.notice)}</strong></p>
    ${facts.compileError ? `<p class="status-bad">The answers did not compile: <code>${esc(facts.compileError.code)}</code> ${esc(facts.compileError.message)}</p>` : ""}
    ${table(["Requirement", "Applicability", "Missing facts", "Support / review", "Citations"], rows, "No requirement compiled.")}
    <h4>Register entries of the stations</h4>${table(["Entry", "Instrument", "Jurisdiction", "Status", "Verified (as recorded)"], register, "None.")}
    ${["plan_compiled", "plan_no_missing_facts", "plan_conflicts_resolved", "plan_unresolved", "plan_lock_drift", "regulatory_sources_status"]
    .map((id) => status(ctx, id)).join("")}`;
}

/** P2-22's plan-diff panel: the proposal against this project's previous one (renderPlanDiffMarkdown's sections, as rows). */
function renderPlanDiff(ctx) {
  const spec = specOf(ctx);
  if (spec.schema !== SPEC) return "<p class=\"muted\">No plan proposed yet.</p>";
  const diff = isObject(spec.diff) ? spec.diff : null;
  if (diff === null) return "<p class=\"muted\">No previous proposal of this project to compare with.</p>";
  const leaf = (rows) => list(rows).map((row) => [`<code>${esc(row.path)}</code>`, `<code>${esc(JSON.stringify(row.before))}</code>`, `<code>${esc(JSON.stringify(row.after))}</code>`]);
  return `<p class="muted">Against <code>${esc(diff.previousDigest)}</code>. Whether a change weakens a plan in force is decided at signing and at activation, never here.</p>
    ${table(["Requirement", "Change", "Before", "After", "Why"], list(diff.requirements).map((row) => [`<code>${esc(row.controlId)}</code>`, esc(row.change),
      `<code>${esc(row.before ?? "absent")}</code>`, `<code>${esc(row.after ?? "absent")}</code>`, esc(row.reason)]), "No requirement changed.")}
    <h4>Runtime policy</h4>${table(["Path", "Before", "After"], leaf(diff.runtimePolicy), "No change.")}
    <h4>Evidence plan</h4>${table(["Path", "Before", "After"], leaf(diff.evidencePlan), "No change.")}`;
}

/**
 * P2-22's blocker inbox: every item not READY or COMPLETE, grouped by its BlockerKind, with its codes and next action. It
 * never shows "all clear" by default: without a readiness evaluation it says nothing was evaluated.
 */
function renderBlockers(ctx) {
  if (!Array.isArray(ctx.readiness?.items)) return "<p class=\"status-bad\">Studio returned no readiness evaluation, so nothing here is shown as clear.</p>";
  const open = list(ctx.readiness?.items).filter((item) => item.status !== "READY" && item.status !== "COMPLETE");
  const kinds = [...new Set(open.map((item) => item.kind ?? "not_evaluated"))];
  if (kinds.length === 0) return `<p class="muted">Nothing is waiting in this check (made ${when(ctx.readiness.evaluatedAt) || "at a time Studio did not state"}).</p>
    ${record(`<p class="muted">No item is waiting in this evaluation (${esc(ctx.readiness.evaluatedAt ?? "time not stated")}).</p>`, "blockers")}`;
  const of = (kind) => open.filter((item) => (item.kind ?? "not_evaluated") === kind);
  return `${kinds.map((kind) => `<h5>${esc(say("blockerKind", kind))}</h5>${of(kind).map((item) => `${itemLine(item)}${item.mandatory ? "" : "<p class=\"muted\">Good to have; it does not hold the step.</p>"}`).join("")}`).join("")}
    ${record(kinds.map((kind) => `<h4><code>${esc(kind)}</code></h4><ul class="a4-rows">${of(kind).map((item) => `<li><code>${esc(item.id)}</code> <code>${esc(item.status)}</code>${item.mandatory ? "" : " (informational)"}
      ${codes(item.reasonCodes)}${item.nextAction?.label ? `<br><span class="muted">${esc(item.nextAction.label)}</span>` : ""}</li>`).join("")}</ul>`).join(""), "blockers")}`;
}

const decideButtons = (ctx, approvalRequestId, digest) => effectDecideButtons(ctx, "adapt", approvalRequestId, digest);

/** The plan's signing and activation: the effect gate, its engine request, the lockout notice and the lifecycle-bridge rows. */
/** An incomplete registry blocks new reviews. A later mismatch pauses sessions on the active plan. */
export function registryHoldHtml(ctx) {
  const active = typeof ctx.project.residencyHeld === "string";
  if (!active && ctx.project.planStorage?.status === "PROFILE_REQUIRED") return firstStorageHtml(ctx);
  if (!active && (!ctx.project.destinationRegistry || ctx.project.destinationRegistry === "verified")) return "";
  const why = active ? "The workspace's active plan is holding every new session in it, for every agent (Build included). The signed storage settings do not match the plan."
    : "Set up evidence storage before opening the plan review. The rule applies to every agent in this workspace.";
  return `<p class="status-bad">${why}</p>${active ? "" : firstStorageHtml(ctx)}
    <details><summary>Set up a managed destination</summary><p>An owner can check the current rules with <code>amc residency status</code>.
      For an active plan, export its profile with <code>amc residency profile --out .amc/residency/profile.yaml</code>.
      Check the location and permissions, then sign the reviewed settings with <code>amc residency init --file &lt;registry.yaml&gt;</code>.</p></details>`;
}

function renderActivation(ctx) {
  const item = itemOf(ctx, "plan_review_opened");
  const [request] = coded(item, "APPROVAL_REQUEST");
  const completion = ctx.readiness?.gates?.completion;
  const storage = ctx.project.planStorage;
  const step = planStep(ctx);
  if (step.reopen) return `<p class="status-bad">${step.drifted ? "A policy or resource changed after the failed activation." : "The project changed after the failed activation."}</p>
    <p>Earlier votes cannot apply this version. Reopen Adapt to update the plan. You will need new approvals before returning to Activate.</p>
    <label>Reason for reopening Adapt<textarea name="reopen-reason" rows="2" maxlength="1000"></textarea></label>
    ${view.actionButton("Reopen Adapt", "reopen-adapt", ctx.allowed.reopen)}`;
  const currentRequest = request && step.current && step.status === "PENDING";
  const openable = step.drifted ? view.held("Review the changed settings in Adapt") :
    step.held ? view.held("Check evidence storage first") : step.wrongLink ? view.held("Open the current request") :
    step.denied ? view.held("A reviewer declined. Revise the plan first.") :
    step.current && !step.needsReview ? view.held("The current request is already open.") :
    step.retry || completion?.status === "QUORUM_MET" ? ctx.allowed.openEffect : view.held("The final approval needs enough votes first");

  // The second request in one line; how activation and its lockout work, word for word as before, one click away.
  return `<p>An owner opens a separate review to apply these rules across the workspace. Project approvers check the plan and its storage settings.</p>
    <details class="more-info" data-a4-open="activation:how"><summary>How activation works</summary><div class="more-info-body"><p class="muted">Build signs the plan (a local audit trail under this workspace's keys). Activation is a second, separately decided plan review
    that an owner opens once the completion gate has its quorum; project approvers decide it here (at least two separate accounts when regulated), and completing
    the stage activates the plan for the whole workspace. A regulated project activates at completion; any other completes with the plan signed and
    not activated unless an owner opens it before completing (once the gate is consumed without it, it can no longer be opened there). Once a plan is
    active the project is regulated, and a workspace has one active plan for every agent: a plan weaker than the active one (another agent's) is
    refused before the review is filed. While another profile's active plan refuses it, a regulated project completes with its plan signed, not
    activated, only once an owner acknowledges <code>plan_activated</code> with a reason after Review (<code>PLAN_ACTIVATION_DEFERRED</code>); the conformance
    statement records that acknowledgement.</p>
    <p><strong>Lockout.</strong> An active compiled plan with <code>L0-IDN-01</code> denies every native tool call that carries no verified lease. Studio
      native tasks with workspace tools started after activation run under a lease Studio mints, and CLI agent runs, SDK native client
      sessions, ACP sessions and in-process sessions with workspace tools mint their own, naming the active <code>users.yaml</code> user whose
      username is the OS account, which their delegated children inherit; a run whose OS account is not one is refused
      <code>PRINCIPAL_UNRESOLVED</code> before its session opens or a child starts. Tasks started before activation carry none and are denied.
      On a standard project, the owner can choose to finish with only the signed plan.</p></div></details>
    ${["plan_signed", "plan_activated", "plan_review_opened", "adapt.plan.nativeSessionsAllowed"].map((id) => status(ctx, id)).join("")}
    ${step.wrongLink ? '<p class="status-bad">This link is for an earlier request. Open the current request in the inbox.</p>' : ""}
    ${step.denied ? '<p class="status-bad">A reviewer declined this plan. Check the reason and revise the project.</p>' : ""}
    ${registryHoldHtml(ctx)}
    ${step.drifted ? '<p class="status-bad">A policy or resource changed. Check the new settings and get a fresh review in Adapt.</p>' : declaredStorageHtml(storage)}
    <div class="row wrap">${view.actionButton(request ? "Re-open the plan review" : "Open the plan review", "open-effect", openable,
      `data-gate="${esc(step.retry ?? completion?.gateId ?? "")}"`)}
      ${step.canRetry ? view.actionButton("Retry activation", "retry-activation",
        ctx.allowed.openEffect, `data-gate="${esc(step.retry)}" data-completion-pin="${esc(view.completionPin(ctx, { gateId: step.retry }))}"`, step.id) : ""}</div>
    ${currentRequest ? `<details class="a4-record" data-a4-open="activation:request"><summary>Review request ID</summary><code>${esc(request[0])}</code></details><label>Decision reason <textarea name="engine-reason" rows="2" maxlength="1000"></textarea></label>
      <div class="row wrap">${decideButtons(ctx, request[0], request[1])}</div>` : ""}
    ${status(ctx, "effects.failed")}
    <details class="a4-record" data-a4-open="activation:checks"><summary>Checks before staging</summary>
      <h4>Lifecycle bridge (testing → staging)</h4>${table(["Control", "Status"], coded(itemOf(ctx, "lifecycle_bridge"), "BRIDGE")
      .map(([control, state]) => [`<code>${esc(control)}</code>`, `<code>${esc(state)}</code>`]), "Not evaluated.")}
    ${status(ctx, "lifecycle_bridge")}</details>`;
}

/** The conformance statement: counts and the five dimensions per control, never a percentage; owner-settled ones stay unresolved. */
function renderConformance(ctx) {
  const conformance = specOf(ctx).review?.conformance;
  if (!isObject(conformance)) return `<p class="muted">Review records the control results.</p>${status(ctx, "conformance_statement")}`;
  const settled = itemOf(ctx, "plan_unresolved")?.acknowledged;
  const deferred = itemOf(ctx, "plan_activated")?.acknowledged;
  const rows = list(conformance.controls).map((control) => [`<code>${esc(control.controlId)}</code>`, `<code>${esc(control.planApplicability)}</code>`,
    `<code>${esc(control.dimensions?.evidence)}</code>`, `<code>${esc(control.dimensions?.result)}</code>`, `<code>${esc(control.dimensions?.enforcement?.state)}</code>`,
    `<code>${esc(control.dimensions?.review)}</code>`, `<code>${esc(control.claimKind)}</code>`, esc(control.notEvaluatedReason ?? "")]);
  return `<p class="muted">Counts: ${Object.entries(isObject(conformance.counts) ? conformance.counts : {}).map(([key, value]) => `${esc(key)} <code>${esc(value)}</code>`).join(" · ")}.
    Signed results <code>${esc(conformance.resultsPath)}</code> (at Review: ${conformance.status === "verified" ? "verified under this workspace's keys"
      : conformance.status === "not_evaluated" ? "not verified locally" : "integrity failure"}; checked again now: see the integrity item below).</p>
    ${table(["Control", "Applicability", "Evidence", "Result", "Enforcement", "Review", "Claim", "Not evaluated because"], rows, "No control.")}
    ${settled ? `<p class="muted">Owner out of scope (still unresolved): ${codes(coded(itemOf(ctx, "plan_unresolved"), "UNRESOLVED").map(([id]) => id))} by
      <code>${esc(settled.by)}</code>: ${esc(settled.reason)}</p>` : ""}
    ${deferred ? `<p class="muted">Activation deferred (another profile's active plan refuses it), acknowledged by <code>${esc(deferred.by)}</code>:
      ${esc(deferred.reason)}; the plan stays signed, not activated.</p>` : ""}
    ${["conformance_statement", "adapt.control_results_signature", "required_entries_satisfied"].map((id) => status(ctx, id)).join("")}`;
}

const buildOf = (ctx) => (isObject(specOf(ctx).build) ? specOf(ctx).build : null);
const factsOf = (ctx) => (isObject(specOf(ctx).understanding?.facts) ? specOf(ctx).understanding.facts : null);

/** The context plugin Build wrote and the probe: where it reaches (an in-process run, Studio native tasks since P2-37) and where it does not (a deployed agent). */
function renderContext(ctx) {
  const context = buildOf(ctx)?.context;
  // A probe records new evidence on the head revision, which supersedes an open approval request: once it has passed,
  // running it again while one is open is held.
  const { open, met } = view.currentGates(ctx.gates, "adapt", ctx.readiness);
  const passed = itemOf(ctx, "context_reaches_runtime_frame")?.status === "READY";
  const probeOffer = !(ctx.project.stage === "adapt" && ["built", "reviewed"].includes(ctx.project.step)) ? view.held("The probe runs after Build")
    : passed && (open ?? met) ? view.held("The probe already passed; running it again would supersede the open approval request.") : ctx.allowed.build;
  return `<p class="muted">Build writes your audience, market, sector, language, accessibility, data-handling and regulatory-note answers as one attributed
      context plugin (order 160), signed. An in-process run loads it, and a Studio native task started after Build loads it into its system prompt
      when its signature checks out (in a regulated workspace a plugin that does not verify refuses the task). A deployed agent does not load it. The probe sends one short message to the stand-in model and AMC checks that its signed record of that message
      holds the plugin's text. A4 sent that message itself to the stand-in model, so the probe's record is a made-up example, never an observation of
      a real agent, and the runtime writes no effective-policy receipt for a turn with no tool call. A workspace on the JSONL session store cannot record the probe: an owner acknowledges that instead.</p>
    ${isObject(context) ? `<p class="muted">Plugin <code>${esc(context.name)}</code> · sha256 <code>${esc(context.sha256)}</code> · source <code>${esc(context.source)}</code>
      · file <code>${esc(context.path)}</code></p>` : "<p class=\"muted\">No context plugin built yet.</p>"}
    <div class="row wrap">${view.actionButton("Run the context probe", "probe", isObject(context) ? probeOffer : view.held("Build writes the context plugin first"))}</div>
    ${["prompts_attributed", "context_reaches_runtime_frame", "context_probe_unavailable", "model_delivery", "context.native_delivery", "adapt.prompt_pack_signature"]
    .map((id) => status(ctx, id)).join("")}
    <p class="muted">A prompt pack is a signed Score resource; Studio native tasks load it into the system prompt when it verifies, and a deployed agent does not.</p>`;
}

/** The memory policy Build wrote, field by field with its source (answer or default); advisory, and the card says so. */
function renderMemory(ctx) {
  const memory = buildOf(ctx)?.memoryPolicy;
  const policy = isObject(memory?.policy) ? memory.policy : null;
  const sources = isObject(policy?.sources) ? policy.sources : {};
  const rows = policy === null ? [] : [["privacyClass", policy.privacyClass], ["allowedConsumers", list(policy.allowedConsumers).join(", ")],
    ["expiresAfterDays", policy.expiresAfterDays], ["reviewAfterDays", policy.reviewAfterDays], ["retentionTag", policy.retentionTag],
    ["spillCapBytes", policy.spillCapBytes], ["compaction.contextWindowTokens", policy.compaction?.contextWindowTokens ?? "off"]]
    .map(([field, value]) => [`<code>${esc(field)}</code>`, `<code>${esc(value)}</code>`, esc(sources[field] ?? (field.startsWith("compaction") || field === "spillCapBytes" ? "workspace" : ""))]);
  return `<p class="muted">Enforcement: <code>advisory</code>. ${esc(policy?.enforcementNote ?? "The reasoning-memory writer does not read this policy yet, so it limits nothing AMC stores.")}</p>
    ${policy === null ? "<p class=\"muted\">Build writes the memory policy from your answers.</p>"
      : `<p class="muted">File <code>${esc(memory.path)}</code> · sha256 <code>${esc(memory.sha256)}</code></p>${table(["Field", "Value", "From"], rows, "No field.")}`}
    ${status(ctx, "memory_policy_present")}`;
}

/** The station operating profile's dry run: each widening the current verified configs would take, and the digest an owner may accept. */
function renderPermissions(ctx) {
  const permissions = factsOf(ctx)?.permissions;
  if (!isObject(permissions)) return `<p class="muted">Understand compares the station's operating profile with your signed configs.</p>${status(ctx, "profile_no_widening")}`;
  return `<p class="muted">Station <code>${esc(permissions.station ?? "unknown")}</code>${permissions.profileSha256 ? ` · profile compared <code>${esc(permissions.profileSha256)}</code>` : ""}${
    permissions.error ? ` · <code>${esc(permissions.error)}</code>` : ""}. A4 compares the station's profile in memory: it writes, signs and activates none. An owner
      emits and reviews the profile, signs it (<code>amc domain apply --sign-profile</code>) and activates it (<code>--activate-profile</code>).</p>
    ${table(["Widening (activateOperatingProfile refuses it)"], list(permissions.widenings).map((entry) => [`<code>${esc(entry)}</code>`]), "No widening.")}
    ${permissions.wideningsSha256 && list(permissions.widenings).length > 0 ? `<p class="muted">To accept exactly these, a project owner answers
      <code>acceptWidenings</code> with <code>${esc(permissions.wideningsSha256)}</code>.</p>` : ""}
    ${list(permissions.notesDropped).length > 0 ? table([`Notes activation drops (the profile's controls replace these; not a widening)${
      Number.isInteger(permissions.notesDroppedTotal) ? `, showing ${list(permissions.notesDropped).length} of ${permissions.notesDroppedTotal}` : ""}`],
      list(permissions.notesDropped).map((entry) => [`<code>${esc(entry)}</code>`]), "") : ""}
    ${["profile_no_widening", "configs_trusted"].map((id) => status(ctx, id)).join("")}`;
}

/** Reporting-clock candidates: each NEEDS_CLASSIFICATION, with the table's review status and source flags verbatim; AMC decides none. */
function renderClocks(ctx) {
  const clocks = list(factsOf(ctx)?.clocks);
  const reviewStatus = clocks[0]?.reviewStatus;
  return `${reviewStatus ? `<p><strong>${esc(reviewStatus)}</strong></p>` : ""}
    ${table(["Clock", "Instrument", "Jurisdiction", "Deadline", "Condition", "Source verified", "Declared jurisdiction", "Status"], clocks.map((clock) => [
      `<code>${esc(clock.clockId)}</code>`, `${esc(clock.instrument)} ${esc(clock.article)}`, esc(clock.jurisdiction), esc(clock.deadline), esc(clock.condition),
      `<code>verified: ${esc(clock.source?.verified)}</code>${clock.source?.reason ? ` ${esc(clock.source.reason)}` : ""}`, `<code>${esc(clock.jurisdictionDeclared)}</code>`,
      `<code>${esc(clock.status)}</code>`]), "No reporting clock is listed for these stations.")}
    ${status(ctx, "clocks_classified")}`;
}

/** What the members declared about data and memory, beside what AMC enforces today (none or advisory, with the key that changes it). */
function renderDataHandling(ctx) {
  const declared = isObject(specOf(ctx).dataHandling) ? specOf(ctx).dataHandling : null;
  const shown = (value) => (Array.isArray(value) ? value.join(", ") : value) || "not stated";
  // Propose records whether redaction was confirmed for the declared classes ("enforced at redaction"). Only what is true today
  // is said: a field AMC does not enforce says so, with no promise about later versions.
  const enforcedWords = { none: "not enforced by AMC", advisory: "advice only: AMC does not enforce it" };
  const rows = declared === null ? [] : [["Data classes", declared.dataClasses?.length === 0 ? "None named by the owner" : declared.dataClasses, declared.dataClassesEnforcement ?? "none"], ["Residency", declared.residency, "none"],
    ["Retention", declared.retention, "none"], ["Processors", declared.processors, "none"],
    ["Memory policy", buildOf(ctx)?.memoryPolicy?.policy?.retentionTag, "advisory"]]
    .map(([field, value, enforced]) => [esc(field), esc(shown(value)), `${esc(enforcedWords[enforced] ?? enforced)} ${smallCode(enforced)}`]);
  return `${declared === null ? "<p class=\"muted\">Propose records what you declared about data handling.</p>"
    : table(["Declared", "Value", "Enforced by AMC"], rows, "Nothing declared.")}${status(ctx, "data_handling_declared")}`;
}

const stepCard = (step, note) => (ctx) => `<p class="muted">${esc(note)}</p><label>Your note <textarea name="content" rows="3" maxlength="65536"></textarea></label>
  <div class="row wrap">${view.actionButton(step === "build" ? "Build" : "Review", step, view.stepOffer(ctx.allowed[step], ctx, step))}</div>`;

export function register() {
  registerFirstStorage();
  registerStageCard("adapt", "conversation", renderConversation, "Conversation");
  registerStageCard("adapt", "applicability", renderApplicability, "Applicability");
  registerStageCard("adapt", "plan-diff", renderPlanDiff, "Plan diff");
  registerStageCard("adapt", "blockers", renderBlockers, "Blockers");
  registerStageCard("adapt", "build", stepCard("build", "Build signs the proposed plan; its review is filed when an owner opens the plan review at completion."), "Build");
  registerStageCard("adapt", "review", stepCard("review", "Review evaluates every requirement over the admitted evidence and records the signed control results."), "Review");
  registerStageCard("adapt", "context", renderContext, "Context plugin and probe");
  registerStageCard("adapt", "memory", renderMemory, "Memory policy");
  registerStageCard("adapt", "permissions", renderPermissions, "Permissions");
  registerStageCard("adapt", "clocks", renderClocks, "Reporting clocks");
  registerStageCard("adapt", "data-handling", renderDataHandling, "Data handling: declared and enforced");
  registerStageCard("adapt", "activation", renderActivation, "Plan activation");
  registerStageCard("adapt", "conformance", renderConformance, "Conformance statement");
  registerStageAction("adapt", "probe", ({ headBinding, projectPath }) => ({ label: "Run the context probe", path: projectPath("/stages/adapt/probe"), body: headBinding() }));
  registerStageAction("adapt", "reopen-adapt", ({ value, headBinding, projectPath }) => {
    const reason = value("reopen-reason");
    if (!reason) throw new Error("Explain why the plan needs another review. Nothing was sent.");
    return { label: "Reopen Adapt", path: projectPath("/reopen"), body: { ...headBinding(), toStage: "adapt", reason },
      clears: ["activation:reopen-reason"] };
  });
  registerStageAction("adapt", "retry-activation", ({ button, headBinding, projectPath, state }) => {
    const step = planStep(state);
    const gateId = step.retry;
    if (!step.canRetry || state.project.hold || gateId !== button.dataset.gate ||
      button.dataset.completionPin !== view.completionPin(state, { gateId })) {
      throw new Error("The project changed. Check the current plan review before trying again. Nothing was sent.");
    }
    return { label: "Retry activation", path: projectPath("/stages/adapt/complete"), body: { gateId, ...headBinding() } };
  });
  registerStageAction("adapt", "open-effect", ({ button, headBinding, projectPath }) => {
    if (!button.dataset.gate) throw new Error("No approved completion gate is shown. Refresh first. Nothing was sent.");
    return { label: "Open the plan review", path: projectPath(`/stages/adapt/effects/${EFFECT}/open`), body: { gateId: button.dataset.gate, ...headBinding() } };
  });
  registerStageAction("adapt", "decide-engine", ({ button, value, projectId, me }) => {
    const reason = value("engine-reason");
    if (!reason) throw new Error("Write a decision reason first. Nothing was sent.");
    return { label: button.dataset.verb === "deny" ? "Deny" : "Approve",
      ...engineDecision(projectId, button.dataset.approval, button.dataset.verb, reason, button.dataset.digest),
      got: () => rememberDecided(button.dataset.approval, me?.username) };
  });
}
