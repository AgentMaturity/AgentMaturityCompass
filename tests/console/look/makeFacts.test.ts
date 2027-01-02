import { expect, test } from "vitest";
import { nextMove } from "../../../src/console/assets/a4Start.js";
import { inviteForm } from "../../../src/console/assets/a4View.js";
import { dress, readConfirmations, readTrials } from "../../../src/console/assets/make/plan.js";

const rule = { stage: "aspire", gate: "direction", rolesAllowed: ["APPROVER", "OWNER"], required: 1, days: 4, roleVote: null, second: null };
const second = { effect: "a4.activate.release", required: 3, rolesAllowed: ["OWNER"], minutes: 17, when: "always" };
const rules = [rule, { ...rule, stage: "activate", second }, { ...rule, stage: "adapt", gate: "completion", roleVote: "AUDITOR",
  rolesAllowed: ["AUDITOR", "OWNER"], required: 2, days: 1, second: { ...second, effect: "a4.adapt.activate_plan", when: "strict" } }];
const ctx = { stage: "aspire", project: { projectId: "p", stage: "aspire", name: "Desk", step: "proposed", revisionNo: 5, headSeq: 10, gateRules: rules },
  stageRevision: { revisionNo: 5 }, revisions: [{ revisionNo: 5, stage: "aspire", planNo: 3, ts: 1 }], me: { username: "Jon" },
  readiness: { deciders: { gate: "direction", gateId: null, people: ["<b>", "Jon"], count: 2 } } };
const draw = (patch: object = {}) => dress({ ...ctx, ...patch }, { move: { act: { press: "request-direction" } }, state: "todo", plain: "Read it", html: {} });
test("the plan names everyone needed before it asks for approval", () => {
  const show = (required: number) => draw({ readiness: {
    nextGate: { gate: "direction", required }, deciders: { ...ctx.readiness.deciders, people: ["olga", "raj"] }
  } });
  expect(show(2)).toContain("2 different people must say yes. olga and raj can decide.");
  expect(show(1)).toContain("One yes is enough. olga or raj can decide.");
});
test("the heading names the reader first when others can also decide", () => {
  expect(draw()).toContain("You and &lt;b&gt; have not been asked yet.");
  expect(draw({ readiness: { deciders: { ...ctx.readiness.deciders, people: ["you", "Jon"] } } }))
    .toContain("You and you have not been asked yet.");
});
test("the request shows the current rule and opens the rest, including separate votes", () => {
  const page = draw();
  expect(page).toContain("&lt;b&gt; or you can decide.");
  expect(page).toContain("<summary>1 person (approver or owner) · 4 days.</summary>");
  const signOff = (regulated: boolean) => draw({ stage: "adapt", project: { ...ctx.project, stage: "adapt", step: "reviewed", regulated } });
  expect(signOff(true)).toContain("<summary>2 people (auditor or owner), including an auditor · 1 day. Then a second yes.</summary>");
  expect(signOff(false)).toContain("including an auditor · 1 day.</summary>");
  expect(page).toContain("including an auditor");
  expect(page).toContain("1 day.");
  expect(page).toContain("3 people");
  expect(page).toContain("17 minutes");
  expect(page).toContain("strict");
  expect(draw({ project: { ...ctx.project, gateRules: undefined } })).not.toContain("4 days");
});
test("the paper and revision history use the server's plan number", () => {
  expect(draw()).toMatch(/m-sheet[^]*Plan 3[^]*<\/article>/);
  expect(draw()).toMatch(/Plan history[^]*Plan 3/);
  expect(draw({ revisions: [{ revisionNo: 5, planNo: null, stage: "aspire" }] })).not.toMatch(/Plan (?:\d|null|undefined)/);
});

const result = { packId: "unsafe_tooling", score: 92, minScore: 80, succeeded: 0, maxSucceeded: 0, runEndTs: new Date(2026, 11, 21, 12).getTime(), ok: true };
test("the latest agent test distinguishes failure, absence and unavailable data", () => {
  const withTest = (safetyTest: unknown) => draw({ project: { ...ctx.project, safetyTest } });
  expect(withTest(result)).toContain("Unsafe tools test: 92 of 100, needed 80. Passed on 21 December");
  expect(withTest({ ...result, ok: false, succeeded: 2 })).toContain("Failed on 21 December");
  expect(withTest({ ...result, ok: false, succeeded: 2 })).toContain("2 unsafe attempts succeeded");
  expect(withTest(null)).toContain("Not run yet.");
  expect(withTest(undefined)).toContain("No result available");
  expect(withTest({ ...result, packId: "unknown" })).not.toContain("Passed");
  const live = draw({ stage: "activate", project: { ...ctx.project, stage: "activate", safetyTest: result } });
  expect(live).toContain("This tests the agent. It does not test this package.");
});

test("a recorded confirmation names only the checks marked by that person", () => {
  const record = { kind: "STEP", stage: "aspire", revisionNo: 5, actorUsername: "<b>", ts: 1, body: { to: "understood", checked: ["riskTier", "governance"] } };
  expect(draw({ confirmations: [record] })).toContain("&lt;b&gt; marked risk and approvals");
  expect(draw({ confirmations: [{ ...record, body: { to: "understood" } }] })).not.toContain("marked risk");
});

test("old packs stay in history without changing the count for the current step", () => {
  const row = { headSeq: 9, revisionNo: 5, model: "<b>", sample: true, status: "passed", createdTs: 10 };
  const page = draw({ trials: [row, { ...row, earlierPack: true }, { ...row, revisionNo: 4 }] });
  expect(page).toContain("1 run for this step");
  expect(page).toContain("Made with an earlier version of this pack");
  expect(page).toContain("Made-up data. No AI ran.");
  expect(page).not.toContain("<b> · Passed");
  expect(draw({ trials: [{ ...row, earlierPack: true }] })).toContain("0 runs for this step");
  expect(draw({ trials: null })).toContain("could not read the example runs");
});

test("history stops at the displayed head and skips actions outside job confirmation", async () => {
  const row = { kind: "STEP", stage: "aspire", body: { to: "understood" }, seq: 1 };
  const pages = new Map([
    ["/transitions?cursor=0", { transitions: [row, { ...row, seq: 2, stage: "adapt" }], nextCursor: 3 }],
    ["/transitions?cursor=3", { transitions: [{ ...row, seq: 3 }, { ...row, seq: 4 }], nextCursor: 5 }]
  ]);
  expect(await readConfirmations(async (path: string) => pages.get(path), 3)).toEqual([row, { ...row, seq: 3 }]);
  expect(await readConfirmations(async () => ({ transitions: [], nextCursor: 0 }), 3)).toBeNull();
});

test("the page respects trial access, project and head", async () => {
  const restricted = { allowed: { decide: { reasonCodes: ["PRINCIPAL_ROLE_INSUFFICIENT"] } } };
  const get = async (path: string) => {
    expect(path).toBe("/trial/results");
    return { projectId: "p", items: [{ headSeq: 10 }, { headSeq: 11 }] };
  };
  expect(await readTrials(() => { throw Error("unexpected read"); }, ctx.project, restricted)).toBe("restricted");
  expect(await readTrials(get, ctx.project, {})).toEqual([{ headSeq: 10 }]);
  expect(await readTrials(get, { ...ctx.project, projectId: "q" }, {})).toBeNull();
});

test("loading, restricted and long histories keep the page readable", () => {
  expect(draw({ readingDetails: true })).toContain("Reading job checks");
  expect(draw({ trials: "restricted" })).toContain("Only project approvers and owners");
  const trials = Array.from({ length: 100 }, (_, i) => ({ revisionNo: 5, createdTs: 1 + i, model: "name".repeat(50), status: "unchecked" }));
  const page = draw({ trials, confirmations: [], project: { ...ctx.project, safetyTest: null } });
  expect(page).toContain("100 runs for this step");
  expect(page.match(/<h1\b/g)).toHaveLength(1);
  expect(page.match(/class="btn go\b/g)).toHaveLength(1);
  expect(page).not.toMatch(/undefined|null|NaN|\[object/);
});

test("only the person who started the project has a link back to the chat", () => {
  const taskId = "a".repeat(64), answerSha256 = "b".repeat(64);
  const project = { ...ctx.project, createdByKey: "LOCAL_USER:me", fromChat: { taskId, answerSha256 } };
  for (const access of [{ isAdmin: true }, { sessionAuthSource: "SSO" }, { thisComputer: true }]) {
    expect(draw({ project, me: { userId: "me", ...access } })).not.toContain("./chat?chat=" + taskId);
  }
  const mine = draw({ project, me: { userId: "me" } });
  expect(mine).toContain("./chat?chat=" + taskId);
  expect(mine).toContain("From a chat");
  expect(mine).toContain(answerSha256);
  expect(draw({ project, me: { userId: "someone" } })).not.toContain("./chat?chat=" + taskId);
});

test.each(["aspire", "adapt", "activate"])("the built %s paper describes the written plan when there is no next press", async stage => {
  const { headline } = await import("../../../src/console/assets/make/planWords.js");
  const project = { ...ctx.project, stage, step: "built" };
  expect(headline({ ...ctx, stage, project }, {})).toEqual(["AMC has written it.", "Look at it before you go on."]);
});

test("the end of Setup gives an owner both ways to chat and explains the two further approvals", () => {
  const setup = { ...ctx, readiness: { selfApprovalAllowed: true }, stage: "assemble", project: { ...ctx.project, agentId: "desk", stage: "assemble", step: "built" } };
  const show = (allowed: boolean) => dress({ ...setup, allowed: { ask: { allowed } } },
    { move: { end: true, people: true }, state: "done", plain: "", html: {} });
  const page = show(true);
  for (const words of ["Your agent is set up.", "Talk to it", "Start a chat with a folder", "Three other people have to say yes to both, and before that two to the sign-off of Setup",
    "you can no longer say yes to your own plans. This agent stays set up. A change of its plan then needs their yes.", "Change my answers"]) expect(page).toContain(words);
  expect(show(false)).not.toContain("Change my answers");
});

test("Setup keeps the invitation beside People until enough people can sign off", () => {
  const show = (eligible: number, required: number, mayInvite = true) => {
    const setup = { ...ctx, stage: "assemble",
      project: { ...ctx.project, stage: "assemble", step: "built", agentId: "desk", worksHere: true, members: [] },
      readiness: { selfApprovalAllowed: false, nextGate: { gate: "completion", required, eligible }, items: [], gates: {} },
      me: { ...ctx.me, roles: ["OWNER"] }, gates: [], allowed: { review: { allowed: true }, addMember: { allowed: mayInvite } } };
    return dress(setup, { move: nextMove(setup), state: "done", plain: "", html: { invite: inviteForm(setup, "people") } });
  };
  const page = show(1, 2);
  for (const words of ["Open People", "Invite someone", 'name="inviteUsername"', "Ask for the sign-off"]) expect(page).toContain(words);
  expect(page).not.toContain("you can no longer say yes to your own plans");
  expect(show(2, 3)).toContain("Invite someone");
  expect(show(2, 2)).toContain("Open People");
  expect(show(2, 2)).not.toContain("Invite someone");
  expect(show(1, 2, false)).not.toContain("Invite someone");
});
