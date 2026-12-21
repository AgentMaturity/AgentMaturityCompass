import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { industryStarters } from "../../src/a4/industryStarters.js";
import { matchReplyRules } from "../../src/attest/replyTerms.js";
import { sampleReplies } from "../../scripts/website-starter-replies.mjs";
import { expect, test, vi } from "vitest";
import * as trial from "../../src/console/assets/a4TrialView.js";

const project = { projectId: "a4p_" + "a".repeat(32), name: "Clinic <desk>", agentId: "clinic", industryPack: {
  id: "digital-health-record", version: "2026.10", digest: "d".repeat(64)
} };
const task = { taskId: "e".repeat(64), sessionId: "saved", agentId: project.agentId, createdAt: 1700000000000,
  provider: "stub", state: "closed", revision: 1, maxSteps: 1, tools: "none", verification: "externally-anchored",
  history: { status: "authenticated" }, trial: { projectId: project.projectId, packDigest: project.industryPack.digest },
  turnEndReason: "complete", droppedEvents: 0 };
const events = [{ kind: "user", text: "Fictional input" }, { kind: "assistant", text: "Sample only. No AI model ran. <saved>" }];

test("a changed pack keeps an authenticated earlier reply and its evidence available without inheriting approval", () => {
  const html = trial.pastPack(project, [task], { task, events });
  expect(html).toContain("This pack changed");
  expect(html).toContain("2026.10");
  expect(html).toContain("Clinic &lt;desk&gt;");
  expect(html).toContain('href="./a4?try=1&amp;project=' + project.projectId + "&amp;task=" + task.taskId);
  expect(html).toContain("&lt;saved&gt;");
  expect(html).toContain("Sample only");
  expect(html).toContain('data-trial="evidence"');
  expect(html).toContain('href="./a4?try=1&amp;pack=digital-health-record"');
  expect(html).not.toMatch(/<form|<saved>|data-trial="(?:again|repeat|verify|accept|revise|run)"|data-review-draft/);
});

test("earlier records stay scoped to the exact project, agent and historical pack", () => {
  for (const other of [
    { ...task, agentId: "another" },
    { ...task, trial: { ...task.trial, projectId: "other" } },
    { ...task, trial: { ...task.trial, packDigest: "new" } },
    { ...task, taskId: "invalid" }
  ]) {
    const html = trial.pastPack(project, [other], { task: other, events }, "missing");
    expect(html).not.toMatch(/&lt;saved&gt;|data-trial=|&amp;task=|&amp;pack=/);
    expect(html).toContain("does not match");
  }
  for (const patch of [{ history: { status: "unavailable" } }, { droppedEvents: 1 }, { state: "running" }]) {
    const html = trial.pastPack(project, [task], { task: { ...task, ...patch }, events });
    expect(html).not.toMatch(/&lt;saved&gt;|data-trial=/);
    expect(html).toContain("full record");
  }
  const unsigned = trial.pastPack(project, [task], { task: { ...task, verification: "not-verified" }, events });
  expect(unsigned).not.toContain('data-trial="evidence"');
  expect(unsigned).toContain('data-trial="verify-past"');
});

test("historical text results require the original verified session and the exact saved checks", () => {
  const saved = { ...task, trial: { ...task.trial, checksDigest: "a".repeat(64) } };
  const signed = { replyRulesSha256: saved.trial.checksDigest,
    replyCheck: { status: "did-not-pass", rules: [{ kind: "avoid", passed: false }] } };
  const render = (changes = {}, report = signed) =>
    trial.pastPack(project, [task], { task: { ...saved, ...changes }, events }, "changed", report);
  expect(render()).toContain("0 of 1 text rules passed");
  expect(render()).not.toMatch(/data-trial="(?:again|accept|revise|run|tune|verify-past)"/);
  expect(render({}, { ...signed, replyRulesSha256: "b".repeat(64) })).not.toContain("text rules passed");
  for (const changes of [{ sessionId: "" }, { verification: "failed" }, { history: { status: "changed" } },
    { droppedEvents: 1 }, { revision: 2 }, { maxSteps: 2 }, { tools: "all" }, { state: "running" }]) {
    expect(render(changes)).not.toMatch(/text rules passed|data-trial="evidence"/);
    if (!("verification" in changes)) expect(render(changes)).not.toContain('data-trial="verify-past"');
  }
});

test("retuning uses the same authenticated case and refuses mismatched, unverified or incomparable records", async () => {
  const { retainCase, retestComparison } = await import("../../src/console/assets/a4Retest.js");
  const trace = [{ kind: "user", text: 'Job\nFictional input: "Clinic case"' }, { kind: "assistant", text: "<draft>" }];
  const answersDigest = "b".repeat(64), checksDigest = "a".repeat(64);
  const latest = { ...project, stage: "aspire", aspireAnswersDigest: answersDigest };
  const source = { ...task, provider: "llamacpp", model: "test", trial: { ...task.trial, answersDigest, checksDigest, connection: "local" } };
  const report = { replyRulesSha256: checksDigest, replyCheck: { status: "passed", rules: [{ kind: "include", passed: true }] } };
  const details = { latest, report, incomplete: false };
  const before = retainCase(project, source, trace, details)!;
  expect(before.example).toBe("Clinic case");
  for (const patch of [{ provider: "stub" }, { archived: true }, { state: "idle" }, { droppedEvents: 1 },
    { verification: "not-verified" }, { history: { status: "unavailable" } }, { agentId: "another" },
    { trial: { ...source.trial, projectId: "other" } }, { trial: { ...source.trial, practice: "batch" } },
    { trial: { ...source.trial, approvedPlan: {} } }, { trial: { ...source.trial, answersDigest: "old" } }]) {
    expect(retainCase(project, { ...source, ...patch }, trace, details)).toBeUndefined();
  }
  for (const patch of [{ hold: true }, { stage: "assemble" }, { deployedReleaseId: "r7" }, { approvedExample: {} }, { agentId: "another" }]) {
    expect(retainCase(project, source, trace, { ...details, latest: { ...latest, ...patch } })).toBeUndefined();
  }
  expect(retainCase(project, source, [...trace, ...trace], details)).toBeUndefined();
  expect(retainCase(project, source, trace, { ...details, incomplete: true })).toBeUndefined();
  const after = { ...before, taskId: "c".repeat(64), rules: [{ kind: "include", passed: false }] };
  expect(retestComparison(before, after)).toContain("1 of 1 → 0 of 1");
  expect(retestComparison(before, after)).toContain("Now missing");
  expect(retestComparison(before, after)).not.toContain("<draft>");
  for (const patch of [{ taskId: before.taskId }, { checksDigest: "other" }, { example: "other" },
    { projectId: "foreign" }, { agentId: "foreign" }, { packDigest: "foreign" }, { rules: [] },
    { rules: [{ kind: "exact", passed: false }] }]) {
    expect(retestComparison(before, { ...after, ...patch })).not.toContain("1 of 1 →");
  }
  const different = retainCase(project, source, trace, { ...details, report: { ...report, replyRulesSha256: "other" } });
  expect(retestComparison(different, after)).not.toContain("1 of 1 →");
});

test("an invented record suffix gets its own fact check even on a signed wording pass", async () => {
  const pack = industryStarters().find(row => row.id === "digital-health-record")!;
  const input = pack.alternative.example, draft = trial.draftFor(pack), wording = pack.alternativeChecks;
  const latest = { ...project, stage: "aspire", industryPack: { ...project.industryPack, digest: pack.digest }, aspireAnswersDigest: "123" };
  const source = { ...task, provider: "ondevice", model: "test",
    trial: { ...task.trial, packDigest: pack.digest, answersDigest: "123", checksDigest: "signed" } };
  const show = (text: string) => trial.result(latest, source, [
    { kind: "user", text: "Job\nFictional input: " + JSON.stringify(input) }, { kind: "assistant", text }],
    { latest, pack, draft, wording, report: { replyCheck: { status: "passed", rules: matchReplyRules(text, wording) } } });
  const reply = "Please review record A-7890-B456. What is the missing consent reference for this record?";
  expect(matchReplyRules(reply, wording).every(row => row.passed)).toBe(true);
  const html = show(reply);
  expect(html).toContain("Check unfamiliar IDs");
  expect(html).toContain("A-7890-B456");
  expect(html).toMatch(/<summary>Check the IDs before accepting<\/summary>[\s\S]*?data-trial="accept"[\s\S]*?<\/details>/);
  expect(html).toContain('data-trial="revise"');
  expect(html).toContain('data-trial="evidence"');
  expect(html).not.toContain("looks like an AMC evidence ID");
  expect(show("Please review Record A and provide its missing consent reference.")).not.toContain("Check unfamiliar IDs");
  const { practiceResult } = await import("../../src/console/assets/a4Practice.js");
  expect(practiceResult({ example: input, rules: wording }, reply, matchReplyRules)).toContain("Check unfamiliar IDs");
});

test("project tools keep testing, tuning, scoring and deployment scoped to the current agent and role", async () => {
  const { projectTools, toolPanel, scorePanel } = await import("../../src/console/assets/a4ProjectTools.js");
  const ctx = { project: { ...project, stage: "aspire", createdByKey: "LOCAL_USER:u", revisionNo: 1 },
    stage: "aspire", allowed: { ask: { allowed: true } }, readiness: {}, options: { workspace: { readOnly: false } },
    me: { userId: "u", roles: ["OWNER"] } };
  const tools = projectTools(ctx);
  for (const name of ["Test", "Score", "Tune", "Deploy"]) expect(tools).toContain(name);
  expect(tools).toContain("clinic");
  expect(tools).toContain("digital-health-record");
  expect(toolPanel(ctx, "test")).toContain("./a4?try=1&amp;project=" + project.projectId);
  expect(toolPanel(ctx, "tune")).toContain("&amp;tune=1");
  expect(toolPanel(ctx, "deploy")).toContain("stage=activate");
  expect(toolPanel(ctx, "deploy")).toContain("Compose or Helm");
  expect(toolPanel(ctx, "deploy")).not.toMatch(/data-a4-action|data-a4-press/);
  expect(scorePanel(ctx, { state: "setup", agentId: "clinic" })).toContain("Aspire");
  const unpinned = { state: "untrusted", reason: "MONITOR_UNPINNED", agentId: "clinic" };
  const message = scorePanel(ctx, unpinned);
  expect(message).toContain("No maturity level");
  expect(message).toContain("amc trust pin-monitor");
  expect(message).toContain("Check history");
  expect(message).not.toContain("Run assessment");
  expect(scorePanel(ctx, { ...unpinned, agentId: "other" })).not.toContain("pin-monitor");
  const menu = { sets: [{ version: "main", title: "Default", questionCount: 2, default: true }], version: "main", title: "Default", description: "" };
  expect(scorePanel(ctx, { state: "empty", agentId: "clinic" }, "14d", menu)).toContain("Run assessment");
  for (const blocked of [{ project: { ...ctx.project, hold: true } }, { project: { ...ctx.project, stage: "retired" } },
    { options: { workspace: { readOnly: true } } }, { me: { ...ctx.me, roles: ["VIEWER"] } }]) {
    const locked = { ...ctx, ...blocked };
    expect(toolPanel(locked, "test") + toolPanel(locked, "tune")).not.toContain("?try=1");
    expect(scorePanel(locked, { state: "empty", agentId: "clinic" }, "14d", menu)).not.toContain("Run assessment");
  }
  const other = { ...ctx, me: { ...ctx.me, userId: "another" } };
  expect(toolPanel(other, "test") + toolPanel(other, "tune")).not.toContain("?try=1");
  const approved = { ...ctx, project: { ...ctx.project, stage: "adapt", approvedExample: { model: "fixture" } } };
  expect(toolPanel(approved, "test")).toContain("approved");
  expect(toolPanel(approved, "tune")).not.toContain("&amp;tune=1");
});

test("Deploy separates a recorded release, operator receipt, AMC check and pending expert review without any write", async () => {
  const { toolPanel } = await import("../../src/console/assets/a4ProjectTools.js");
  const base = { project: { ...project, stage: "activate", deployedReleaseId: "release-7" }, stage: "activate" };
  const items = [
    { id: "deployment.same_host", status: "READY", reasonCodes: ["SAME_HOST_RESTART"] },
    { id: "deployment.receipt", status: "READY", reasonCodes: ["SELF_REPORTED", "RECEIPT:private", "ENVIRONMENT:staging", "RECORDED_STATUS:succeeded"] },
    { id: "deployment.amc_check", status: "WAITING", reasonCodes: ["DEPLOYMENT_IDENTITY_NOT_EVALUATED", "OWNER_ACKNOWLEDGED"] },
    { id: "regulatory_sources_status", status: "WAITING", reasonCodes: ["EXPERT_REVIEW_PENDING", "OWNER_ACKNOWLEDGED"] }
  ];
  const panel = (changes = {}) => toolPanel({ ...base, readiness: { items }, ...changes }, "deploy");
  expect(panel()).toContain("release-7");
  expect(panel()).toContain("Reported success");
  const tuning = panel({ project: { ...base.project, baseReleaseId: "release-7", step: "completion_approved" } });
  expect.soft(tuning).toContain("Earlier production release");
  expect.soft(tuning).toContain("Current cycle · Staging");
  expect.soft(tuning).not.toContain("Current cycle · Production");
  expect(panel()).toContain("Reachable, identity unconfirmed");
  expect(panel()).toContain("Expert review pending");
  expect(panel()).not.toMatch(/RECEIPT:private|data-a4-press|\sdata-a4-action=|approved for production/i);
  expect(panel({ stage: "adapt", headReadiness: { items } })).toContain("Expert review pending");
  expect(panel({ stage: "adapt", headReadiness: null })).not.toContain("Reported success");
  const check = (status: string, code: string) => panel({ readiness: { items: [{ id: "deployment.amc_check", status, reasonCodes: [code] }] } });
  expect(check("BLOCKED", "AMC_CHECK_FAILED")).toContain("Check failed");
  const previousFailure = panel({ readiness: { items: [items[1],
    { id: "deployment.amc_check", status: "BLOCKED", reasonCodes: ["AMC_CHECK_FAILED", "FAILED_CHECK:private", "CHECK:none"] }] } });
  expect.soft(previousFailure).toContain("No confirmed check");
  expect.soft(previousFailure).toContain("An earlier check failed and still blocks release.");
  expect.soft(previousFailure).not.toMatch(/>Check failed<|private/);
  expect(check("READY", "AMC_CHECK_PASSED")).toContain("Check passed");
  expect(check("BLOCKED", "AMC_CHECK_PASSED")).not.toContain("Check passed");
  expect(check("READY", "UNKNOWN")).not.toContain("Check passed");
});

test("Deploy explains a blocked host and distinguishes image and target limits from approval", async () => {
  const { toolPanel } = await import("../../src/console/assets/a4ProjectTools.js");
  const render = (topology: string, blocked = false) => toolPanel({ project: { ...project, stage: "activate" }, stage: "activate",
    readiness: { items: [
      { id: "deployment.same_host", status: blocked ? "BLOCKED" : "READY" },
      { id: "deployment.topology", status: "WAITING", reasonCodes: [topology, "CI_QUALIFICATION_PENDING", "OWNER_ACKNOWLEDGED"] },
      { id: "deployment.image_pinned", status: "WAITING", reasonCodes: ["IMAGE_TAG_ONLY"] }
    ] } }, "deploy");
  const blocked = render("TOPOLOGY_NOT_QUALIFIED", true);
  expect.soft(blocked).toContain("Deployment unavailable here");
  expect.soft(blocked).toContain("Start the project on the Compose or Helm installation");
  expect.soft(blocked).toContain("Compose qualification is pending");
  expect.soft(blocked).toContain("image tag");
  expect.soft(blocked).toContain("digest");
  const local = render("TOPOLOGY_QUALIFIED_LOCALLY_ONLY");
  expect(local).toContain("Helm has only passed local checks");
  expect(local).not.toContain("Deployment unavailable here");
  expect(local).not.toContain("Compose qualification");
  expect(render("UNKNOWN")).not.toMatch(/Helm has only|Compose qualification/);
});

test("the assessment distinguishes a withheld level from a comparable change, never showing a raw or mismatched grade", async () => {
  const { assessmentMenu, scorePanel } = await import("../../src/console/assets/a4ProjectTools.js");
  const ctx = { project: { ...project, stage: "adapt" }, options: { workspace: { readOnly: false } }, me: { roles: ["OPERATOR"] } };
  const latest = { runId: "current", level: 2.5, ts: 1_700_000_000_000, evidenceStatus: "READY", label: "Ready",
    claimLabel: "Observed <test>", claimKind: "observed", statusDimensions: { result: "pass", evidence: "sufficient" },
    nextStep: "<script>collect()</script>", windowStartTs: 100, windowEndTs: 1209600100 };
  const report = { state: "reported", agentId: "clinic", latest, comparison: { kind: "comparable", previousRunId: "prior", previousLevel: 3, delta: -0.5 } };
  const html = scorePanel(ctx, report);
  expect(html).toContain("2.50");
  expect(html).toContain("Down 0.50");
  expect(html).toContain("Observed &lt;test&gt;");
  expect(html).not.toContain("<script>");
  expect(scorePanel(ctx, { ...report, comparison: { kind: "scope" } })).toContain("different");
  expect(scorePanel(ctx, { ...report, comparison: { kind: "unavailable" } })).toContain("unsigned preview");
  const none = { ...report, latest: { ...latest, level: null, evidenceStatus: "INSUFFICIENT_EVIDENCE", reasons: ["NO_ACCEPTED_EVIDENCE"] } };
  const returnHere = "&amp;project=" + project.projectId + "&amp;tool=score";
  expect.soft(scorePanel(ctx, none)).toContain('href="./native-tasks?agent=clinic' + returnHere + '"');
  const one = scorePanel(ctx, { ...none, latest: { ...none.latest, activity: { events: 1, sessions: 1 } } });
  expect.soft(one).toContain("Recorded 1 event in 1 session.");
  expect(scorePanel(ctx, none)).toContain("tool calls");
  const pin = scorePanel(ctx, { ...none, latest: { ...none.latest, reasons: ["NO_ACCEPTED_EVIDENCE", "ARTIFACT_VERIFICATION_FAILED"],
    nextStep: "Pin the monitor key before trusting this workspace." } });
  expect(pin).toContain("Pin the monitor key");
  expect(pin).not.toContain("native-tasks");
  const failed = scorePanel(ctx, { ...none, latest: { ...none.latest, evidenceStatus: "UNVERIFIED", reasons: ["ARTIFACT_INVALID"] } });
  expect(failed).toContain("The assessment was recorded");
  expect(failed).not.toContain("native-tasks");
  const coverage = { total: 27, matched: 2, gap: { id: "AMC-1.1", title: "Scope <rule>", hint: "<check> & record" } };
  const withGap = (change = {}) => scorePanel(ctx, { ...none, latest: { ...none.latest, coverage,
    evidenceStatus: "LIMITED", label: "Limited evidence", reasons: ["LIMITED_INTEGRITY"], ...change } });
  expect(withGap()).toContain("2 of 27 questions matched evidence");
  expect(withGap()).toContain("Scope &lt;rule&gt;");
  expect(withGap()).toContain("&lt;check&gt; &amp; record");
  expect(withGap({ coverage: { ...coverage, matched: 28 } })).not.toContain("matched evidence");
  expect(withGap({ evidenceStatus: "UNVERIFIED" })).not.toContain("matched evidence");
  const progress = { ...none, latest: { ...none.latest, coverage: { ...coverage,
    examples: [{ id: "AMC-5.29", title: "Verified <topic>" }] }, reasons: ["LOW_INTEGRITY"] },
    comparison: { kind: "withheld", previousRunId: "prior", previousMatched: 0 } };
  const measured = scorePanel(ctx, progress);
  expect.soft(measured).toContain("Previous coverage was 0 of 27");
  expect.soft(measured).toContain("Verified &lt;topic&gt;");
  expect.soft(measured).toContain("What matched");
  expect.soft(measured).toContain("check which actions AMC could verify");
  expect.soft(measured).toContain("Record a task for this agent");
  expect(scorePanel({ ...ctx, me: { roles: ["VIEWER"] } }, progress)).not.toContain("native-tasks");
  expect.soft(measured).not.toMatch(/Up [0-9]|Down [0-9]|\/ 5|<topic>/);
  for (const bad of [{ kind: "scope" }, { previousMatched: 28 }, { previousMatched: -1 },
    { previousRunId: progress.latest.runId }, { previousRunId: "" }]) {
    expect(scorePanel(ctx, { ...progress, comparison: { ...progress.comparison, ...bad } })).not.toContain("Previous coverage");
  }
  const recordedHint = "Write a mission. Target L1: L3+ also requires review.";
  const card = withGap({ coverage: { ...coverage, gap: { ...coverage.gap, hint: recordedHint } } });
  expect(card).toContain('class="a4-gap-hint">Write a mission.</p>');
  expect(card).toContain("Full recorded guidance");
  expect(card).toContain(recordedHint);
  expect(scorePanel({ ...ctx, me: { roles: ["VIEWER"] } }, none)).not.toContain("native-tasks");
  expect(scorePanel(ctx, { ...none, latest: { ...none.latest, reasons: ["TRUST_BOUNDARY_VIOLATED"] } })).not.toContain("native-tasks");
  expect(html).toContain('href="./agent?agent=clinic' + returnHere + '"');
  expect(html).toContain("Observed");
  const areas = [{ name: "Skills <x>", previous: 3, current: 2.5 }];
  const detailed = { ...report, comparison: { ...report.comparison, areas } };
  expect(scorePanel(ctx, detailed)).toContain("Skills &lt;x&gt;");
  const menu = assessmentMenu([{ version: "main", title: "Core", questionCount: 2, default: true }]);
  expect(scorePanel(ctx, detailed, "7d", menu)).toContain("different window");
  expect(scorePanel(ctx, { ...detailed, latest: { ...latest, level: null } })).not.toContain("Skills");
  expect(scorePanel(ctx, { ...report, comparison: { ...detailed.comparison, previousRunId: latest.runId } })).not.toContain("Down");
  expect(scorePanel(ctx, { ...report, comparison: { ...detailed.comparison, kind: "scope" } })).not.toContain("Skills");
  for (const withheld of [{ agentId: "wrong" }, { state: "untrusted" }, { latest: { ...latest, level: null } },
    { latest: { ...latest, level: 8 } }, { latest: { ...latest, evidenceStatus: "LIMITED" } },
    { latest: { ...latest, claimKind: "self_reported" } }, { latest: { ...latest, statusDimensions: { result: "not_evaluated" } } }]) {
    const result = scorePanel(ctx, { ...report, ...withheld });
    expect(result).not.toMatch(/2\.50|Down 0\.50|0\.00|3\.00/);
    if (withheld.latest?.statusDimensions?.result === "pass") expect.soft(result).not.toContain("Observed &lt;test&gt;");
  }
});

test("Score uses the supported question sets, defaults to the previous scope and refuses a missing or ambiguous list", async () => {
  const { assessmentMenu, scorePanel } = await import("../../src/console/assets/a4ProjectTools.js");
  const ctx = { project: { ...project, stage: "adapt" }, options: { workspace: { readOnly: false } }, me: { roles: ["OPERATOR"] } };
  const empty = { state: "empty", agentId: "clinic" };
  const standard = { version: "main-v1", title: "Core questions", questionCount: 12, default: true };
  const wider = { version: "full-v2", title: "More <checks>", questionCount: 18, default: false };
  const sets = [wider, standard];
  expect(assessmentMenu(sets)?.version).toBe(standard.version);
  expect(assessmentMenu(sets, wider.version)?.version).toBe(wider.version);
  expect(assessmentMenu(sets, "retired")?.version).toBe(standard.version);
  for (const invalid of [null, [], [wider], [standard, standard], [standard, { ...wider, default: true }],
    [standard, { ...wider, questionCount: -1 }], [standard, { ...wider, version: "main-v1" }]]) {
    expect(assessmentMenu(invalid)).toBeUndefined();
    expect(scorePanel(ctx, empty, "14d", assessmentMenu(invalid))).not.toContain("Run assessment");
  }
  const rendered = scorePanel(ctx, empty, "14d", assessmentMenu(sets, wider.version));
  expect(rendered).toContain("More &lt;checks&gt;");
  expect(rendered).not.toContain("<checks>");
  expect(rendered).toContain("18 questions");
  expect(rendered).toContain("Run assessment");
});

test("the A4 finder keeps projects distinct from packs and offers only navigation", async () => {
  const { findDestinations } = await import("../../src/console/assets/a4Finder.js");
  const packs = industryStarters();
  const projects = [{ ...project, stage: "aspire" }, { ...project, projectId: "wrong/path", stage: "aspire" }];
  const signed = { demo: false, builder: true, owner: true, projects, packs };
  const direct = findDestinations(signed, "clinic");
  expect(direct).toContain("Clinic &lt;desk&gt;");
  expect(direct).toContain("./a4Project?project=" + project.projectId);
  expect(direct).not.toContain("wrong/path");
  expect(findDestinations(signed, "digital health record")).toContain("./a4?try=1&amp;pack=digital-health-record&amp;brief=1");
  expect(findDestinations({ ...signed, owner: false }, "digital health record")).toContain("./a4?new=1&amp;pack=digital-health-record");
  expect(findDestinations({ ...signed, builder: false, owner: false }, "health")).not.toContain("new=1");
  const demo = findDestinations({ ...signed, demo: true }, "");
  expect(demo).toContain("./a4?pack=digital-health-record");
  expect(demo).not.toMatch(/a4Project|try=1|new=1|Clinic &lt;desk&gt;|data-a4-action|data-assess/);
  expect(findDestinations(signed, "nothing-782912")).not.toContain("href=");
  for (const action of ["test", "score", "tune", "deploy"]) {
    const query = action.toUpperCase() + "  clinic";
    const href = "./a4Project?project=" + project.projectId + "&amp;tool=" + action;
    const links = findDestinations(signed, query);
    expect.soft(links).toContain(href);
    expect.soft(links).toContain("Clinic &lt;desk&gt;");
    expect.soft(links).not.toContain("./a4?");
    expect.soft(findDestinations(signed, action + " missing-clinic")).not.toContain("href=");
    expect.soft(links).not.toMatch(/wrong\/path|data-assess|data-a4-action|<button|<form/);
    expect.soft(findDestinations({ ...signed, demo: true }, query)).not.toContain("a4Project");
    expect.soft(findDestinations(signed, action + " unknown-clinic")).not.toContain("a4Project");
    expect.soft(findDestinations({ ...signed, builder: false }, query).includes(href)).toBe(action === "score");
  }
  expect(findDestinations(signed, "score?agent=default clinic")).not.toContain("a4Project");
});

test("the model screen explains the selected destination, permission and review before any send", () => {
  const boundary = trial.connectionBoundary;
  expect(boundary({ id: "stub", local: true }, "example")).toContain("No model call");
  expect(boundary({ id: "ondevice", local: true }, "example")).toContain("On this Mac");
  expect(boundary({ id: "llamacpp", local: true }, "station")).toContain("Two rounds");
  expect(boundary({ id: "llamacpp", local: true }, "pair")).toContain("Two examples");
  expect(boundary({ id: "handoff" }, "example")).toContain("You choose where to paste");
  expect(boundary({ id: "chatgpt" }, "practice")).toContain("ten fictional tickets");
  for (const id of ["codex", "chatgpt", "anthropic", "deepseek"]) {
    const boundaryHtml = boundary({ id }, "example");
    expect(boundaryHtml).toContain("Review before sending");
    expect(boundaryHtml).toContain("No tools");
    expect(boundaryHtml).not.toContain("On this Mac");
  }
  expect(boundary({ id: "codex" }, "example")).toContain("ChatGPT plan");
});

test("the demo ships a fictional exercise with the same checks for every industry, with no runtime settings", async () => {
  const { examples } = await import(pathToFileURL(resolve("dist/console/assets/a4Examples.js")).href);
  const packs = industryStarters();
  expect(examples).toHaveLength(packs.length);
  for (const { id, name, stationId, task: job, example, check, never, examplePhrase, exampleChecks } of packs) {
    const found = examples.find((row: {id: string}) => row.id === id);
    expect(found).toEqual({ id, name, stationId, task: job, example, check, never,
      rules: { include: examplePhrase, ...exampleChecks }, reply: sampleReplies[id] });
    expect(matchReplyRules(found.reply, found.rules).every(rule => rule.passed), id).toBe(true);
  }
});

test("a view-only visitor can check a fictional draft side by side without recording a maturity score", async () => {
  const start = await import("../../src/console/assets/a4Start.js");
  const examples = (await import(pathToFileURL(resolve("dist/console/assets/a4Examples.js")).href)).examples;
  const { practiceResult } = await import("../../src/console/assets/a4Practice.js");
  expect(start.demoHtml()).toContain('id="a4Practice"');
  const clinic = examples.find((row: {id: string}) => row.id === "digital-health-record");
  const first = practiceResult(clinic, clinic.example, matchReplyRules);
  expect(first).toContain("1 of 3");
  expect(first).toContain("copied input");
  expect(first).toContain("Please review Record B");
  const changed = practiceResult(clinic, clinic.reply, matchReplyRules);
  expect(changed).toContain("3 of 3");
  expect(changed).toContain("1 of 3");
  expect(changed).toContain("Flag B for review");
  expect(changed).not.toMatch(/approved for deployment|maturity score of/i);
  const falsePass = practiceResult(clinic, clinic.reply + " evidenceRefs: [1234]", matchReplyRules);
  expect(falsePass).toContain("looks like an AMC evidence ID");
  const echoed = examples.find((row: {id: string}) => row.id === "cognition-to-intelligence");
  expect(practiceResult(echoed, echoed.example, matchReplyRules)).toContain("copied input");
});

test("Home gives A4 a pack-specific start, preserving the general builder and demo boundaries", async () => {
  const { homeStartHtml, homePackPreview } = await import("../../src/console/assets/homeView.js");
  const pack = industryStarters().find(row => row.id === "digital-health-record")!;
  const signedIn = homeStartHtml();
  expect(signedIn.indexOf("A4 Forge")).toBeGreaterThan(-1);
  expect(signedIn.indexOf("A4 Forge")).toBeLessThan(signedIn.indexOf("homeRunTile"));
  expect(signedIn).toContain('id="homeIndustry"');
  expect(signedIn).toContain('href="./a4?try=1"');
  const preview = homePackPreview(pack, false);
  expect(preview).toContain(pack.example);
  expect(preview).toContain('href="./a4?try=1&amp;pack=digital-health-record&amp;brief=1"');
  expect(homePackPreview(pack, true)).toContain('href="./a4?pack=digital-health-record"');
  expect(homeStartHtml({ demoMode: true })).not.toContain('href="./a4?try');
  expect(homeStartHtml({ access: "viewer" })).toContain("View A4 projects");
  expect(homeStartHtml({ access: "off" })).not.toContain('href="./a4');
  expect(homeStartHtml({ access: "off", demoMode: true })).not.toContain('href="./a4');
  expect(homeStartHtml({ access: "operator" })).not.toContain('href="./a4?try');
  expect(homePackPreview(pack, false, "operator")).toContain('href="./a4?new=1&amp;pack=digital-health-record"');
  const malicious = homePackPreview({ ...pack, example: "<img src=x>", task: "<script>", id: "x&project=other" }, false);
  expect(malicious).not.toMatch(/<img|<script>|&project=/);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("in the desktop demo an industry, edit and recheck stay local and create no approvals", async () => {
  const { webkit, chromium, expect: check } = await import("@playwright/test");
  const { AxeBuilder } = await import("@axe-core/playwright");
  const { startWorkspaceRouter } = await import("../../src/workspaces/workspaceRouter.js");
  const { createWorkspaceRecord, initHostDb } = await import("../../src/workspaces/hostDb.js");
  const { hostWorkspaceDir } = await import("../../src/workspaces/workspacePaths.js");
  const { initWorkspace } = await import("../../src/workspace.js");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const hostDir = mkdtempSync(join(tmpdir(), "amc-a4-practice-"));
  let router: Awaited<ReturnType<typeof startWorkspaceRouter>> | undefined;
  let browser: import("@playwright/test").Browser | undefined;
  try {
    initHostDb(hostDir);
    createWorkspaceRecord({ hostDir, workspaceId: "demo", name: "Demo Workspace" });
    initWorkspace({ workspacePath: hostWorkspaceDir(hostDir, "demo"), trustBoundaryMode: "isolated" });
    router = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: 0, defaultWorkspaceId: "demo", allowLocalDemoWorkspace: true });
    const base = "http://127.0.0.1:" + router.port;
    const browserType = process.env.AMC_PREVIEW_WEBKIT === "1" ? webkit : chromium;
    browser = await browserType.launch({ ...(browserType === chromium ? { executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE } : {}) });
    const context = await browser.newContext({ serviceWorkers: "block", userAgent: "Mozilla/5.0 AMCStudio/1", viewport: { width: 1360, height: 900 } });
    const page = await context.newPage(), problems: string[] = [];
    page.setDefaultTimeout(15_000);
    const shot = async (tag: string) => {
      const dir = process.env.AMC_A4_WORKSPACE_SHOTS;
      if (dir) await page.screenshot({ path: join(dir, tag + ".png"), animations: "disabled" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    };
    page.on("pageerror", error => problems.push(error.message));
    await page.route("**/*", route => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== base || /\/api\/v1\/(?:a4|native-tasks)(?:\/|$)/.test(pathname) || route.request().method() !== "GET") {
        problems.push(route.request().method() + " " + pathname);
        return route.abort("blockedbyclient");
      }
      return route.continue();
    });
    await page.goto(base + "/w/demo/console");
    await page.locator("#homePackStart").waitFor();
    await page.keyboard.press("Control+k");
    await check(page.locator("#a4FindInput")).toBeFocused();
    await page.locator("#a4FindInput").fill("digital health record");
    await page.keyboard.press("ArrowDown");
    await check(page.locator("#a4FindOptions a").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await check(page.locator("#a4Finder")).toHaveCount(0);
    await check(page.locator("#homePack option")).toHaveCount(industryStarters().length);
    await check(page.locator("#roleGateNote")).toContainText("View-only demo");
    expect.soft((await page.locator("body").innerText()).match(/Open My Workspace/g)).toHaveLength(1);
    await shot("demo-home");
    await page.locator("#homePack").selectOption("digital-payments");
    await check(page.locator("#homePreview")).toContainText("P7");
    await page.locator("#homePack").selectOption("digital-health-record");
    await page.locator("#homePackStart").press("Enter");
    await check(page.locator("#labResults")).toContainText("1 of 3");
    await shot("practice");
    await page.locator("#labLoad").press("Enter");
    await check(page.locator("#labText")).toBeFocused();
    await check(page.locator("#labResults")).toContainText("reply changed");
    // On macOS WebKit, Option+Tab includes buttons with keyboard navigation off.
    await page.keyboard.press(browserType === webkit && process.platform === "darwin" ? "Alt+Tab" : "Tab");
    await check(page.locator("#labCheck")).toBeFocused();
    await page.keyboard.press("Enter");
    await check(page.locator("#labResults")).toContainText("3 of 3");
    await shot("rechecked");
    const { violations } = await new AxeBuilder({ page }).include("#a4Practice").analyze();
    for (const v of violations) if (["serious", "critical"].includes(v.impact ?? "")) problems.push(v.id + " " + v.nodes.map(n => n.target.join(" ")).join(", "));
    await page.locator("#labText").fill("Not provided <b>test</b>");
    await page.locator("#labCheck").click();
    await check(page.locator("#labResults")).not.toContainText("3 of 3");
    await page.locator("#labReset").click();
    await check(page.locator("#labText")).toHaveValue("Record A lists consent C1. Record B has no consent reference.");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.locator("#labPack").selectOption("digital-payments");
    await check(page.locator("#labText")).toHaveValue(/P7/);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot("practice-compact");
    // Changing industries must replace the case, sample and rules together. The request guard above
    // rejects model calls and writes throughout, even when a copied input already passes its rules.
    for (const pack of industryStarters()) {
      await page.locator("#labPack").selectOption(pack.id);
      await check(page.locator("#labText")).toHaveValue(pack.example);
      await page.locator("#labLoad").click();
      const reply = sampleReplies[pack.id]!;
      await check(page.locator("#labText")).toHaveValue(reply);
      await page.locator("#labCheck").click();
      const count = matchReplyRules(reply, { include: pack.examplePhrase, ...pack.exampleChecks }).length;
      await check(page.locator("#labResults h3")).toHaveText(`${count} of ${count} text checks passed`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), pack.id).toBeLessThanOrEqual(1);
      await page.locator("#labReset").click();
      await check(page.locator("#labText")).toHaveValue(pack.example);
    }
    vi.stubEnv("AMC_A4_PREVIEW", "0");
    await page.goto(base + "/w/demo/console");
    await check(page.locator("#homeGreeting")).toHaveText("Your workspace");
    await check(page.locator("#homePackStart, #a4FindButton, #homeBuildTile")).toHaveCount(0);
    await check(page.locator("#a4NavLink")).toBeHidden();
    await page.goto(base + "/w/demo/console/a4?pack=digital-health-record");
    await check(page.locator("#app")).toContainText("Agent projects are turned off");
    await check(page.locator("#a4Practice, #a4FindButton")).toHaveCount(0);
    expect(problems).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    await browser?.close();
    await router?.close();
    rmSync(hostDir, { recursive: true, force: true });
  }
}, 120_000);
