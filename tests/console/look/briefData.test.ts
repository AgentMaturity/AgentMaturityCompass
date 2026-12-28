import { describe, expect, test } from "vitest";
import { LAST, NOTHING, answersFromPlan, answersToSend, changedAnswers, countAnswered, emptyAnswers, nextOpen } from "../../../src/console/assets/make/answers.js";
import { listed, needs, otherPeople, serverBox } from "../../../src/console/assets/make/needs.js";
import { refusal, surelyRefused } from "../../../src/console/assets/make/words.js";
import { explainError } from "../../../src/console/assets/a4Start.js";
import { QUESTIONS as ASKED, answerGaps } from "../../../src/a4/spec/aspire.js";

/** The words of the five questions, and what they become in the plan. No page and no server here. */
const said = { job: "Find visits that have no time yet.", read: ["Visit lists", "Rooms"], readers: "The front desk\nLena", never: ["Pay anything"], good: "It names the file.", later: [] };
const whole = { answers: said, name: " Visit Helper ", field: "health", risk: "high" };
const asMap = (sent: { questionId: string; value: unknown }[]) => Object.fromEntries(sent.map(({ questionId, value }) => [questionId, value]));

describe("what the five answers become", () => {
  test("every sentence goes to the question of the plan that it answers", () => {
    expect(asMap(answersToSend(whole))).toEqual({ agent: "Visit Helper: Find visits that have no time yet.", problem: said.job, goals: [said.job],
      constraints: ["It may read only: Visit lists; Rooms"], audience: ["The front desk", "Lena"], forbiddenActions: ["Pay anything"], successMetrics: ["It names the file."],
      stations: ["health"], riskTier: "high", governance: "regulated" });
  });

  test("the server misses nothing but the level of detail, which it takes from the first write", () => {
    const sent = answersToSend(whole).map((answer) => ({ ...answer, source: "user", answeredAtRevision: 1 }));
    expect(answerGaps(sent as never)).toMatchObject({ missing: ["expertise"], invalid: [] });
    expect(sent.every(({ questionId }) => ASKED.some(({ id }) => id === questionId))).toBe(true);
  });

  test("what a person did not say is left out, so the plan says that it is open", () => {
    const open = asMap(answersToSend({ ...whole, answers: { ...emptyAnswers(), job: "Sort letters.", later: ["read", "good"] }, risk: "low" }));
    expect(Object.keys(open).sort()).toEqual(["agent", "goals", "governance", "problem", "riskTier", "stations"]);
    expect(open.governance).toBe("standard");
  });

  test("nothing yet is an answer too, and the rules of an idea stand beside it", () => {
    expect(asMap(answersToSend({ ...whole, answers: { ...said, read: [NOTHING] }, rules: ["Check HIPAA."] })).constraints).toEqual(["It may read nothing yet", "Check HIPAA."]);
  });
});

describe("the same answers, read again from the plan", () => {
  test("come back as they were said", () => {
    const back = answersFromPlan(answersToSend({ ...whole, rules: ["Check HIPAA."] }));
    expect(back).toEqual({ answers: said, name: "Visit Helper", field: "health", risk: "high", rules: ["Check HIPAA."] });
  });

  test("an agent that may read nothing yet still says so", () => {
    expect(answersFromPlan(answersToSend({ ...whole, answers: { ...said, read: [NOTHING] } })).answers.read).toEqual([NOTHING]);
  });

  test("a plan that an older page wrote keeps its own words", () => {
    const back = answersFromPlan([{ questionId: "agent", value: "Sorter" }, { questionId: "problem", value: "Letters lie around: too long." }, { questionId: "constraints", value: ["Read-only"] }]);
    expect(back.answers).toMatchObject({ job: "Letters lie around: too long.", read: ["Read-only"] });
    expect(back.name).toBe("");
  });

  test("a colon in the name or in the job does not move the border between them", () => {
    const named = { ...whole, name: "Ward 3: Visits", answers: { ...said, job: "Find this: open visits." } };
    expect(answersFromPlan(answersToSend(named))).toMatchObject({ name: "Ward 3: Visits", answers: { job: "Find this: open visits." } });
  });

  test("only a changed answer is sent, and an emptied one is taken back", () => {
    const before = answersToSend(whole);
    expect(changedAnswers(before, answersToSend(whole))).toEqual([]);
    const now = answersToSend({ ...whole, answers: { ...said, never: ["Pay anything", "Delete a file"], good: "" } });
    expect(changedAnswers(before, now)).toEqual([{ questionId: "forbiddenActions", value: ["Pay anything", "Delete a file"] }, { questionId: "successMetrics", value: null }]);
  });
});

test("the next question is the first that is open and was not put off", () => {
  expect(nextOpen(emptyAnswers())).toBe(0);
  expect(nextOpen({ ...said, read: [] })).toBe(1);
  expect(nextOpen({ ...said, read: [], good: "", later: ["read"] })).toBe(4);
  expect(nextOpen({ ...said, read: [], later: ["read"] })).toBe(LAST);
  expect(countAnswered({ ...said, read: [], later: ["read"] })).toBe(4);
});

describe("what a real job also needs", () => {
  const user = (username: string, ...roles: string[]) => ({ userId: username, username, roles, status: "ACTIVE" });
  const me = user("mia", "OWNER");
  const text = (state: object) => String(needs({ me, workspace: { start: { people: 3, deployFromHere: false } }, ...state } as never)).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  test("an AI with a key is named, a local one is never called connected", () => {
    const ai = (id: string, local: boolean, configured: boolean) => ({ id, local, credential: local ? null : { configured } });
    expect(text({ ais: [ai("anthropic", false, true), ai("openai", false, false), ai("ollama", true, false)] })).toContain("Anthropic has a key here.");
    expect(text({ ais: [ai("ollama", true, false)] })).toContain("No online AI has a key here yet.");
    expect(text({ ais: null })).toContain("could not look up which AI");
    expect(text({})).toContain("AMC looks which AI is connected.");
  });

  test("only people who may say yes are named, and never the person alone", () => {
    const say = (...found: unknown[]) => otherPeople(found as never, me, 9)[0];
    expect(say(me, user("lena", "APPROVER"), user("daniel", "OWNER"), user("ben", "VIEWER"), { ...user("old", "OWNER"), status: "DISABLED" })).toBe("lena and daniel can say yes to a plan.");
    expect(say(me, user("ben", "AUDITOR"))).toContain("What comes after that needs a yes from two other people.");
    expect(otherPeople(null, me, undefined)[0]).toBe("AMC could not count the people in this workspace.");
    expect(otherPeople(undefined, me, 1)[0]).toContain("Nobody else can sign in here yet.");
  });

  test("a list of names reads like a sentence", () => {
    expect([listed([]), listed(["A"]), listed(["A", "B"]), listed(["A", "B", "C"], "or")]).toEqual(["", "A", "A and B", "A, B or C"]);
  });

  test("words of the server stay words, also between the marks of a command", () => {
    expect(String(serverBox("Run `amc <up>` & wait"))).toContain("Run <code>amc &lt;up&gt;</code> &amp; wait");
  });
});

describe("when the server says no", () => {
  const error = (status: number | undefined, code?: string, message = "x") => Object.assign(new Error(message), { status, code, data: { ok: false, error: message } });
  test("each refusal becomes what happened and what to do", () => {
    expect(refusal(error(401))[0]).toBe("You are signed out.");
    expect(refusal(error(429))[0]).toBe("That was too fast for AMC.");
    expect(refusal(error(undefined))[1]).toContain("AMC does not do it twice.");
    expect(refusal(error(409, "APPROVAL_POLICY_MISSING"))[0]).toBe("An owner must save the first approval rules.");
    expect(refusal(error(409, "A4_PACK_CHANGED"))[0]).toBe("This idea was updated.");
    expect(refusal(error(423, "A4_VAULT_LOCKED"))[0]).toBe("The safe is locked.");
  });

  test("no answer at all is said in words, not in the words of the browser", () => {
    expect(explainError(new TypeError("Failed to fetch"))).toEqual({ sentence: "AMC did not answer. Check that it is running (amc up in the workspace folder), then try again.", detail: null, next: null, code: null });
  });
  test("only a clear no lets go of the request, and never after a try without an answer", () => {
    expect(surelyRefused(error(409, "A4_PACK_CHANGED"))).toBe(true);
    expect(surelyRefused(error(409, "A4_PACK_CHANGED"), true)).toBe(false);
    expect(surelyRefused(error(undefined))).toBe(false);
  });
});

test("an unsaved job is kept apart from the answers another paper sends", async () => {
  const { renderBrief } = await import("../../../src/console/assets/make/briefView.js");
  const view = (at: number) => String(renderBrief({ ...whole, project: { projectId: "p" }, mayChange: true, at, jobDraft: "Draft <b>", workspace: {} } as never));
  expect(view(0)).toContain("Draft &lt;b&gt;</textarea>");
  expect(view(3)).toContain("Not saved yet");
  expect(view(3)).toContain(said.job);
});

test("the two start forms explain the same choice and the earlier risk of an existing agent", async () => {
  const { renderBrief } = await import("../../../src/console/assets/make/briefView.js");
  const { approverChoiceHtml } = await import("../../../src/console/assets/a4View.js");
  const start = { practiceAvailable: true };
  const brief = String(renderBrief({ ...whole, workspace: { start }, mayChange: true, at: LAST } as never));
  const explanation = approverChoiceHtml(start).match(/While nobody else is here[^<]+/)![0];
  expect(explanation).toContain("its earlier risk counts too");
  for (const form of [brief, approverChoiceHtml(start), approverChoiceHtml(start, { fold: true })]) {
    for (const text of ["Who says yes to the first steps?", "That depends on the risk", "Only me, to practise", explanation]) expect(form).toContain(text);
  }
});

test("saved answers that cannot be changed point to the plan", async () => {
  const { renderBrief } = await import("../../../src/console/assets/make/briefView.js");
  const page = String(renderBrief({ ...whole, workspace: {}, project: { projectId: "p" }, mayChange: false, at: 0 } as never));
  expect(page).toContain("You cannot change them now. The plan says what comes next.");
  expect(page).not.toContain("You may approve");
});

test("the setup pages count the largest applicable approval requirement", async () => {
  const { others } = await import("../../../src/console/assets/a4Plain.js") as unknown as { others: (rules: object[] | undefined, stages?: string[]) => string };
  const { renderIntro } = await import("../../../src/console/assets/a4Start.js");
  const { approverChoiceHtml } = await import("../../../src/console/assets/a4View.js");
  const gateRules = [{ stage: "assemble", gate: "direction", required: 8 }, { stage: "assemble", gate: "completion", required: 3 },
    { stage: "adapt", gate: "completion", required: 2, second: { required: 4 } }];
  expect(others(undefined)).toBe("two");
  expect(others(gateRules, ["assemble"])).toBe("three");
  expect(others(gateRules)).toBe("four");
  const start = { gateRules, practiceAvailable: true };
  for (const page of [renderIntro({ creating: true, canAdd: true, rules: gateRules } as Parameters<typeof renderIntro>[0]), approverChoiceHtml(start),
    String(needs({ ais: [], people: [], workspace: { start } } as never))]) expect(page).toContain("four other people");
});
