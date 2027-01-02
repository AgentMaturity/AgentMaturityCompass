/**
 * The A4 project page in plain words (lane a4-plain): one table of words for every code a person can meet, the raw
 * record kept under "Show the record", the specification as an outline, and only takeable actions as buttons.
 */
import { describe, expect, test } from "vitest";
import { A4_ADMISSIONS, A4_AUTH_SOURCES, A4_GATES, A4_IDENTITY_CHECKS, A4_ITEM_STATUSES, A4_LANES, A4_PROJECT_ROLES, A4_READINESS_STATUSES,
  A4_STAGES, A4_STAGE_STATES, A4_STEPS } from "../../src/contracts/v1/a4Project.js";
import { A4_BLOCKER_KINDS } from "../../src/contracts/v1/a4Readiness.js";
import { a4GateV1Schema } from "../../src/contracts/v1/a4Gate.js";
import { a4DecisionV1Schema } from "../../src/contracts/v1/a4Decision.js";
import { A4_REF_KINDS, a4AnswerSchema } from "../../src/a4/a4Schema.js";
import { notReadyWords as studioWords } from "../../src/a4/a4Words.js";
import { PLAIN, itemWithRecord, notReadyWords, record, short, when } from "../../src/console/assets/a4Plain.js";
import { renderOutline } from "../../src/console/assets/a4Outline.js";
import * as view from "../../src/console/assets/a4View.js";
import { nextMove } from "../../src/console/assets/a4Start.js";

test("ready to finish does not imply the workspace uses the plan", () => {
  const status = (reason: string) => itemWithRecord({ id: "plan_activated", status: "READY", reasonCodes: [reason] }, "plan_activated");
  expect(status("PLAN_SIGNED_NOT_ACTIVATED")).toContain("Signed only");
  expect(status("PLAN_SIGNED_NOT_ACTIVATED")).not.toContain("switched on");
  expect(status("ACTIVATED_AT_COMPLETION")).toContain("Awaiting completion");
  expect(status("PLAN_ACTIVATED")).toContain("Applied at completion");
  expect(status("UNRECOGNIZED")).not.toContain("switched on");
  const hold = (state: string, matchesReview = true) => view.effectHold({ gate: "completion" }, { items: [
    { id: "plan_activated", reasonCodes: ["ACTIVATED_AT_COMPLETION"] },
    { id: "plan_review_opened", reasonCodes: ["APPROVAL_REQUEST:owner-request:sha", state] }
  ] }, { project: { planStorage: { matchesReview, approvalRequestId: "owner-request", status: matchesReview ? "READY" : "REVIEW_CHANGED" } } });
  expect(hold("APPROVAL_STATUS:QUORUM_MET", false)).toMatchObject({ allowed: false });
  expect(hold("REVIEW_STATUS_NOT_READ")).toMatchObject({ allowed: false });
  expect(hold("APPROVAL_STATUS:PENDING")).toMatchObject({ allowed: false });
  expect(hold("APPROVAL_STATUS:QUORUM_MET")).toBeNull();
});

type Table = keyof typeof PLAIN;
const enums: Array<[Table, readonly string[], string]> = [
  ["stage", A4_STAGES, "A4_STAGES"], ["stageState", A4_STAGE_STATES, "A4_STAGE_STATES"], ["step", A4_STEPS, "A4_STEPS"],
  ["lane", A4_LANES, "A4_LANES"], ["gate", A4_GATES, "A4_GATES"], ["projectRole", A4_PROJECT_ROLES, "A4_PROJECT_ROLES"],
  ["authSource", A4_AUTH_SOURCES, "A4_AUTH_SOURCES"], ["admission", A4_ADMISSIONS, "A4_ADMISSIONS"],
  ["identityCheck", A4_IDENTITY_CHECKS, "A4_IDENTITY_CHECKS"], ["itemStatus", A4_ITEM_STATUSES, "A4_ITEM_STATUSES"],
  ["readinessStatus", A4_READINESS_STATUSES, "A4_READINESS_STATUSES"], ["blockerKind", A4_BLOCKER_KINDS, "A4_BLOCKER_KINDS"],
  ["refKind", A4_REF_KINDS, "A4_REF_KINDS"], ["gateStatus", a4GateV1Schema.shape.status.options, "a4Gate status"],
  ["gateStatus", a4GateV1Schema.shape.quorum.shape.status.options, "a4Gate quorum status"],
  ["decision", a4DecisionV1Schema.shape.decision.options, "a4Decision decision"], ["answerSource", a4AnswerSchema.shape.source.options, "a4Answer source"]
];

describe("one table of words", () => {
  test.each(enums)("every %s value (%s) has plain words", (table, values) => {
    const missing = values.filter((value) => typeof PLAIN[table]?.[value as never] !== "string" || !(PLAIN[table] as Record<string, string>)[value]);
    expect(missing).toEqual([]);
  });

  test("an item's words are the ones Studio's refusals and `amc a4 readiness` use", () => {
    const items = ["sod.self_provisioned", "sod", "ask_complete", "understanding_confirmed", "plan_unresolved", "hold.none", "gate.direction",
      "gate.completion", "resources.current", "package.inputs", "release_proposed", "anything_else"].flatMap((id) => [
      { id, reasonCodes: [] }, { id, reasonCodes: ["NO_SECOND_APPROVER"] }, { id, reasonCodes: ["PRODUCED_AT_BUILD"] }, { id, reasonCodes: ["NOT_PROPOSED"] },
      { id, reasonCodes: [], nextAction: { label: "Do the next thing" } }]);
    for (const item of items) expect(notReadyWords(item)).toBe(studioWords(item));
  });
});

describe("words first, record second", () => {
  test("a ready backup selection describes settings and does not claim a backup", () => {
    const status = itemWithRecord({ id: "backup.include_paths", status: "READY", reasonCodes: [] }).split("Show the record")[0];
    expect(status).toContain("Signed backup settings");
    expect(status).toContain("backup or restore");
    expect(status).not.toContain("Backups include the project");
  });
  test("an item says what it checks and its state; its id and codes stay in the record", () => {
    const html = itemWithRecord({ id: "resources.current", status: "BLOCKED", reasonCodes: ["RESOURCE_DRIFTED", "context.promptPackSha256"], nextAction: null });
    expect(html).toContain("The agent&#39;s files are as recorded");
    expect(html).toContain(">blocked<");
    expect(html).toContain("Save an answer under Ask");
    const [words, raw] = html.split("Show the record");
    expect(words).not.toContain("RESOURCE_DRIFTED");
    expect(raw).toContain("<code>resources.current</code> <code>BLOCKED</code> <code>RESOURCE_DRIFTED</code> <code>context.promptPackSha256</code>");
  });

  test("a record is a closed native details named Show the record", () => {
    expect(record("<p>x</p>", "k")).toBe('<details class="a4-record" data-a4-open="record:k"><summary>Show the record</summary><p>x</p></details>');
  });

  test("times are in the reader's time with UTC in the title; long hashes are shortened with the whole value in the title", () => {
    const ts = Date.UTC(2026, 10, 15, 4, 29, 28);
    expect(when(ts)).toContain('title="2026-11-15 04:29:28 UTC"');
    expect(when(ts)).toContain('datetime="2026-11-15T04:29:28.000Z"');
    expect(when(null)).toBe("");
    const hash = "8049661ad77a34d5fed0ba0436a16ea2d9986b1761cf89a55887bd8310cd057f";
    expect(short(hash)).toBe(`<span class="a4-hash" title="${hash}">8049661ad77a…</span>`);
    expect(short("r12")).toBe("r12");
  });

  test("Missing requirements reads as what this step still needs, with every code under the record", () => {
    const readiness = { status: "BLOCKED", nextAction: null, allowed: {}, items: [
      { id: "ask_complete", status: "WAITING", mandatory: true, reasonCodes: ["ANSWER_MISSING:goals"], acknowledged: null, nextAction: null, kind: "evidence_missing" },
      { id: "hypothesis.h-1", status: "NOT_EVALUATED", mandatory: false, reasonCodes: ["HYPOTHESIS_PROPOSED"], acknowledged: null, nextAction: null, kind: null }] };
    const html = view.renderMissing(readiness as never, "aspire");
    const [words, raw] = html.split("Show the record");
    expect(words).toContain("This step is blocked");
    expect(words).toContain("Some questions still need an answer");
    expect(words).toContain("Something that should improve");
    expect(words).not.toMatch(/ANSWER_MISSING|HYPOTHESIS_PROPOSED|<code>ask_complete/);
    expect(raw).toContain("<code>ask_complete</code> <code>WAITING</code>");
    expect(raw).toContain("<code>ANSWER_MISSING:goals</code>");
  });
});

describe("the specification as an outline", () => {
  const aspire = { revisionNo: 5, stage: "aspire", spec: {
    schema: "amc.a4-aspire-spec/v1",
    answers: [{ questionId: "agent", value: "Invoice helper", source: "user" }, { questionId: "forbiddenActions", value: "Never pay an invoice\nNever email suppliers", source: "user" },
      { questionId: "riskTier", value: "critical", source: "inferred" }, { questionId: "audience", value: ["My team", "Suppliers"], source: "user" }],
    brief: { agent: "Invoice helper: sorts supplier invoices", problem: "Invoices are sorted by hand", audience: ["Accounts payable clerks", "Finance manager"],
      goals: ["Sort invoices by due date"], riskTier: "critical", governance: "regulated", stations: ["health"] },
    build: { files: [{ path: ".amc/agents/x/context-graph.json", sha256: "a".repeat(64) }] } } };

  test("Aspire: what was asked and what AMC drafted, under plain headings", () => {
    const html = renderOutline("aspire", aspire);
    expect(html).toContain("<h5>What was asked</h5>");
    expect(html).toContain("<strong>What is the agent called, and what is its job?</strong> Invoice helper");
    for (const heading of ["What it is for", "Who it is for", "Goals", "What it must never do", "How much could go wrong", "Sectors", "What was built and where"]) {
      expect(html).toContain(`<h5>${heading}</h5>`);
    }
    expect(html).toContain("My team, Suppliers"); // a list stands as words, not as code
    expect(html).toContain("<li>Never pay an invoice</li><li>Never email suppliers</li>");
    expect(html).toContain("critical; approvals follow the rules for regulated work");
    expect(html).toContain(".amc/agents/x/context-graph.json");
    expect(html).not.toContain("a".repeat(64));
  });

  test("answers that are codes read in words, the stored value beside them", () => {
    const html = renderOutline("assemble", { spec: { answers: [{ questionId: "providers", value: "stub" }, { questionId: "path", value: "native" },
      { questionId: "autonomy", value: "advise" }, { questionId: "budget", value: "stub budget" }] } });
    expect(html).toContain("<strong>Which AI model builds it?</strong> the stand-in model (canned replies; it says nothing about a real agent) <small class=\"a4-code\">(stub)</small>");
    expect(html).toContain("<strong>How should it be built?</strong> inside AMC <small class=\"a4-code\">(native)</small>");
    expect(html).toContain("give advice without using workspace tools <small class=\"a4-code\">(advise)</small>");
    expect(html).toContain("</strong> stub budget</li>");
    const selected = renderOutline("assemble", { spec: { answers: [{ questionId: "autonomy", value: "act_with_approval" }] } });
    expect(selected).toContain("use only the chosen tools, read without a question, and ask before a change");
  });

  test("a stage with no revision says so; the JSON stays under the record on the card", () => {
    expect(renderOutline("adapt", null)).toContain("Nothing is drafted for Fit it to your rules yet");
    const ctx = { revision: aspire, stageRevision: aspire, allowed: { propose: { allowed: false, reasonCodes: ["A4_STEP_ORDER"] } },
      project: { stage: "aspire", step: "reviewed", revisionNo: 5 }, stage: "aspire", specDraft: false };
    const html = view.renderSpecEditor(ctx as never);
    const [words, raw] = html.split("Show the record");
    expect(words).toContain("<h5>Goals</h5>");
    expect(words).not.toContain('name="spec"');
    expect(raw).toContain('<textarea name="spec"');
    expect(raw).toContain("&quot;riskTier&quot;: &quot;critical&quot;");
  });
});

describe("buttons are only what a person can do now", () => {
  const gate = { gateId: "g1", gate: "completion", revisionNo: 12, status: "PENDING", approvals: 1, required: 2, requestedSeq: 3, bindingDigest: "b".repeat(64),
    decisions: [{ decisionId: "d1", username: "owner", decision: "APPROVE_EXECUTE", ts: Date.UTC(2026, 10, 15, 4, 31, 19), selfApproved: true }], excludedKeys: [] };
  const ctx = { stage: "assemble", gates: [gate], revision: { revisionNo: 12 }, specDraft: false, gateChange: null, me: { userId: "owner" },
    project: { stage: "assemble", step: "reviewed", revisionNo: 12 },
    readiness: { gates: { direction: null, completion: gate }, items: [], staleApprovals: [], bindingDigest: "c".repeat(64), selfApprovalAllowed: false, identityCheck: "users_yaml" },
    allowed: { decide: { allowed: false, reasonCodes: ["A4_DUPLICATE_DECISION"] }, requestChanges: { allowed: true, reasonCodes: [] }, hold: { allowed: true, reasonCodes: [] },
      requestGate: { allowed: false, reasonCodes: [] }, progress: { allowed: false, reasonCodes: ["GATE_PENDING"] } } };

  test("checked plan names can release only an otherwise available completion", () => {
    const approved = { ...gate, stage: "adapt", status: "QUORUM_MET", approvals: 2 };
    const allowed = { ...ctx.allowed, progress: { allowed: true, reasonCodes: [] } };
    const reviewed = { ...ctx, stage: "adapt", gates: [approved], allowed,
      project: { ...ctx.project, stage: "adapt", planStorage: { matchesReview: true, approvalRequestId: "vr" } },
      readiness: { ...ctx.readiness, gates: { direction: null, completion: approved }, items: [
        { id: "plan_activated", reasonCodes: ["ACTIVATED_AT_COMPLETION"] },
        { id: "plan_review_opened", reasonCodes: ["APPROVAL_REQUEST:vr:h", "APPROVAL_STATUS:QUORUM_MET"] }
      ] } };
    const complete = (data: object) => view.renderApprovalsBar(data as never).match(/<button [^>]*data-a4-action="complete"[^>]*>/)?.[0];
    expect(complete(reviewed)).toMatch(/data-reviewers-for="vr" disabled/);
    expect(nextMove(reviewed as never)).toMatchObject({ act: { press: "complete" } });
    for (const held of [
      { ...reviewed, allowed: { ...allowed, progress: { allowed: false, reasonCodes: ["PRINCIPAL_ROLE_INSUFFICIENT"] } } },
      { ...reviewed, specDraft: true },
      { ...reviewed, gateChange: { from: gate, to: { ...gate, revisionNo: 13 } } },
      { ...reviewed, revision: { revisionNo: 13 } },
    ]) {
      expect(complete(held)).toContain("disabled");
      expect(complete(held)).not.toContain("data-reviewers-for");
      expect(nextMove(held as never)).not.toMatchObject({ act: { press: "complete" } });
    }
  });

  test("the Approvals card: no greyed button outside More, each one under More says why, and the codes stay in the record", () => {
    const html = view.renderApprovalsBar(ctx as never);
    const more = html.indexOf('<details data-a4-open="more">');
    const disabled = [...html.matchAll(/<button[^>]*\bdisabled\b/g)].map((match) => match.index ?? 0);
    expect(disabled.length).toBeGreaterThan(0);
    for (const at of disabled) expect(at).toBeGreaterThan(more);
    expect(html.slice(0, more)).toContain('data-a4-action="request-changes"');
    expect(html).toContain("You have already decided this approval request.");
    expect(html).toContain("<strong>Final approval</strong> for version 12: waiting for approvals");
    expect(html).toContain("owner approved on <time");
    const raw = html.slice(html.indexOf("Show the record"));
    expect(raw).toContain("<code>completion</code> gate r12 · <code>PENDING</code>");
    expect(raw).toContain("<code>APPROVE_EXECUTE</code>");
    expect(raw).toContain("2026-11-15 04:31:19 UTC");
  });

  test("a card lists what is not open now under More, with the reason in words", () => {
    const card = { id: "build", title: "Build", render: () => view.actionButton("Build", "build", { allowed: false, reasonCodes: ["A4_STEP_ORDER"] }) };
    const html = view.renderCard(card as never, { ...ctx, project: { ...ctx.project, members: [] } } as never, []);
    expect(html).toContain("More (1 not open now)");
    expect(html).toContain("Not at this step: a stage&#39;s steps run in order, and this one is not the next. (A4_STEP_ORDER)");
  });

  test("a step already done at this stage says so, and a finished stage says where the project is", () => {
    const at = (stage: string, step: string, viewed = stage) => ({ ...ctx, stage: viewed, project: { ...ctx.project, stage, step } });
    const allowed = { allowed: true, reasonCodes: [] };
    expect(view.stepOffer(allowed, at("assemble", "reviewed") as never, "understand")).toMatchObject({ allowed: false,
      note: "Already done at this stage. To do it again, change an answer under Ask; the stage's steps then start again. (A4_STEP_ORDER)" });
    expect(view.stepOffer(allowed, at("assemble", "asked") as never, "build")).toMatchObject({ allowed: false, reasonCodes: ["A4_STEP_ORDER"] });
    expect(view.stepOffer(allowed, at("adapt", "asked", "assemble") as never, "review").note).toContain("This stage is finished: the project is at Fit it to your rules now.");
    expect(view.stepOffer(allowed, at("assemble", "built") as never, "review")).toBe(allowed);
  });

  test("with no open or approved gate, Approve, Request changes, Deny and Complete each say why in words", () => {
    const none = { ...ctx, gates: [], readiness: { ...ctx.readiness, gates: { direction: null, completion: null } } };
    const html = view.renderApprovalsBar(none as never);
    expect(html).not.toContain("Not available at this point.");
    expect(html).toContain("No approval request is waiting for a decision at this stage.");
    expect(html).toContain("Nothing to use yet: no approval at this stage has all the approvals it needs");
  });

  test("Differences name the agent's files for resource paths and never a raw key", () => {
    const html = view.renderDifferences({ from: 11, to: 12, changed: [{ path: "resources.context", from: "a", to: "b" },
      { path: "spec.plan.tasks", from: 1, to: 2 }, { path: "spec.someNewPart", from: 1, to: 2 }] }, { revisionNo: 12 } as never);
    const words = html.slice(0, html.indexOf("Show the record"));
    expect(words).toContain("3 change(s) from version 11 to version 12, in the agent&#39;s files, the plan, other parts of the specification.");
    expect(words).not.toContain("context");
  });
});
