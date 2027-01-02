import { describe, expect, test, vi } from "vitest";
import { answerWords, boxText, checksOpen, headline, landAnswers, lastClosed, marks, missing, openGate, placeName, pressOf, riskAnswers, voters } from "../../../src/console/assets/make/planWords.js";
import { reached, releaseWords } from "../../../src/console/assets/make/release.js";

/** What the page of a plan says, from what the server says. The order of the steps is nextMove's (tests/a4/firstRun.test.ts). */
type Row = Record<string, unknown>;
const NINA = "LOCAL_USER:u-nina", LENA = "LOCAL_USER:u-lena";
const people = [{ username: "nina", principalKey: NINA, projectRoles: ["owner"] }, { username: "lena", principalKey: LENA, projectRoles: ["approver"] }, { username: "ben", principalKey: "LOCAL_USER:u-ben", projectRoles: ["reviewer"] }];
const base = (project: Row = {}, more: Row = {}): any => ({ me: { userId: "u-nina", username: "nina" }, stage: (project.stage ?? "aspire"), gates: [], allowed: { understand: { allowed: true }, decide: { allowed: false, reasonCodes: [] } },
  readiness: { items: [], gates: {} }, answers: [{ questionId: "riskTier", value: "high" }, { questionId: "stations", value: ["health"] }, { questionId: "governance", value: "regulated" }, { questionId: "markets", value: [] }],
  stageRevision: { revisionNo: 2 }, revisions: [{ revisionNo: 2, createdByKey: NINA, ts: 1 }], ...more, project: { projectId: "p", name: "Visit Helper", stage: "aspire", step: "asked", members: people, revisionNo: 2, ...project } });
const gate = (status: string, more: Row = {}): Row => ({ gateId: "g", gate: "direction", stage: "aspire", status, required: 2, approvals: 1, expiresTs: Date.UTC(2026, 11, 24, 12), requestedByKey: NINA, excludedKeys: [NINA], decisions: [], ...more });
const waiting = (more: Row = {}, step = "proposed") => base({ step }, { gates: [gate("PENDING")], readiness: { items: [], gates: { [step === "proposed" ? "direction" : "completion"]: gate("PENDING") } }, ...more });
const press = (name: string) => ({ act: { press: name } });

describe("the two lines at the top", () => {
  test("a person who may check sees how AMC understood it, others see what is missing", () => {
    const own = base({}, { understandingCurrent: true });
    expect(checksOpen(own)).toBe(true);
    expect(headline(own, {})).toEqual(["This is how AMC understood you.", "Is it right?"]);
    const other = base({}, { understandingCurrent: true, allowed: { understand: { allowed: false } } });
    expect(checksOpen(other)).toBe(false);
    expect(headline(other, {})).toEqual(["The questions are answered.", "Now somebody checks the answers."]);
    expect(boxText(other, {})).toContain("Nothing is needed from you now.");
    const gaps = base({}, { understandingCurrent: true, readiness: { items: [{ id: "ask_complete", reasonCodes: ["ANSWER_MISSING:audience"] }] } });
    expect(checksOpen(gaps)).toBe(false);
    expect(missing(gaps)).toEqual({ ids: ["audience"], brief: true });
    expect(headline(gaps, {})[1]).toBe("Some answers are still missing.");
  });
  test("an open question says whose turn it is", () => {
    expect(headline(waiting(), {})).toEqual(["You asked for approval.", "Someone else decides next."]);
    const byLena = gate("PENDING", { requestedByKey: LENA });
    expect(headline(waiting({ gates: [byLena], readiness: { items: [], gates: { direction: byLena } } }), {})[0]).toBe("You worked on this plan."); // Nina wrote it, Lena asked
    const lena = { userId: "u-lena", username: "lena" };
    expect(headline(waiting({ me: lena, allowed: { decide: { allowed: true, reasonCodes: [] } } }), {})).toEqual(["It is your turn.", "Is this plan right?"]);
    expect(headline(waiting({ me: lena, allowed: { decide: { allowed: false, reasonCodes: ["A4_DUPLICATE_DECISION"] } } }), {})[0]).toBe("You have answered.");
    expect(headline(waiting({ me: { userId: "u-ben", username: "ben" } }), {})[1]).toBe("You do not have to do anything.");
  });
  test.each([["DENIED", "The answer was no."], ["CHANGES_REQUESTED", "A change was asked for."], ["EXPIRED", "The time to answer is over."], ["STALE", "The plan has changed."]])("a question that ended as %s", (status, words) => {
    const ctx = base({ step: "proposed" }, { gates: [gate(status)] });
    expect(lastClosed(ctx)?.status).toBe(status);
    expect(headline(ctx, {})[0]).toBe(words);
  });
  test("a word the page does not know is not made into a claim", () => {
    const ctx = base({ step: "proposed" }, { gates: [gate("constructor")] });
    expect(lastClosed(ctx)).toBeNull();
    expect(headline(ctx, {})[0]).toBe("The plan is ready.");
  });
  test("paused, ended and another part come first", () => {
    expect(headline(base({ hold: 1, holdReason: "Too many errors" }), {})).toEqual(["This agent is paused.", "Too many errors"]);
    expect(headline(base({ stage: "retired" }), {})[0]).toBe("This agent has ended.");
    expect(headline(base({ stage: "adapt" }, { stage: "aspire" }), {})).toEqual(["This is Job.", "The agent now stands at Rules."]);
  });
});

describe("the press and what it does", () => {
  test("one press asks for approval with every record that is missing on the way", () => {
    expect(pressOf(base(), press("confirm"))).toEqual({ label: "Ask for approval", chain: ["confirm", "explain", "propose", "request-direction"] });
    expect(pressOf(base({ step: "explained" }), press("propose"))!.label).toBe("Ask for approval");
  });
  test("a run of an AI is never started by a press with another name", () => {
    const setup = base({ stage: "assemble", step: "proposed" });
    expect(pressOf(setup, press("complete"))).toEqual({ label: "Go on to the build", chain: ["complete"] });
    expect(pressOf(setup, press("build"))!.label).toBe("Start the AI run");
    expect(boxText(setup, press("build"))).toContain("can charge for it");
    expect(boxText(setup, press("build"))).toContain("It reads without a question, and asks before it changes something.");
    expect(boxText({ ...setup, stageRevision: { spec: { session: { tools: "none" } } } }, press("build"))).toContain("uses no tool");
    expect(pressOf(base({ step: "proposed" }), press("complete"))!.chain).toEqual(["complete", "build"]);
  });
  test("only the people named for this request can be named on the page", () => {
    const candidate = (count: number | null, names: string[] | null) => base({ step: "proposed" }, { readiness: {
      nextGate: { gate: "direction", required: 1 }, deciders: { gate: "direction", gateId: null, count, people: names }
    } });
    expect(voters(base())).toEqual([]);
    expect(voters(candidate(2, ["nina", "Jon"]))).toEqual(["you", "Jon"]);
    expect(boxText(candidate(2, null), press("request-direction"))).toContain("2 people can decide");
    expect(boxText(candidate(0, []), press("request-direction"))).toContain("Nobody can decide");
    expect(boxText(candidate(null, null), press("request-direction"))).toContain("AMC cannot say who may decide here right now.");
    const pending = waiting();
    pending.readiness.deciders = { gate: "direction", gateId: "g", count: 2, people: ["Mia", "Jon"] };
    expect(boxText(pending, {})).toContain("One person still has to say yes: Mia or Jon.");
    pending.readiness.gates.direction.approvals = 0;
    expect(boxText(pending, {})).toContain("Two people still have to say yes: Mia and Jon.");
    pending.readiness.deciders.gateId = "other";
    expect(boxText(pending, {})).not.toContain("Mia");
    expect(boxText(waiting(), {})).toMatch(/^1 of 2 said yes\. The request ends on 24 December/);
    expect(openGate(waiting())!.kind).toBe("direction");
  });
});

test("answers are shown as words, never with the brackets of a file", () => {
  expect(answerWords({ questionId: "audience", value: ["My team", "Lena"] })).toBe("My team, Lena");
  expect(answerWords({ questionId: "markets", value: [] })).toBe("none");
  expect(answerWords({ questionId: "riskTier", value: "high" })).toBe("High");
  // What the file keeps as a sign is said as a person says it.
  const say = (questionId: string, value: unknown) => answerWords({ questionId, value });
  expect([say("riskTier", "med"), say("languages", ["en", "pt-BR", "plain English"]), say("markets", ["EU"]), say("providers", "stub"), say("providers", "anthropic:claude-opus-5-6")])
    .toEqual(["Medium", "English, Brazilian Portuguese, plain English", "The European Union", "Made-up answers. No AI runs.", "Anthropic, claude-opus-5-6"]);
});
test("a plan that waits for a fact does not call itself ready", () => {
  const ctx = base({ stage: "adapt", step: "proposed" });
  expect(headline(ctx, { open: 1 })).toEqual(["The plan is nearly ready.", "AMC asks one more thing."]);
  expect(headline(ctx, { open: 3 })[1]).toBe("AMC asks 3 more things.");
  expect(headline(ctx, {})).toEqual(["The plan is ready.", "Nobody has been asked yet."]);
});
test("questions of a later part are counted in the words of this page", () => {
  const ctx = base({ stage: "activate" }, { readiness: { items: [{ id: "ask_complete", reasonCodes: ["ANSWER_MISSING:target", "ANSWER_MISSING:onCall"] }] } });
  expect(boxText(ctx, { act: { label: "Answer the first question" } })).toBe("AMC needs 2 answers for this part. It takes about a minute.");
});

describe("the three marked words", () => {
  test("a place that nobody named is a gap, not a guess", () => {
    expect(marks(base())).toEqual([{ words: "high", gap: false }, { words: "strict", gap: false }, { words: "a country you have not named", gap: true }]);
    expect(placeName("XX")).toBe("XX");
    expect(placeName("DE")).toBe("Germany");
  });
  test("answers that hang on each other go out together", () => {
    expect(riskAnswers("low")).toEqual([{ questionId: "riskTier", value: "low" }, { questionId: "governance", value: "standard" }]);
    expect(landAnswers(base(), ["US"]).map(({ questionId }) => questionId)).toEqual(["markets", "stations", "governance"]);
    expect(landAnswers(base(), [])[0]).toEqual({ questionId: "markets", value: null });
  });
});

describe("the way to live work", () => {
  const server = { options: { workspace: { start: { deployFromHere: true } } } };
  const live = (project: Row, more: Row = {}) => base({ stage: "activate", ...project }, { ...server, ...more });
  test("live is only what the agent itself names as deployed", () => {
    expect(reached(live({ step: "completion_approved" }))).toBe(1);
    expect(reached(live({ step: "built" }, { readiness: { items: [{ id: "deployment.receipt", status: "READY" }] } }))).toBe(2);
    expect(reached(live({ deployedReleaseId: "rel-1" }))).toBe(3);
    expect(reached(base({ stage: "adapt" }, { stage: "activate" }))).toBe(0);
  });
  test("this computer is no server: it says so and offers no press that cannot work", () => {
    expect(releaseWords(base({ stage: "activate" }), {})[1]).toBe("Live work needs a server.");
    // The server says that this agent runs on AMC itself: then it has a place to work already.
    const [quiet, loud, text] = releaseWords(base({ stage: "activate", name: "Reminder writer", worksHere: true }), {});
    expect([quiet, loud]).toEqual(["Reminder writer works here.", "Live work needs a server."]);
    expect(text).toContain("Chat");
  });
  test("people are asked twice, and no number is said that the server did not say", () => {
    const met = (code?: string) => live({ step: "proposed" }, { gates: [gate("QUORUM_MET", { stage: "activate" })], readiness: { gates: { direction: gate("QUORUM_MET", { stage: "activate" }) },
      items: [{ id: "release_effect", status: "MISSING", reasonCodes: code ? [`APPROVAL_STATUS:${code}`] : [] }] } });
    expect(releaseWords(met(), {})[1]).toBe("Now it needs their yes again.");
    for (const code of [undefined, "PENDING", "QUORUM_MET"]) expect(releaseWords(met(code), {}).join(" ")).not.toMatch(/\b(both|two|minutes|hours)\b/i);
    expect(releaseWords(met("QUORUM_MET"), {})[1]).toBe("AMC can pack it.");
    expect(releaseWords({ ...met("QUORUM_MET"), stageRevision: { spec: { proposal: { leases: { staging: { ttlHours: 24 } } } } } }, {})[2]).toContain("works for 24 hours");
  });
  test("AMC never says that it starts something", () => {
    expect(releaseWords(live({ step: "built" }), {})[1]).toBe("Someone starts it on your server.");
    expect(releaseWords(live({ step: "completion_approved" }), {})[1]).toBe("Write down when it runs for real.");
  });
});

test("one missing fact can settle many rules and only a non-strict owner gets a reason field", async () => {
  const { nextMove } = await import("../../../src/console/assets/a4Start.js");
  const { dress } = await import("../../../src/console/assets/make/plan.js");
  const draw = (owner: boolean, strict: boolean, edit = true) => {
    const allowed = { ask: { allowed: edit }, acknowledge: { allowed: owner }, requestGate: { allowed: false, reasonCodes: ["plan_unresolved"] } };
    const ctx = base({ stage: "adapt", step: "proposed" }, { allowed, readiness: { allowed, items: [
      { id: "plan_no_missing_facts", reasonCodes: ["ANSWER_NEEDED:useCases"] },
      { id: "plan_unresolved", status: "WAITING", mandatory: true, acknowledged: null,
        reasonCodes: [...Array.from({ length: 10 }, (_, i) => `UNRESOLVED:${i}`), ...(strict ? ["REGULATED_READY_PLAN_ONLY"] : [])] }
    ] } });
    return dress(ctx, { move: nextMove(ctx), state: "todo", html: {} });
  };
  expect(draw(true, false)).toContain("Some rules need one more answer");
  expect(draw(true, false)).toContain("10 rules depend on something AMC does not know yet: What does it do?");
  expect(draw(true, false)).toContain("&amp;part=rules&amp;ask=useCases");
  expect(draw(true, false)).toContain("Go on without the answer");
  expect(draw(true, true)).toContain("This plan is strict, so AMC needs the answer.");
  expect(draw(true, true)).not.toContain("Go on without the answer");
  expect(draw(false, false)).toContain("Only a project owner");
  expect(draw(false, false, false)).not.toContain("&amp;ask=");
});

test("a person alone can reread and approve a low-risk job", () => {
  const solo = base({ members: people.slice(0, 1) }, { answers: [{ questionId: "riskTier", value: "low" }], options: { workspace: { start: { practiceAvailable: true } } } });
  expect(headline(solo, {})).toEqual(["The questions are answered.", "Read them once more."]);
  expect(headline({ ...solo, project: { ...solo.project, step: "understood" } }, {})[1]).toBe("You may approve it yourself.");
  expect(headline({ ...solo, answers: [{ questionId: "riskTier", value: "high" }] }, {})[1]).toBe("Now somebody checks the answers.");
});

test.each([1, 2])("a solo reviewer needs the stated number of approvals for sign-off (%s)", required => {
  const ctx = base({ step: "reviewed", members: people.slice(0, 1) }, { readiness: { items: [], gates: {}, selfApprovalAllowed: true, nextGate: { required } } });
  expect(headline(ctx, {})[1]).toBe(required === 1 ? "You may sign it off yourself." : "Nobody has been asked yet.");
});

test.each(["ollama", "stub"])("the build with %s has no company charge", provider => {
  const setup = base({ stage: "assemble", step: "proposed" }, { stageRevision: { spec: { session: { provider } } } });
  expect(boxText(setup, press("build"))).toContain("This starts the AI that the plan names.");
  expect(boxText(setup, press("build"))).not.toContain("can charge");
});

import { knownBefore, mayAlone } from "../../../src/console/assets/make/planWords.js";
import { renderMissing } from "../../../src/console/assets/a4View.js";

const alone = (risk: string, more: Row = {}, project: Row = {}) => base({ step: "understood", members: people.slice(0, 1), ...project },
  { answers: [{ questionId: "riskTier", value: risk }], options: { workspace: { start: { practiceAvailable: true } } }, ...more });

test.each(["low", "med"])("one person can approve a new %s risk plan after reading the saved answers", async risk => {
  const ctx = alone(risk);
  const agentKnown = await knownBefore(ctx, async (path: string) => {
    expect(path).toBe("/revisions/2");
    return { resourceDigests: { brief: { agentConfigSha256: null, contextGraphSha256: null } } };
  });
  expect(agentKnown).toBe(false);
  expect(headline({ ...ctx, agentKnown }, {})[1]).toBe("You may approve it yourself.");
});

test("raising risk before writing the plan takes account of whether this is practice", () => {
  const high = alone("high", { readiness: { selfApprovalAllowed: true, items: [] } });
  expect(mayAlone(high)).toBe(false);
  expect(mayAlone({ ...high, project: { ...high.project, practiceActive: true } })).toBe(true);
});

test("two people in the project need a second reader", () => {
  expect(headline(alone("low", {}, { members: people.slice(0, 2) }), {})[1]).toBe("Somebody else has to say yes.");
});

test.each([null, { agentConfigSha256: "saved", contextGraphSha256: null }, { agentConfigSha256: null, contextGraphSha256: "saved" }])(
  "the plan waits for the agent's earlier risk (%j)", async brief => {
    const ctx = alone("low");
    const agentKnown = await knownBefore(ctx, async () => brief && { resourceDigests: { brief } });
    const saved = { ...ctx, agentKnown };
    expect(agentKnown).toBe(true);
    expect(headline(saved, {})[1]).toBe("The plan will say who approves it.");
    expect(boxText(saved, press("request-direction"))).toContain("its earlier risk counts too");
    const { dress, planActs } = await import("../../../src/console/assets/make/plan.js");
    const checking = { ...saved, understandingCurrent: true, project: { ...saved.project, step: "asked" },
      answers: [...saved.answers, { questionId: "governance", value: "simple" }, { questionId: "markets", value: ["in"] }] };
    vi.stubGlobal("document", { querySelector: () => null });
    try {
      for (const [at, words] of ["Is the risk", "Who approves?", "Does it work in"].entries()) {
        planActs["m-look"](String(at));
        const page = String(dress(checking, { move: {}, html: {} }));
        expect(page).toContain(words);
        expect(page).not.toContain("you may approve this plan yourself");
        if (at === 1) expect(page).toContain("its earlier risk counts too");
      }
    } finally { vi.unstubAllGlobals(); }
  });

test.each([true, false])("the missing approver stays in the record when solo approval is %s", permitted => {
  const item = { id: "members.candidates", status: "MISSING", reasonCodes: ["NO_SECOND_APPROVER"], mandatory: true, evidence: [] };
  const text = renderMissing({ status: "BLOCKED", items: [item], allowed: {} }, "aspire", undefined, permitted);
  const needed = text.split("Needed before you go on")[1]!.split("Good to have")[0]!;
  expect(needed.includes("Nothing.")).toBe(permitted);
  expect(text.slice(text.indexOf("Mandatory"))).toContain("NO_SECOND_APPROVER");
});

test.each(["aspire", "assemble", "adapt", "activate"])("a changed resource calls for a new version of %s", async stage => {
  const { outOfDate } = await import("../../../src/console/assets/make/planWords.js");
  const ctx = base({ stage, step: "proposed" }, { readiness: { gates: {}, items: [{ id: "resources.current", status: "BLOCKED", reasonCodes: ["RESOURCE_DRIFTED"] }] } });
  const move = { act: { label: "Change an answer" } };
  expect(outOfDate(ctx, move)).toBe(true);
  expect(outOfDate(ctx, {})).toBe(false);
  expect(headline(ctx, move)).toEqual(["A rule or a file has changed.", "Make a new version."]);
  expect(boxText(ctx, move)).toBe((stage === "aspire" ? "" : "It can stay as it is. ") + "AMC then makes a new version with the rules and files of today. You go through its steps once more.");
  const { dress } = await import("../../../src/console/assets/make/plan.js");
  const page = String(dress({ ...ctx, allowed: { ...ctx.allowed, ask: { allowed: true } },
    options: { workspace: { start: { deployFromHere: true } } } }, { move, state: "todo", html: {} }));
  const box = page.split('aria-label="What to do now">')[1]!.split("</section>")[0]!;
  expect(box.match(/class="btn go/g)).toHaveLength(1);
  expect(box).toContain("Change my answers");
});

test("Setup describes the tools and when the agent must ask", () => {
  expect(answerWords({ questionId: "tools", value: ["fs.read", "fs.edit"] })).toBe("Read files, Edit files");
  expect(answerWords({ questionId: "autonomy", value: "act_with_approval" })).toBe("Use tools, and ask before a change");
  expect(answerWords({ questionId: "autonomy", value: "advise" })).toBe("Give advice only");
});

test("a pending plan names an empty list of eligible readers for this request", () => {
  const ready = { ...waiting().readiness, deciders: { gate: "direction", gateId: "g", count: 0 } };
  expect(headline(waiting({ readiness: ready }), {})).toEqual(["You asked for approval.", "Nobody can decide it yet."]);
  const older = { ...ready, deciders: { ...ready.deciders, gateId: "another" } };
  expect(headline(waiting({ readiness: older }), {})[1]).toBe("Someone else decides next.");
});

test("finished Setup offers a chat and separates sign-off from a change of plan", async () => {
  const { dress } = await import("../../../src/console/assets/make/plan.js");
  const ctx = base({ stage: "assemble", step: "built", agentId: "clinic", worksHere: true }, {
    allowed: { review: { allowed: true } }, readiness: { items: [], gates: {}, selfApprovalAllowed: false },
    stageRevision: { spec: { session: { provider: "stub", tools: "none" } } }
  });
  const page = String(dress(ctx, { move: { end: true }, state: "done", html: {} }));
  expect(page).toContain("Talk to it");
  expect(page).not.toContain("Start a chat with a folder");
  expect(page).toContain("It stays set up as it is. A change of this plan needs a yes from somebody else.");
  expect(page).toContain("Ask for the sign-off");
  expect(page).toContain("Open People");
});

test("plan answers keep short lists together and give complete sentences their own stops", () => {
  const answer = (value: string[]) => answerWords({ questionId: "goals", value });
  expect(answer(["Draft", "Review"])).toBe("Draft, Review");
  expect(answer(["Draft.", "Review", "Is it ready?"])).toBe("Draft. Review. Is it ready?");
});

test("the plan joins the people and actions of a job without repeating stops", async () => {
  const { dress } = await import("../../../src/console/assets/make/plan.js");
  const ctx = base({}, { understandingCurrent: true });
  const answers = [...ctx.answers, { questionId: "audience", value: ["My team.", "Jo."] },
    { questionId: "forbiddenActions", value: ["Write or delete files.", "Send mail."] }];
  const page = String(dress({ ...ctx, answers }, { move: press("confirm"), state: "todo", html: {} })).replace(/<[^>]+>/g, "");
  expect(page).toContain("Its answers go to my team and Jo.");
  expect(page).toContain("It must never write or delete files, or send mail.");
});

test("the plan says You only to people who approved the current request", () => {
  const yes = (username: string) => ({ username, decision: "APPROVE_EXECUTE" });
  const members = people.map(person => person.username === "ben" ? { ...person, projectRoles: ["approver"] } : person);
  const ctx = base({ step: "proposed", members }, {
    gates: [
      gate("STALE", { gateId: "earlier", requestedByKey: LENA, excludedKeys: [LENA], decisions: [yes("nina")] }),
      gate("QUORUM_MET", { approvals: 2, decisions: [yes("ben"), yes("lena")] })
    ],
    readiness: { items: [], gates: { direction: { gateId: "g", status: "QUORUM_MET", required: 2, approvals: 2 } } }
  });
  expect(headline({ ...ctx, me: { userId: "u-lena", username: "lena" } }, { waits: true }))
    .toEqual(["You said yes to the plan.", "Its maker goes on."]);
  expect(headline(ctx, {})).toEqual(["They said yes to the plan.", "Now carry it out."]);
});
