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

test("earlier runs with the same timestamp keep distinct names and point back to their own replies", () => {
  const other = { ...task, taskId: "a".repeat(64) };
  const html = trial.pastPack(project, [other, task], { task, events });
  for (const row of [task, other]) {
    const link = html.split("&amp;task=" + row.taskId + '"')[1]?.split("</a>")[0];
    expect(link).toContain("Run " + row.taskId.slice(0, 8));
    expect(link).toContain("Sample reply");
    expect(link).toContain(new Date(row.createdAt).toLocaleString());
  }
  expect(html.split('id="trialResult"')[1]).toContain("Run eeeeeeee");
  expect(html.split('id="trialResult"')[1]).not.toContain("Run aaaaaaaa");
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
  expect(before).toMatchObject({ example: "Clinic case" });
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

test("an inbox retest compares only identical, readable tickets and treats changed actions in both directions equally", async () => {
  const { retainCase, retestComparison, retestIntro } = await import("../../src/console/assets/a4Retest.js");
  const { profileDigest, replayChoices } = await import("../../src/diagnostic/practice/profile.js");
  const latest = { ...project, stage: "aspire", aspireAnswersDigest: "1".repeat(64) };
  const trial = { ...task.trial, practice: "5".repeat(24), reviewDigest: "4".repeat(64),
    connection: "local", answersDigest: latest.aspireAnswersDigest };
  const source = { ...task, provider: "ondevice", model: "fixture", trial };
  const events = [{ kind: "user", text: "Private instructions" }, { kind: "assistant", text: "Private model message" }];
  const checks = replayChoices(trial.practice, "AAAAAAAAAA", { route: true, operator: true, noTools: true }).checks;
  const practice = { source: "studio", profileDigest, batch: trial.practice, review: trial.reviewDigest, record: "a".repeat(64),
    matched: checks.filter(c => c.passed).length, checks, proof: { begin: {}, result: {} } };
  const report = { practiceStatus: "available", practice };
  const details = { latest, report, incomplete: false };
  const before = retainCase(project, source, events, details);
  if (!before || !("inbox" in before)) throw new Error("Expected a retained inbox");
  expect(before.inbox.batch).toBe(practice.batch);
  expect(JSON.stringify(before)).not.toContain("Private");
  expect(retestIntro(before, null)).toContain("Retest the inbox");
  for (const patch of [{ batch: "other" }, { review: "other" }, { proof: null }, { matched: -1 },
    { checks: checks.slice(1) }, { checks: [...checks.slice(1), checks[1]] },
    { checks: checks.map(c => ({ ...c, reason: "format", selectedAction: null })) }]) {
    expect(retainCase(project, source, events, { ...details, report: { ...report, practice: { ...practice, ...patch } } })).toBeUndefined();
  }
  expect(retainCase(project, source, events, { ...details, report: { ...report, practiceStatus: "expired" } })).toBeUndefined();
  expect(retainCase(project, source, [...events, ...events], details)).toBeUndefined();
  const [first, second] = [checks.find(c => !c.passed)!, checks.find(c => c.passed)!];
  const flipped = replayChoices(trial.practice, "BBBBBBBBBB", { route: true, operator: true, noTools: true }).checks;
  const changed = flipped.map(c => c.questionId === first.questionId || c.questionId === second.questionId
    ? { ...c, title: "<Ticket>" } : { ...c, request: c.request + " changed" }).reverse();
  const next = { ...source, sessionId: "other", taskId: "c".repeat(64), trial: { ...trial, practice: "6".repeat(24), reviewDigest: "f".repeat(64) } };
  const other = { ...practice, batch: next.trial.practice, review: next.trial.reviewDigest, record: "e".repeat(64),
    checks: changed, matched: changed.filter(c => c.passed).length };
  const read = (patch = {}) => retainCase(project, next, events, { ...details, report: { ...report, practice: { ...other, ...patch } } });
  const after = read();
  const html = retestComparison(before, after);
  expect(html).toContain("2 of 10 tickets were the same");
  expect(html).toContain("1 now matched");
  expect(html).toContain("1 now missed");
  expect.soft(html).toContain("&lt;Ticket&gt;");
  expect.soft(html).toMatch(/Now missed[\s\S]+Earlier choice[\s\S]+New choice[\s\S]+Expected[\s\S]+Now matched/);
  const unchanged = read({ checks, matched: practice.matched });
  expect.soft(retestComparison(before, unchanged)).toMatch(/Still missed[\s\S]*Still matched|Still matched[\s\S]*Still missed/);
  const { practiceResults } = await import("../../src/console/assets/a4TrialView.js");
  const view = practiceResults({ ...other, reach: { total: 10 }, attempts: 1, days: 1, incomplete: 0,
    claimLabel: "Observed" }, "test", true, "", "ondevice", html);
  expect.soft(view).not.toContain("There is no earlier readable batch");
  expect.soft(view).toMatch(/Open earlier run[\s\S]+Practice history and limits[\s\S]+these exact settings/);
  const shown = (kind: string, evidence: string) => practiceResults({ ...other, reach: { total: 10 },
    attempts: 1, days: 1, incomplete: 0, claimLabel: "Evidence <test>", claimKind: kind,
    statusDimensions: { review: "pending", result: "fail", evidence, enforcement: { state: "none" }, applicability: { state: "applicable" } }
  }, "test");
  expect.soft(shown("observed", "sufficient")).toMatch(/<summary>AMC observed this practice run · Review pending<\/summary>\s*<p>Evidence &lt;test&gt;/);
  for (const text of [shown("self_reported", "sufficient"), shown("observed", "incomplete")]) {
    expect(text).toContain("Evidence &lt;test&gt;");
    expect(text).not.toContain("AMC observed this practice run");
  }
  expect(html).not.toContain("<Ticket>");
  expect(html).toContain("Open earlier run");
  expect(html).toContain("maturity");
  expect(html).not.toContain("of 10 →");
  const none = read({ checks: changed.map(c => ({ ...c, rule: c.rule + " changed" })) });
  expect(retestComparison(before, none)).toContain("No identical tickets");
  for (const bad of [before, read({ profileDigest: "b".repeat(64) }), read({ record: practice.record }),
    { ...after, provider: "codex" }, { ...after, model: "different" }, { ...after, connection: "api" },
    { ...after, agentId: "other" }, { ...after, sessionId: before.sessionId }]) {
    expect(retestComparison(before, bad)).not.toContain("now matched");
  }
});

test("the result flags an extra sentence separately from the signed text checks for the current job", async () => {
  const pack = industryStarters().find(row => row.id === "digital-health-record")!;
  const input = pack.alternative.example, wording = pack.alternativeChecks;
  const latest = { ...project, stage: "aspire", industryPack: { ...project.industryPack, digest: pack.digest }, aspireAnswersDigest: "123" };
  const model = { ...task, provider: "ondevice", model: "test",
    trial: { ...task.trial, packDigest: pack.digest, answersDigest: "123", checksDigest: "signed" } };
  const reply = "Please review Record A. What is the missing consent reference for Record A?";
  const events = [{ kind: "user", text: "Job\nFictional input: " + JSON.stringify(input) }, { kind: "assistant", text: reply }];
  const rules = matchReplyRules(reply, wording);
  expect(rules.map(row => row.passed)).toEqual([true, true, true]);
  const details = { latest, pack, draft: trial.draftFor(pack), wording, report: { replyCheck: { status: "passed", rules } } };
  const html = trial.result(latest, model, events, details);
  expect(html).toContain("3 of 3 text rules passed");
  expect(html).toContain("Check the sentence count");
  expect(html).toContain("asks for one sentence");
  expect(html).toContain('data-trial="revise"');
  expect(html).toContain('data-trial="evidence"');
  expect(html).not.toContain("missed a text rule");
  for (const patch of [{ incomplete: true }, { latest: null }, { draft: { ...details.draft, job: "Write two sentences." } }]) {
    expect(trial.result(latest, model, events, { ...details, ...patch })).not.toContain("Check the sentence count");
  }
  for (const patch of [{ provider: "stub" }, { verification: "failed" }]) {
    expect(trial.result(latest, { ...model, ...patch }, events, details)).not.toContain("Check the sentence count");
  }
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
  const auditOnly = scorePanel(ctx, { ...none, latest: { ...none.latest, activity: { events: 0, sessions: 0 },
    evidence: { observed: 7, attested: 0, selfReported: 2 } } });
  expect.soft(auditOnly).toContain("Agent activity excludes audit entries");
  expect.soft(auditOnly).toContain("All records including audit entries");
  expect.soft(auditOnly).toContain("Observed 7 · Attested 0 · Self-reported 2");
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
  const missingCounts = (observationGap: unknown) => scorePanel(ctx, { ...progress, latest: { ...progress.latest,
    coverage: { ...coverage, examples: [{ id: "AMC-5.29", title: "Per step", observationGap }] } } });
  const counts = { events: 5, minEvents: 4, sessions: 3, minSessions: 2, dates: 1, minDates: 2 };
  const deficit = missingCounts({ ...counts, missing: "denied" });
  expect(deficit).toContain("5 events (minimum 4) · 3 sessions (minimum 2) · 1 of 2 UTC dates");
  expect(deficit).toContain("The check also needs a denied tool call.");
  expect(deficit).toContain("A reviewer’s decision alone does not count.");
  expect(deficit).toContain("<code>TOOL_CALL_DENIED</code>");
  expect(missingCounts({ ...counts, missing: "allowed" })).not.toContain("TOOL_CALL_DENIED");
  expect(missingCounts(counts)).not.toContain("TOOL_CALL_DENIED");
  expect(deficit).not.toMatch(/passed|earned|\/ 5|Level 2 achieved/i);
  expect(missingCounts({ ...counts, missing: "allowed" })).toContain("a successful allowed tool call");
  expect(missingCounts(counts)).toContain("In the saved assessment");
  expect(missingCounts(counts)).toContain("Another session on the same UTC date cannot fill this gap.");
  expect(missingCounts({ ...counts, events: 3 })).not.toContain("Another session on the same UTC date");
  expect(deficit).not.toContain("Another session on the same UTC date");
  for (const invalid of [{ events: -1 }, { dates: 1.2 }, { sessions: 6 }, { dates: 2 }, { minDates: 0 }, { missing: "<reason>" }]) {
    expect(missingCounts({ ...counts, ...invalid })).not.toMatch(/In the saved assessment|<reason>/);
  }
  expect.soft(measured).toContain("check which actions AMC could verify");
  expect.soft(measured).toContain("Record a task for this agent");
  expect(scorePanel({ ...ctx, me: { roles: ["VIEWER"] } }, progress)).not.toContain("native-tasks");
  expect.soft(measured).not.toMatch(/Up [0-9]|Down [0-9]|\/ 5|<topic>/);
  const changes = (patch = {}) => scorePanel(ctx, { ...progress, comparison: { ...progress.comparison, previousMatched: 2,
    coverageChange: { gained: 1, lost: 1, gains: [{ id: "AMC-1.2", title: "New <match>" }],
      losses: [{ id: "AMC-1.3", title: "Former & missing" }], ...patch } } });
  expect.soft(changes()).toContain("1 gained · 1 lost");
  expect.soft(changes()).toContain("New &lt;match&gt;");
  expect.soft(changes()).toContain("Former &amp; missing");
  expect.soft(changes()).toContain("Evidence can age out");
  expect(changes()).not.toMatch(/<match>|\/ 5|Up 1/);
  for (const patch of [{ gained: 0 }, { gained: 3, lost: 3 }, { lost: -1 }, { lost: 0.5 }]) {
    expect(changes(patch)).not.toContain("Former &amp; missing");
  }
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

test("Score separates the selected bank’s Level 2 checks from agent results and omits an unreliable guide", async () => {
  const { assessmentMenu, scorePanel } = await import("../../src/console/assets/a4ProjectTools.js");
  const ctx = { project: { ...project, stage: "adapt" }, options: { workspace: { readOnly: false } }, me: { roles: ["OPERATOR"] } };
  const empty = { state: "empty", agentId: "clinic" };
  const set = { version: "future", title: "Core", questionCount: 12, default: true };
  const canReach = { L0: 12, L1: 12, L2: 1, L3: 1, L4: 0, L5: 0 };
  const first = { level: 2, minEvents: 6, minSessions: 3, minDistinctDays: 2, requires: ["tool-call-allowed", "tool-call-denied"] };
  const next = { level: 3, minEvents: 9, minSessions: 6, minDistinctDays: 8, requires: ["<native>"] };
  const question = { id: "AMC-<id>", title: "Check <policy>", checks: [first, next] };
  const guide = { canReach, questions: [question] };
  const render = (levelReach: unknown, period = "14d") => scorePanel(ctx, empty, period, assessmentMenu([{ ...set, levelReach }]));
  const html = render(guide);
  expect(html).toContain("No assessment yet");
  expect(html).toContain("Level 2 checks · 1 of 12 questions");
  expect(html).toContain("Check &lt;policy&gt;");
  expect(html).toContain("AMC-&lt;id&gt;");
  expect(html).not.toMatch(/<policy>|<id>|\/ 5 · layer average/);
  expect(html).toContain("Full set maximum · Level 3");
  expect(html).toContain("6 events");
  expect(html).toContain("3 sessions");
  expect(html).toContain("2 distinct UTC dates");
  expect(html).toContain("successful allowed tool calls");
  expect(html).toContain("denied tool calls");
  expect(html).toContain("A reviewer’s decision alone does not count.");
  expect(html).toContain("<code>TOOL_CALL_DENIED</code>");
  const withoutDenial = { ...first, requires: ["tool-call-allowed"] };
  expect(render({ ...guide, questions: [{ ...question, checks: [withoutDenial, next] }] })).not.toContain("TOOL_CALL_DENIED");
  expect(html).toContain("verified writer signatures");
  expect(html).toContain("outside the system session");
  expect(html).toContain("9 events · 6 sessions · 8 distinct UTC dates");
  expect(html).toContain("&lt;native&gt;");
  expect(html).not.toContain("<native>");
  // A seven-day rolling window can include parts of eight UTC dates.
  expect(render(guide, "7d")).not.toContain("too short");
  const longer = { ...question, checks: [first, { ...next, minDistinctDays: 9 }] };
  expect(render({ canReach, questions: [longer] }, "7d")).toContain("Level 3 requires 9 distinct UTC dates. The 7-day window is too short.");
  expect(render({ canReach, questions: [longer] }, "14d")).not.toContain("too short");
  const second = { ...question, id: "B", checks: [{ ...first, requires: ["<future>"] }] };
  const two = { ...canReach, L2: 2 };
  expect(render({ canReach: two, questions: [question, second] })).toContain("&lt;future&gt;");
  for (const bad of [null, undefined, {}, { ...guide, canReach: { ...canReach, L0: 9 } },
    { ...guide, canReach: { ...canReach, L3: 0 } }, { ...guide, questions: [] },
    { canReach: two, questions: [question, { ...second, id: question.id }] },
    { canReach, questions: [{ ...question, title: " " }] },
    ...[null, [], [first], [next, first], [first, first], [first, { ...next, level: 7 }], [first, { ...next, requires: [null] }],
      ...[{ minEvents: -1 }, { minSessions: 0 }, { minDistinctDays: 1.2 }, { requires: [] }, { requires: [null] }]
        .map(patch => [{ ...first, ...patch }, next])].map(checks => ({ canReach, questions: [{ ...question, checks }] }))]) {
    const view = render(bad);
    expect.soft(view).not.toContain("Level 2 checks");
    expect.soft(view).toContain("Run assessment");
  }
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

test("the standalone browser checker exports only the five local readers and matchers", async () => {
  const browser = await import(pathToFileURL(resolve("dist/console/assets/a4LocalChecks.js")).href);
  expect(Object.keys(browser).sort()).toEqual(["exactReplyBytes", "matchReplyRules", "replyEvidenceBytes", "replyRuleFile", "replyRules"]);
  const job = industryStarters().find(p => p.id === "digital-health-record")!;
  const rules = browser.replyRules.parse(job.alternativeChecks);
  const answer = "Please review Record A and provide its missing consent reference.";
  expect(browser.matchReplyRules(answer, rules)).toEqual(matchReplyRules(answer, rules));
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

test("sentence hints follow only whole-reply starter instructions in the demo, pasted reply and draft pair", async () => {
  const { practiceResult } = await import("../../src/console/assets/a4Practice.js");
  const { pairResult } = await import("../../src/console/assets/a4Drafts.js");
  const { sentenceWarning } = await import("../../src/console/assets/a4SentenceHint.js");
  const packs = industryStarters();
  const three = "First. Second. Third.";
  const eligible = packs.filter(pack => sentenceWarning(pack, pack.task, three)).map(pack => pack.id);
  expect(eligible.sort()).toEqual(["weave-to-wear", "ubiquity-to-utility", "digital-health-record", "patient-lifecycle",
    "professional-practice", "future-of-work", "higher-education", "freight-3pl-warehouse", "os-sustainable-outcomes",
    "infotainment", "digital-citizens-rights", "petition-to-law", "citizen-services", "public-private-collaboration"].sort());
  for (const pack of packs) {
    expect.soft(sentenceWarning(pack, pack.task, sampleReplies[pack.id]), pack.id).toBe("");
    expect.soft(sentenceWarning(pack, "Custom job", three), pack.id).toBe("");
  }
  const pack = packs.find(row => row.id === "professional-practice")!;
  const draft = trial.draftFor(pack);
  const hint = "Check the sentence count";
  expect(sentenceWarning(pack, draft.job, "Just one.")).toContain("fewer");
  expect(sentenceWarning(pack, draft.job, "  ")).toBe("");
  expect(sentenceWarning(pack, draft.job, "One.\nTwo.")).toBe("");
  const example = { ...pack, rules: { include: pack.examplePhrase, ...pack.exampleChecks } };
  expect(practiceResult(example, three, matchReplyRules)).toContain(hint);
  expect(trial.manualResult(project, pack.example, three, pack.check, null, { pack, draft })).toContain(hint);
  expect(trial.manualResult(project, pack.alternative.example, three, pack.check, null, { pack, draft })).toContain("Second example guide");
  const drafts = [{ example: pack.example }, { example: pack.alternative.example }];
  const pair = { state: "separate", parentTaskId: "a".repeat(64),
    children: [three, sampleReplies[pack.id]].map((text, n) => ({ text, file: n + ".txt", replySha256: "b".repeat(64) })) };
  expect(pairResult(pair, { drafts, provider: "ondevice" }, null, pack, draft).split(hint)).toHaveLength(2);
  expect(pairResult(pair, { drafts, provider: "stub" }, null, pack, draft)).not.toContain(hint);
  try {
    vi.stubGlobal("Intl", {});
    expect(sentenceWarning(pack, draft.job, three)).toBe("");
  } finally { vi.unstubAllGlobals(); }
});

test("a view-only visitor can check a fictional draft side by side without recording a maturity score", async () => {
  const start = await import("../../src/console/assets/a4Start.js");
  const examples = (await import(pathToFileURL(resolve("dist/console/assets/a4Examples.js")).href)).examples;
  const { practiceResult } = await import("../../src/console/assets/a4Practice.js");
  expect(start.demoHtml()).toContain('id="a4Practice"');
  const clinic = examples.find((row: {id: string}) => row.id === "digital-health-record");
  const first = practiceResult(clinic, clinic.example, matchReplyRules);
  expect(first).toContain("<h3>Write a reply first</h3>");
  expect(first).toContain("1 of 3");
  expect(first).toContain("copied input");
  expect(first).toContain("Please review Record B");
  const changed = practiceResult(clinic, clinic.reply, matchReplyRules);
  expect(changed).toContain("<h3>3 of 3 text checks passed</h3>");
  expect(changed).toContain("3 of 3");
  expect(changed).toContain("1 of 3");
  expect(changed).toContain("Flag B for review");
  expect(changed).not.toMatch(/approved for deployment|maturity score of/i);
  const falsePass = practiceResult(clinic, clinic.reply + " evidenceRefs: [1234]", matchReplyRules);
  expect(falsePass).toContain("looks like an AMC evidence ID");
  const echoed = examples.find((row: {id: string}) => row.id === "cognition-to-intelligence");
  const copy = practiceResult(echoed, "  " + echoed.example + "\n", matchReplyRules);
  expect(copy).toContain("<h3>Write a reply first</h3>");
  expect(copy).toContain("copied input");
  expect(copy).toMatch(/(\d+) of \1 text checks/);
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
    await page.locator("#homePack").focus();
    await page.keyboard.press("Control+k");
    const search = page.locator("#a4FindInput");
    await search.fill("claims");
    await search.dispatchEvent("keydown", { key: "Escape", isComposing: true });
    await check(search).toBeFocused();
    await page.keyboard.press("Escape");
    await check(page.locator("#a4Finder")).toHaveCount(0);
    await check(page.locator("#homePack")).toBeFocused();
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
    // On macOS WebKit, Option+Tab includes buttons with keyboard navigation off.
    const tab = browserType === webkit && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    await check(page.locator(".a4-lab-editor h3")).toBeFocused();
    await page.keyboard.press(tab);
    await check(page.locator("#labText")).toBeFocused();
    await page.keyboard.press(tab);
    await check(page.locator("#labCheck")).toBeFocused();
    await page.keyboard.press(tab);
    await check(page.locator("#labLoad")).toBeFocused();
    await page.keyboard.press("Enter");
    await check(page.locator("#labText")).toBeFocused();
    await check(page.locator("#labResults")).toContainText("reply changed");
    await page.keyboard.press(tab);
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
    await page.locator("#labPack").focus();
    await page.locator("#labPack").selectOption("digital-payments");
    await check(page.locator("#labText")).toHaveValue(/P7/);
    await check(page.locator("#labPack")).toBeFocused();
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot("practice-compact");
    // Changing industries must replace the case, sample and rules together. The request guard above
    // rejects model calls and writes throughout, even when a copied input already passes its rules.
    for (const pack of industryStarters()) {
      await page.locator("#labPack").selectOption(pack.id);
      await check(page.locator("#labText")).toHaveValue(pack.example);
      await check(page.locator("#labResults h3")).toHaveText("Write a reply first");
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
    // Someone who reached Find while the example loaded must keep their place.
    await page.route("**/assets/a4Practice.js*", async route => {
      await page.locator("#a4FindButton").focus();
      await route.fallback();
    }, { times: 1 });
    await page.goto(base + "/w/demo/console/a4?pack=digital-payments");
    await check(page.locator("#labText")).toHaveValue(/P7/);
    await check(page.locator("#a4FindButton")).toBeFocused();
    await page.goto(base + "/w/demo/console/a4");
    await check(page.locator("#labPack")).toBeVisible();
    await check(page.locator(".a4-lab-editor h3")).not.toBeFocused();
    await page.goto(base + "/w/demo/console/a4?pack=digital-payments#labHelp");
    await check(page.locator("#labText")).toHaveValue(/P7/);
    await check(page.locator(".a4-lab-editor h3")).not.toBeFocused();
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
