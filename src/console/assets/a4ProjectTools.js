// These controls open the existing workflows. No action here grants an approval or publishes an agent.
import { stamp } from "./look/dates.js";
import { esc, stageTitle, desktopPreview, windowsPreview } from "./a4Html.js";
import { activeDraft, activeProject, canCreate, historyOnly, isOwner } from "./a4Who.js";
import { releaseBlocked, releaseEvidence } from "./a4Journey.js";
import { icon } from "./iconSet.js";
import { STAGES, STAGE_PLAIN } from "./a4View.js";
import { reportedLevel } from "./firstScore.js";

export const projectActions = [["test", "Test", "run"], ["score", "Score", "score"], ["tune", "Tune", "steer"], ["deploy", "Deploy", "shield"]];
export const canAssess = ctx => activeProject(ctx.project) && canCreate(ctx.me, ctx.options);
const stageLink = (project, stage, label) => `<a href="./a4Project?project=${encodeURIComponent(project.projectId)}&amp;stage=${stage}">${label}</a>`;
const scoreScope = project => `agent=${encodeURIComponent(project.agentId)}&amp;project=${encodeURIComponent(project.projectId)}&amp;tool=score`;
const recordTask = (project, label) => `<a href="./native-tasks?${scoreScope(project)}">${label}</a>`;

export function projectTools({ project }) {
  if (!project.agentId || !project.projectId) return "";
  return `<div class="a4-tools">
    <div class="a4-scope"><strong>A4</strong><span>Agent <code>${esc(project.agentId)}</code></span>${project.industryPack
      ? `<span>Pack <code>${esc(project.industryPack.id)}</code></span>` : ""}<span>Record ${esc(project.revisionNo)}</span></div>
    <div class="a4-tool-row" role="group" aria-label="Agent actions">${projectActions.map(([id, label, mark]) =>
      `<button type="button" class="secondary" data-project-tool="${id}" aria-expanded="false" aria-controls="a4ToolPanel">${icon(mark)}${label}</button>`).join("")}</div>
    <div id="a4ToolPanel" role="region" aria-label="Selected agent action" hidden></div>
  </div>`;
}

export function toolPanel(ctx, tool, changeDraft) {
  const { project, me } = ctx;
  const id = encodeURIComponent(project.projectId);
  const own = canAssess(ctx) && isOwner(me) && me.userId && project.createdByKey === "LOCAL_USER:" + me.userId;
  const draft = own && activeDraft(project);
  const link = `./a4?try=1&amp;project=${id}`;
  if (tool === "deploy") return deploymentPanel(ctx);
  if (!activeProject(project)) return `<p>This project is ${project.hold ? "on hold" : "inactive"}. Review the saved project records below.</p>`;
  if (tool === "test") {
    if (own && project.approvedExample && !project.deployedReleaseId) return `<h3>Test the approved plan</h3><p>Use the model and limits in the plan. Review the example before running it.</p>
      <a href="${link}">Open the approved example</a>`;
    if (draft) return `<h3>Try a fictional case</h3><p>Review the instructions, model, example and checks. Compare the reply with the original facts before relying on the result.</p>
      <a href="${link}">${project.revisionNo ? "Open tests and previous runs" : "Set up a first test"}</a>`;
    const separate = canAssess(ctx) && historyOnly(project);
    return `<h3>Test this agent</h3>
      ${own && separate ? `<p>${project.deployedReleaseId ? "This project has a recorded release. " : ""}<a href="${link}">View earlier tests</a></p>` : ""}
      ${separate ? `<p>Try a fictional case in a separate task for this agent. Choose the model and review its permissions before running it. This task does not use the project’s example approval or start a deployment.</p>
        <p>${recordTask(project, "Set up a separate task")}</p>`
        : "<p>The project owner can try an active Aspire draft or an approved local example.</p>"}
      <p>${stageLink(project, "assemble", "Review the build session")} · ${stageLink(project, "adapt", "Check the operating rules")}</p>`;
  }
  if (tool === "tune") {
    const atHead = ctx.stage === project.stage && ctx.allowed?.ask?.allowed;
    return `<h3>Change one thing at a time</h3>
      <p>Use the same case and checks to retest. A saved change starts a new version and can require fresh approvals. Earlier records stay in the project.</p>
      <div class="a4-actions">${draft && atHead ? `<a href="${link}&amp;tune=1">Edit the job and retest</a>` : ""}
      ${atHead && canAssess(ctx) ? '<button type="button" class="secondary" data-a4-go="[data-card=conversation] form[data-a4-answers] :is(textarea,input,select)">Edit stage answers</button>'
        : stageLink(project, project.stage, "Review the current stage")}
      ${stageLink(project, "assemble", "Review model and tools")} ${stageLink(project, "adapt", "Review rules and limits")}</div>
      ${changePanel(ctx, changeDraft)}`;
  }
  return "";
}

// A reachable destination does not identify the package there. Keep operator,
// probe and expert review separate even if the owner acknowledged a gap.
function deploymentPanel({ project, stage, readiness, headReadiness }) {
  const here = stage === "activate";
  const review = here ? readiness : project.stage === "activate" ? headReadiness : null;
  const item = id => review?.items?.find(row => row.id === id);
  const local = item("deployment.same_host")?.status !== "READY" && (desktopPreview() || windowsPreview());
  const hostBlocked = local || releaseBlocked(review);
  const topology = item("deployment.topology")?.reasonCodes ?? [];
  const tagOnly = item("deployment.image_pinned")?.reasonCodes?.includes("IMAGE_TAG_ONLY");
  const qualification = topology.includes("TOPOLOGY_QUALIFIED_LOCALLY_ONLY") ? "Helm has only passed local checks. CI qualification is pending."
    : topology.includes("TOPOLOGY_NOT_QUALIFIED") ? "Compose qualification is pending." : "";
  const { receipt, environment } = releaseEvidence(project, review);
  const probe = item("deployment.amc_check");
  const target = environment === "staging" ? "Staging" : environment === "production" ? "Production" : "Environment unconfirmed";
  const earlier = project.deployedReleaseId === project.baseReleaseId;
  const pending = item("regulatory_sources_status")?.reasonCodes?.includes("EXPERT_REVIEW_PENDING");
  const operator = receipt?.status === "READY" && receipt.reasonCodes?.includes("SELF_REPORTED") ? "Reported success"
    : receipt?.status === "BLOCKED" ? "Receipt blocked" : receipt?.reasonCodes?.includes("RECEIPT_NOT_SUCCEEDED") ? "Reported a problem" : "Awaiting receipt";
  const earlierFailure = probe?.reasonCodes?.some(code => code.startsWith("FAILED_CHECK:"));
  const check = earlierFailure ? "No confirmed check"
    : probe?.reasonCodes?.includes("AMC_CHECK_FAILED") ? "Check failed"
    : probe?.status === "BLOCKED" ? "Check blocked"
    : probe?.status === "READY" && probe.reasonCodes?.includes("AMC_CHECK_PASSED") ? "Check passed"
    : probe?.reasonCodes?.includes("DEPLOYMENT_IDENTITY_NOT_EVALUATED") ? "Reachable, identity unconfirmed" : "No confirmed check";
  return `<h3>Review deployment</h3>
    ${project.hold ? "<p>This project is on hold.</p>" : ""}
    ${hostBlocked ? `<p><strong>Deployment unavailable here.</strong> This Studio cannot deploy to a different host.
      ${local ? "Start the project on the Compose or Helm installation where it will run. You can still test and score agents on this device."
        : "Use the installation that built the agent. Start the project on the Compose or Helm installation you intend to use if the target must change."}</p>` : ""}
    <p>Activate checks the release, approvals and target. ${hostBlocked ? "An operator must apply the approved plan." : "An operator runs the approved plan on the same Compose or Helm installation that built the agent."} A higher score cannot authorize release.</p>
    ${project.deployedReleaseId ? `<p>${earlier ? "Earlier production release" : "Recorded production release"} <code>${esc(project.deployedReleaseId)}</code></p>` : ""}
    ${receipt || probe ? `<p><strong>Current cycle · ${target}</strong></p>
      <dl class="a4-release-evidence"><div><dt>Operator report</dt><dd>${operator}</dd></div>
      <div><dt>AMC check</dt><dd>${check}</dd></div></dl>
      ${earlierFailure ? "<p>An earlier check failed and still blocks release. Check this receipt again after the operator resolves the issue.</p>" : ""}` : ""}
    ${pending ? "<p><strong>Expert review pending.</strong> An owner’s acknowledgement does not establish that a specialist reviewed the rules.</p>" : ""}
    ${tagOnly || qualification ? `<details class="a4-settings" data-a4-open="deployment-checks"><summary>Deployment checks</summary>
      ${qualification ? `<p>${qualification}</p>` : ""}
      ${tagOnly ? "<p>The plan specifies an image tag. Confirm the exact image digest with your operator before rollout. A reachable service can be running a different build.</p>" : ""}
    </details>` : ""}
    <div class="a4-actions">${here ? '<button type="button" class="secondary" data-a4-go="[data-card=release] [data-a4-action=load-views]">Go to release records</button>'
      : `<a href="./a4Project?project=${encodeURIComponent(project.projectId)}&amp;stage=activate&amp;tool=deploy">Review Activate and its requirements</a>`}
      ${stageLink(project, "adapt", "Check the operating rules")}</div>`;
}

// Only the server's live permission for the current stage can offer an owner transition.
function changeChoices(ctx) {
  const { project, stage, me, allowed } = ctx;
  if (stage !== project.stage || !canAssess(ctx) || !isOwner(me) || !Number.isSafeInteger(project.headSeq)) return [];
  if (project.deployedReleaseId && stage === "activate") {
    if (allowed?.tune?.allowed !== true) return [];
    return [
      { id: "capabilities", name: "Model, tools or capabilities", change: { capabilityChange: true },
        description: "AMC will start in Assemble to review the build and its tools." },
      { id: "rules", name: "Operating rules or limits only", change: { capabilityChange: false },
        description: "AMC will start in Adapt, or in Assemble if the build changed or cannot be matched." }
    ];
  }
  if (allowed?.reopen?.allowed !== true) return [];
  return STAGES.slice(0, STAGES.indexOf(stage)).map(id => ({
    id, name: stageTitle(id) + " · " + STAGE_PLAIN[id], change: { toStage: id },
    description: "AMC will return the project to " + stageTitle(id) + " for a new review."
  }));
}

// Capture the exact target, reason and project version the owner reviews.
export function projectChange(ctx, target, reason) {
  const choice = changeChoices(ctx).find(row => row.id === target);
  if (!choice || !reason?.trim() || reason.length > 2000) return null;
  const { projectId, headSeq, deployedReleaseId, revisionNo } = ctx.project;
  const reopen = choice.change.toStage;
  return { projectId, revisionNo, release: deployedReleaseId, choice, path: reopen ? "/reopen" : "/tune",
    label: reopen ? "Reopen " + stageTitle(reopen) : "Start tuning cycle",
    body: { ...choice.change, reason: reason.trim(), expectedHeadSeq: headSeq } };
}

function changePanel(ctx, draft) {
  const choices = changeChoices(ctx);
  if (!choices.length) return "";
  const release = ctx.project.deployedReleaseId;
  const title = release && ctx.stage === "activate" ? "Tune a deployed agent" : "Reopen an earlier stage";
  const plan = draft?.review;
  return `<div class="a4-change">
    <h4>${title}</h4>
    ${release ? `<p>Current release <code>${esc(release)}</code> stays in place. This step does not deploy a replacement.</p>` : ""}
    ${plan ? `<div role="group" aria-labelledby="a4ChangeHeading">
      <h4 id="a4ChangeHeading" tabindex="-1">Review change · Version ${esc(plan.revisionNo)}</h4>
      <p><strong>${esc(plan.choice.name)}</strong> · ${esc(plan.choice.description)}</p>
      <p class="a4-change-reason">${esc(plan.body.reason)}</p>
      <p>Open approval requests will be superseded. Review the updated work and request fresh approvals before release.</p>
      <div class="a4-actions"><button type="button" class="secondary" data-change="edit">Edit change</button>
        <button type="button" data-a4-action="apply-change">${esc(plan.label)}</button></div>
    </div>` : `<p>Choose what to change. AMC will show the effect before you confirm.</p>
      <label>${release && ctx.stage === "activate" ? "What will change?" : "Stage to reopen"}
        <select id="a4ChangeTarget"><option value="">Choose one</option>
          ${choices.map(row => `<option value="${esc(row.id)}"${draft?.target === row.id ? " selected" : ""}>${esc(row.name)}</option>`).join("")}</select></label>
      <label for="a4ChangeReason">Reason for change</label>
      <textarea id="a4ChangeReason" rows="2" maxlength="2000" placeholder="What needs to improve, and how will you check it?">${esc(draft?.reason ?? "")}</textarea>
      <p class="muted">Your reason will be recorded. Leave out secrets and personal data.</p>
      <p role="alert" id="a4ChangeError" hidden></p>
      <button type="button" class="secondary" data-change="review">Review change</button>`}
  </div>`;
}

const validLevel = n => Number.isFinite(n) && n >= 0 && n <= 5;
export const assessmentWindows = ["7d", "14d", "30d"];
export function evidencePeriod(row) {
  if (!Number.isFinite(row?.windowStartTs) || !Number.isFinite(row?.windowEndTs)) return;
  const name = (row.windowEndTs - row.windowStartTs) / 86_400_000 + "d";
  return assessmentWindows.includes(name) ? name : undefined;
}
export function windowNote(latest, period, version) {
  if (!latest) return "";
  const differences = [];
  if (period !== evidencePeriod(latest)) differences.push("a different window");
  if (version && version !== latest.questions) differences.push("a different question set");
  return differences.length ? "This uses " + differences.join(" and ") + " from the last assessment. AMC will save the result without a comparison." : "";
}

// Studio owns the available sets and the default. Do not guess when the list is incomplete.
export function assessmentMenu(sets, preferred) {
  if (!Array.isArray(sets) || !sets.length || !sets.every(row => typeof row?.version === "string" && row.version.trim()
    && typeof row.title === "string" && row.title.trim() && Number.isSafeInteger(row.questionCount) && row.questionCount > 0
    && typeof row.default === "boolean")) return;
  const defaults = sets.filter(row => row.default);
  if (defaults.length !== 1 || new Set(sets.map(row => row.version)).size !== sets.length) return;
  const selected = sets.find(row => row.version === preferred) ?? defaults[0];
  const dimensions = Array.isArray(selected.dimensions) ? selected.dimensions.map(row => row?.title).filter(Boolean) : [];
  return { sets, version: selected.version, title: selected.title, description: dimensions.join(" · ") };
}

const observationNames = new Map([
  ["tool-call-allowed", "successful allowed tool calls"], ["tool-call-denied", "denied tool calls"],
  ["tool-call-outcome", "recorded tool outcomes"], ["delegation-settled", "delegations closed with a restricted scope"],
  ["native-step-tool-admitted", "tool requests admitted at a native task step"],
  ["native-step-tool-refused", "requests refused at a native task step"],
  ["anchored-sampling", "a reviewer-signed sample of those records tied to a verified checkpoint"],
  ["independent-attestation", "a verified independent attestation from a pinned issuer for the configured scope"]
]);

const denialNote = "The tool audit log must show <code>TOOL_CALL_DENIED</code>. A reviewer’s decision alone does not count.";

// This guide belongs to the next selected bank, never to a saved result. Older
// servers can omit it without losing the ability to run or compare assessments.
export function assessmentGuide(menu, period = "14d") {
  const set = menu.sets.find(row => row.version === menu.version);
  const { canReach, questions } = set?.levelReach ?? {};
  const text = value => typeof value === "string" && value.trim();
  const minimum = n => Number.isSafeInteger(n) && n > 0;
  const validCheck = (check, i) => check?.level === i + 2
    && [check.minEvents, check.minSessions, check.minDistinctDays].every(minimum)
    && Array.isArray(check.requires) && check.requires.length && check.requires.every(text);
  if (!canReach || canReach.L0 !== set.questionCount || !Number.isSafeInteger(canReach.L1)
    || canReach.L1 > set.questionCount || !Array.isArray(questions) || questions.length > canReach.L1
    || !questions.every(q => text(q?.id) && text(q.title) && Array.isArray(q.checks)
      && q.checks.length && q.checks.length <= 4 && q.checks.every(validCheck))
    || new Set(questions.map(q => q.id)).size !== questions.length
    || [2, 3, 4, 5].some(n => canReach["L" + n] !== questions.filter(q => q.checks.length >= n - 1).length)) return "";
  const count = (n, unit) => n + " " + unit + (n === 1 ? "" : "s");
  const required = check => check.requires.map(id => esc(observationNames.get(id) ?? id)).join(" and ");
  const thresholds = check => [count(check.minEvents, "event"), count(check.minSessions, "session"),
    count(check.minDistinctDays, "distinct UTC date")].join(" · ");
  // A rolling N-day window can touch parts of N+1 UTC dates.
  const days = parseInt(period, 10);
  const warnings = new Set(questions.flatMap(q => q.checks.filter(c => c.minDistinctDays > days + 1)
    .map(c => `Level ${c.level} requires ${c.minDistinctDays} distinct UTC dates. The ${days}-day window is too short.`)));
  return `<summary id="a4GuideTitle">Level 2 checks · ${canReach.L2} of ${count(set.questionCount, "question")}</summary>
    <p>These limits describe the full question set before exclusions. Your agent’s result depends on the evidence in the selected window.</p>
    ${[...warnings].map(message => `<p><strong>${message}</strong></p>`).join("")}
    ${questions.length ? `<p>Choose a question relevant to your work. Above Level 1, AMC needs records for this agent with verified writer signatures, outside the system session.</p>
    <ul class="a4-level-checks">${questions.map(q => `<li><strong>${esc(q.title)}</strong>
      <div>Look for ${required(q.checks[0])}.</div>
      ${q.checks[0].requires.includes("tool-call-denied") ? `<div>${denialNote}</div>` : ""}
      <div class="muted">${thresholds(q.checks[0])}</div>
      <div><code>${esc(q.id)}</code> · Full set maximum · Level ${q.checks.length + 1}</div></li>`).join("")}</ul>
    <p>Counts are minimums. Each level also requires all earlier checks to pass.</p>` : ""}
    ${questions.filter(q => q.checks.length > 1).map(q => `<div class="a4-higher-checks">
      <strong>Beyond Level 2 · ${esc(q.title)}</strong>
      ${q.checks.slice(1).map(check => `<p><b>Level ${check.level}</b> · ${required(check)}<br>
        <span class="muted">${thresholds(check)}</span></p>`).join("")}</div>`).join("")}`;
}

function assessmentSettings(menu, period) {
  const guide = assessmentGuide(menu, period);
  return `<details class="a4-settings" data-a4-open="assessment-settings"><summary>Assessment settings · <span id="a4SetTitle">${esc(menu.title)}</span></summary>
    <label for="a4QuestionSet">Question set</label>
    <select id="a4QuestionSet" aria-describedby="a4Dimensions a4WindowNote">${menu.sets.map(row =>
      `<option value="${esc(row.version)}"${menu.version === row.version ? " selected" : ""}>${esc(row.title)} · ${row.questionCount} questions</option>`).join("")}</select>
    <p class="muted" id="a4Dimensions">${esc(menu.description)}</p>
    <p>Keep the same questions and time window to compare results. The industry pack does not change the scoring weights.</p>
  </details>
  <details id="a4LevelGuide" data-a4-open="assessment-guide" class="a4-settings"${guide ? "" : " hidden"}>${guide}</details>`;
}
function comparable(comparison, level, runId) {
  return comparison?.kind === "comparable" && !!comparison.previousRunId && comparison.previousRunId !== runId
    && validLevel(level) && validLevel(comparison.previousLevel) && comparison.delta === level - comparison.previousLevel;
}
function comparisonText(comparison, level, runId) {
  if (!comparison) return "This is the first assessment on file.";
  if (comparison.kind === "unavailable") return "No comparison. An unsigned preview prevents a reliable comparison with the previous assessment.";
  if (comparison.kind === "scope") return "No comparison. The assessments used different questions or settings, or the saved scope is incomplete.";
  if (!comparable(comparison, level, runId)) return "Comparing maturity levels requires two eligible assessments with the same settings.";
  const change = Math.abs(comparison.delta);
  const trend = change === 0 ? "Unchanged" : (comparison.delta > 0 ? "Up " : "Down ") + (change < .005 ? "less than 0.01" : change.toFixed(2));
  return `${trend} from ${comparison.previousLevel.toFixed(2)}. The evidence windows may overlap.`;
}
function areaTable(comparison, level, runId) {
  if (!comparable(comparison, level, runId) || !Array.isArray(comparison.areas) || !comparison.areas.length
    || comparison.areas.some(area => !area?.name || !validLevel(area.previous) || !validLevel(area.current))) return "";
  return `<details class="a4-areas"><summary>Compare by area</summary>
    <table aria-label="Level out of five by area"><thead><tr><th scope="col">Area</th><th scope="col">Earlier</th><th scope="col">Latest</th></tr></thead>
    <tbody>${comparison.areas.map(area => `<tr><th scope="row">${esc(area.name)}</th><td>${area.previous.toFixed(2)}</td><td>${area.current.toFixed(2)}</td></tr>`).join("")}</tbody></table></details>`;
}
function savedShortfall(gap) {
  if (!gap) return "";
  const { events, minEvents, sessions, minSessions, dates, minDates, missing } = gap;
  if (![events, minEvents, sessions, minSessions, dates, minDates].every(n => Number.isSafeInteger(n) && n > 0)
    || sessions > events || dates > events || ![undefined, "denied", "allowed"].includes(missing)
    || (!missing && events >= minEvents && sessions >= minSessions && dates >= minDates)) return "";
  const progress = (value, minimum, label) => value > minimum
    ? `${value} ${label} (minimum ${minimum})` : `${value} of ${minimum} ${label}`;
  const line = [progress(events, minEvents, "events"), progress(sessions, minSessions, "sessions"),
    progress(dates, minDates, "UTC dates")].join(" · ");
  const extra = missing === "denied" ? `The check also needs a denied tool call. ${denialNote}`
    : missing === "allowed" ? "The check also needs a successful allowed tool call."
    : events >= minEvents && sessions >= minSessions && dates < minDates
      ? "Another session on the same UTC date cannot fill this gap." : "";
  return `<div class="a4-shortfall"><div>${line}</div>${extra}</div>`;
}

function questionNames(rows, count, showGaps = false) {
  const names = Array.isArray(rows) ? rows.filter(item => item?.title && item.id).slice(0, Math.min(count, 3)) : [];
  if (!names.length) return "";
  const gaps = names.map(item => showGaps ? savedShortfall(item.observationGap) : "");
  return (count > names.length ? "<p>Examples from this assessment</p>" : "") +
    (gaps.some(Boolean) ? "<p>In the saved assessment, some Level 2 checks needed more evidence. The counts include only qualifying activity. Keep access controls in place.</p>" : "") +
    `<ul>${names.map((item, i) => `<li>${esc(item.title)} · <code>${esc(item.id)}</code>${gaps[i]}</li>`).join("")}</ul>`;
}

function coverageChanges(change, prior, matched, total) {
  const { gained, lost, gains, losses } = change ?? {};
  if (!Number.isSafeInteger(gained) || !Number.isSafeInteger(lost) || gained < 0 || lost < 0
    || gained > Math.min(matched, total - prior) || lost > Math.min(prior, total - matched)
    || gained - lost !== matched - prior || !(gained || lost)) return "";
  return `<details><summary>What changed · ${gained} gained · ${lost} lost</summary>
    ${lost ? `<p>Questions that lost matching evidence · ${lost}</p>${questionNames(losses, lost)}` : ""}
    ${gained ? `<p>Questions that gained matching evidence · ${gained}</p>${questionNames(gains, gained)}` : ""}
    <p class="muted">Evidence can age out of the selected window. Review the records before attributing a change to your edits.</p>
  </details>`;
}

function coverageHtml(row, comparison) {
  const { matched, total, gap, examples } = row.coverage ?? {};
  if (!["READY", "LIMITED", "INSUFFICIENT_EVIDENCE"].includes(row.evidenceStatus)
    || !Number.isSafeInteger(matched) || !Number.isSafeInteger(total) || total < 1 || matched < 0 || matched > total) return "";
  // The signed hint can combine a practical action with targets for several levels.
  const action = typeof gap?.hint === "string" ? gap.hint.split(/ Target L[1-5]: /, 1)[0] : "";
  const prior = comparison?.previousMatched;
  const baseline = Number.isSafeInteger(prior) && prior >= 0 && prior <= total && comparison.previousRunId
    && comparison.previousRunId !== row.runId && ["withheld", "comparable"].includes(comparison.kind);
  const matches = questionNames(examples, matched, true);
  return `<p>${matched} of ${total} questions matched evidence.</p>
    ${baseline ? `<p class="muted">Previous coverage was ${prior} of ${total}. Coverage alone cannot establish maturity.</p>` : ""}
    ${baseline ? coverageChanges(comparison.coverageChange, prior, matched, total) : ""}
    ${matches ? `<details data-a4-open="assessment-matches"><summary id="a4MatchesTitle">What matched</summary>${matches}</details>` : ""}
    ${matched < total && gap?.id && gap.title && action ? `<details><summary>Explore an evidence gap</summary>
      <p><strong>${esc(gap.title)}</strong> · <code>${esc(gap.id)}</code></p>
      <p>AMC found no matching evidence for this question. Use the saved guidance to plan a test.</p>
      <p class="a4-gap-hint">${esc(action)}</p>
      ${action === gap.hint ? "" : `<details><summary>Full recorded guidance</summary><p>${esc(gap.hint)}</p></details>`}
    </details>` : ""}`;
}

export function assessmentClaim(row) {
  if (typeof row?.claimLabel !== "string") return null;
  return reportedLevel(row) !== null || ["fail", "not_evaluated"].includes(row.statusDimensions?.result) ? row : null;
}

function reportHtml(row, comparison, project, canRun) {
  const level = reportedLevel(row);
  const missing = row.evidenceStatus === "INSUFFICIENT_EVIDENCE" && Array.isArray(row.reasons)
    && row.reasons.includes("NO_ACCEPTED_EVIDENCE") && row.reasons.every(code => code === "NO_ACCEPTED_EVIDENCE" || code === "LOW_INTEGRITY");
  const unverified = row.evidenceStatus === "UNVERIFIED" || row.reasons?.includes("ARTIFACT_VERIFICATION_FAILED");
  const weak = row.evidenceStatus === "INSUFFICIENT_EVIDENCE" && row.reasons?.length === 1 && row.reasons[0] === "LOW_INTEGRITY";
  const guidance = missing ? "Use an authorized task with tool calls AMC can perform or verify. A reply alone cannot supply that evidence. Check what each question accepts, then reassess."
    : weak ? "Review the evidence gap and check which actions AMC could verify. Use an authorized task to test another capability, then assess again. Repeating the same task may add no new evidence."
    : row.nextStep;
  const origin = row.claimKind === "observed" ? "Observed" : "Independently reviewed";
  const date = ts => Number.isFinite(ts) ? esc(stamp(ts)) : "Unknown date";
  const suggestions = Array.isArray(row.suggestions) ? row.suggestions.slice(0, 3) : [];
  return `<div class="a4-assessed">
    <div><span class="muted">Last assessment · ${date(row.ts)}</span>
    <h4>${level === null ? "No maturity level" : `${level.toFixed(2)} <small>/ 5 · layer average</small>`}</h4>
    <p>${level === null ? "" : origin + " · "}${esc(row.label)}</p>
    ${unverified ? "<p>The assessment was recorded. AMC could not verify the evidence it used.</p>" : coverageHtml(row, comparison)}
    <p class="muted">${comparisonText(comparison, level, row.runId)}</p>
    ${level === null ? "" : `<a href="./agent?${scoreScope(project)}">Review layers and gaps</a>`}</div>
    <div><strong>Next step</strong><p>${esc(guidance)}</p>
      ${canRun && (missing || weak) ? `<p>${recordTask(project, "Record a task for this agent")}</p>` : ""}
    ${suggestions.length ? `<details><summary>${level === null ? "Evidence to collect" : "Suggested improvements"}</summary>
      <ul>${suggestions.map(text => `<li>${esc(text)}</li>`).join("")}</ul></details>` : ""}
    <details><summary>How AMC assessed this agent</summary>
      <p>${esc(assessmentClaim(row)?.claimLabel || "No confirmed claim for this assessment.")}</p>
      <p>${date(row.windowStartTs)} to ${date(row.windowEndTs)} · Method ${esc(row.method || "unknown")} · Questions ${esc(row.questions || "unknown")}</p>
      ${row.activity ? `<p><strong>Agent activity excludes audit entries</strong><br>Recorded ${esc(row.activity.events)} event${row.activity.events === 1 ? "" : "s"} in ${esc(row.activity.sessions)} session${row.activity.sessions === 1 ? "" : "s"}.</p>` : ""}
      ${row.evidence ? `<p><strong>All records including audit entries</strong><br>Observed ${esc(row.evidence.observed)} · Attested ${esc(row.evidence.attested)} · Self-reported ${esc(row.evidence.selfReported)}</p>` : ""}
      <p>Run <code>${esc(row.runId)}</code>${comparison?.previousRunId ? `<br>Earlier run <code>${esc(comparison.previousRunId)}</code>` : ""}</p>
      <p>AMC checked the local seals and ledger entries. A seal confirms record integrity. Correctness and compliance need separate review.</p>
    </details></div>${areaTable(comparison, level, row.runId)}</div>`;
}

export function scorePanel(ctx, response, window = "14d", menu) {
  const { project } = ctx;
  const refresh = '<button class="secondary" type="button" data-assess="refresh">Check history</button>';
  if (response?.agentId === project.agentId && response.state === "untrusted" && response.reason === "MONITOR_UNPINNED") {
    return `<h3>No maturity level</h3><p>This workspace needs a trusted monitor key. Ask the operator to compare the key with the fingerprint recorded at setup, then run <code>amc trust pin-monitor</code> in this workspace.</p>${refresh}`;
  }
  if (response?.agentId !== project.agentId || (response.state !== "empty" && response.state !== "setup"
    && (response.state !== "reported" || !response.latest?.runId))) {
    return `<h3>Assessment unavailable</h3><p>AMC could not confirm the history for this agent. Check the workspace and run records before trying again.</p>${refresh}`;
  }
  if (response.state === "setup") return `<h3>Build the agent profile first</h3>
    <p>Finish the Build step in Aspire to give this agent an assessment profile. You can test the draft before it has a score.</p>
    <div class="a4-actions">${stageLink(project, "aspire", "Review Aspire")} ${refresh}</div>`;
  const canRun = canAssess(ctx);
  return `<h3>Agent maturity</h3>
    ${response.state === "reported" ? reportHtml(response.latest, response.comparison, project, canRun) : "<p>No assessment yet for this agent.</p>"}
    <p>AMC scores this agent’s recorded evidence across projects. Example wording checks and a pack choice alone cannot establish maturity or compliance.</p>
    ${canRun ? menu ? `<p class="muted">An assessment saves a diagnostic report in this workspace. It makes no model request.</p>${assessmentSettings(menu, window)}`
      : "<p>Questions unavailable. Choose Check history to load the supported question sets before starting.</p>"
      : '<p class="muted">An owner or operator can assess an active agent in a writable workspace.</p>'}
    <div class="a4-actions">${canRun && menu ? `<label>Evidence window <select id="a4ScoreWindow" aria-describedby="a4WindowNote">${assessmentWindows.map(period =>
      `<option value="${period}"${period === window ? " selected" : ""}>Last ${parseInt(period,10)} days</option>`).join("")}</select></label>
      <button type="button" data-assess="run">Run assessment</button>` : ""}${refresh}</div>
    ${canRun && menu ? `<p class="muted" id="a4WindowNote" role="status">${windowNote(response.latest, window, menu.version)}</p>` : ""}`;
}
