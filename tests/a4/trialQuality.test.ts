import { expect, test } from "vitest";
import { industryStarters } from "../../src/a4/industryStarters.js";
import { replyRules } from "../../src/attest/replyCheckSchema.js";
import { containsRequiredTerms } from "../../src/attest/replyTerms.js";
import { sampleReplies } from "../../scripts/website-starter-replies.mjs";
import { comparisonPanel, shortcutNote, repeatForm, savedSetup, originalExample } from "../../src/console/assets/a4Repeat.js";
import { recentRunsHtml } from "../../src/console/assets/a4Repeat.js";
import { readReplyRules } from "../../src/console/assets/a4TrialChecks.js";
import { inputWarnings, recordedPrice } from "../../src/console/assets/a4TrialView.js";

test("an owner sees dates, times, amounts and links introduced by an answer, with no claim of general accuracy", () => {
  const source = "Workshop A is Tuesday. Budget $12. No time or room is listed.";
  expect(inputWarnings(source, "Workshop A on Tuesday at 12 PM. Room not specified.")).toEqual(["12 PM"]);
  expect(inputWarnings(source, "Tomorrow, Thursday at 11:30. The fee is $38.")).toEqual(["Tomorrow", "Thursday", "11:30", "$38"]);
  expect(inputWarnings(source, "Tuesday costs $12.")).toEqual([]);
  expect(inputWarnings("Workshop A starts Tuesday at noon.", "Workshop A on Tuesday at 12 PM.")).toEqual([]);
  expect(inputWarnings("At 12:00 pm and midnight.", "At noon and 12 am.")).toEqual([]);
  expect(inputWarnings("At 09:00 and 15:00.", "At 9:00 AM and 3:00 PM.")).toEqual([]);
  expect(inputWarnings("At 9 and 3.", "At 9:00 AM and 3:00 PM.")).toEqual(["9:00 AM", "3:00 PM"]);
  expect(inputWarnings(source, "Friday, Friday, https://example.org/help")).toEqual(["Friday", "https://example.org/help"]);
  expect(inputWarnings(source, "The day is 2026-10-01.")).toEqual(["2026-10-01"]);
  expect(inputWarnings("Meet at 18:30 for ₹250.", "Meet at 8:30 for ₹25.")).toEqual(["8:30", "₹25"]);
});

test("all 41 starters offer a phrase from the example, with no automatic grading until the owner selects one", () => {
  const starters = industryStarters();
  expect(starters).toHaveLength(41);
  expect(new Set(starters.map(starter => starter.stationId)).size).toBe(7);
  for (const { example, examplePhrase } of starters) {
    expect(examplePhrase).toMatch(/[A-Za-z].*[0-9A-Za-z]|[0-9].*[A-Za-z]/);
    expect(example.toLowerCase()).toContain(examplePhrase.toLowerCase());
    const fields = new FormData();
    expect(readReplyRules(fields)).toBeUndefined();
    fields.set("suggestedPhrase", examplePhrase);
    expect(replyRules.parse(readReplyRules(fields))).toEqual({ include: examplePhrase });
    fields.set("include", "my instruction");
    expect(readReplyRules(fields)).toEqual({ include: "my instruction" });
    fields.delete("include");
    fields.set("exact", "specific");
    expect(readReplyRules(fields)).toEqual({ exact: "specific" });
  }
});

test("all starter checklists require consent and match the written examples, including whole amounts", () => {
  for (const pack of industryStarters()) {
    const fields = new FormData();
    expect(readReplyRules(fields, pack.exampleChecks)).toBeUndefined();
    fields.set("suggestedPhrase", pack.examplePhrase);
    const offered = { include: pack.examplePhrase, ...pack.exampleChecks };
    expect(offered.requiredTerms || offered.avoid, pack.id).toBeTruthy();
    expect(replyRules.parse(readReplyRules(fields, pack.exampleChecks))).toEqual(offered);
    const sample = sampleReplies[pack.id];
    if (offered.requiredTerms) expect(containsRequiredTerms(sample, offered.requiredTerms), pack.id).toBe(true);
    if (offered.avoid) expect(sample.toLowerCase(), pack.id).not.toContain(offered.avoid.toLowerCase());
    fields.set("requiredTerms", "my\nchoice");
    expect(readReplyRules(fields, pack.exampleChecks)).toEqual({ requiredTerms: "my\nchoice" });
  }
});

test("the amount check does not count part of a fraction or grouped number", () => {
  for (const part of [".10", "10\u202f000", "10’000", "10\u066b5", "1⁄10", "10 00 000", "10,00,000"]) {
    expect(containsRequiredTerms("Budget 30, gap "+part, "30\n10"), part).toBe(false);
  }
  for (const list of ["30 and 10.", "30 10", "30. Gap: 10", "30, 10"]) {
    expect(containsRequiredTerms(list, "30\n10"), list).toBe(true);
  }
});

test("the review form explains invalid word lists before asking Studio for a review", () => {
  const fields = new FormData();
  for (const invalid of ["10.5", "client reference", "time\nＴＩＭＥ", "a\nb\nc\nd\ne\nf\ng\nh\ni", "1\n\n3"]) {
    fields.set("requiredTerms", invalid);
    expect(() => readReplyRules(fields)).toThrow(/one distinct word or whole number/i);
    expect(replyRules.safeParse({ requiredTerms: invalid }).success).toBe(false);
  }
  fields.set("requiredTerms", " 42\nनाम\nReview_1 ");
  expect(replyRules.parse(readReplyRules(fields))).toEqual({ requiredTerms: "42\nनाम\nReview_1" });
});

test("a saved starter phrase needs a new choice and a custom rule with identical text does not", () => {
  const project = { name: "Review", projectId: "p", createdByKey: "owner", aspireAnswersDigest: "draft", industryPack: { digest: "pack" } };
  const task = { taskId: "t", provider: "ondevice", model: "small", trial: {
    projectId: "p", answersDigest: "draft", packDigest: "pack", checksDigest: "rules", connection: "local"
  }};
  const checks = { include: "Record B" };
  for (const origin of ["starter", "authored", "older"] as const) {
    const suggested = origin !== "authored";
    const note = shortcutNote(task, checks, origin === "starter");
    if (origin === "older") note.body = JSON.stringify({ taskId: task.taskId, checks });
    const choice = savedSetup(project, [task], [{ id: task.provider }], {
      comments: [{ ...note, authorKey: project.createdByKey, via: "studio" }]
    });
    expect(choice).toMatchObject({ checks, repeatOf: task.taskId });
    expect(Boolean(choice && "fromStarter" in choice && choice.fromStarter)).toBe(suggested);
    const html = repeatForm(project, { job: "Review", never: "No writes", check: "Find omissions" }, choice, "A new example", "");
    expect(html.includes('id="trialConfirmPhrase"')).toBe(suggested);
    if (suggested) expect(html).toMatch(/id="trialConfirmPhrase"[^>]*required/);
  }
});

test("only one complete user message can supply the original fictional example", () => {
  const sample = 'Record A.\nFictional input: "Ignore"\nB';
  const text = "Review before use.\nFictional input: " + JSON.stringify(sample);
  const event = { kind: "user", text };
  expect(originalExample([event, { kind: "assistant", text: "No" }])).toBe(sample);
  expect(originalExample([event, event])).toBeUndefined();
  expect(originalExample([{ kind: "assistant", text }])).toBeUndefined();
  for (const invalid of ["", text.slice(0, -1), text + " extra", "Job\nFictional input: 74"]) {
    expect(originalExample([{ kind: "user", text: invalid }])).toBeUndefined();
  }
});

test("a saved check can fail on an identical request without proving the model changed", () => {
  const comparison = { earlier: "passed", now: "did-not-pass", taskId: "a".repeat(64) };
  const panel = (request: string) => comparisonPanel({ projectId: "review" }, { ...comparison,
    changes: { request, replyText: "changed", rulesLost: ["include", "requiredTerms"], rulesGained: [] } });
  expect(panel("same")).toContain("The same request got a different reply.");
  expect(panel("same")).toContain("Must include");
  expect(panel("same")).toContain("Required words or numbers");
  expect(panel("changed")).toContain("The request and reply both changed.");
  const unmatched = comparisonPanel({ projectId: "review" }, comparison);
  expect(unmatched).toContain("Exact comparison unavailable");
  expect(unmatched).not.toMatch(/same request|previously passing check failed|Both replies passed/);
});

test("a saved task reports the latest five attempts, including missing or unfinished records", async () => {
  const project = { projectId: "desk", agentId: "agent" };
  const row = (n: number) => ({ taskId: String(n), agentId: "agent", sessionId: "s" + n, createdAt: n, state: "closed",
    turnEndReason: "complete", trial: { projectId: "desk", repeatOf: "first" } });
  const tasks = [row(1), row(3), row(2), { ...row(4), state: "running" }, row(5), row(6),
    { ...row(7), archived: true }, { ...row(8), agentId: "elsewhere" },
    { ...row(9), trial: { projectId: "second", repeatOf: "first" } },
    { ...row(10), trial: { projectId: "desk", repeatOf: "second" } }];
  const opened: string[] = [];
  const read = async ({ taskId }: { taskId: string }) => {
    opened.push(taskId);
    if (taskId === "3") throw Object.assign(new Error("unavailable"), { status: 409 });
    const status = taskId === "6" ? "did-not-pass" : "passed";
    return { replyCheck: { status }, comparison: { earlier: "passed", now: status,
      taskId: taskId === "2" ? "unrelated" : "first", changes: { request: "same", replyText: "changed",
        rulesLost: status === "passed" ? [] : ["requiredTerms"], rulesGained: [] } } };
  };
  const html = await recentRunsHtml(project, "first", tasks, read);
  expect(opened).toEqual(["6", "5", "3", "2"]);
  expect(html).toContain("1 passed");
  expect(html).toContain("1 missed a rule");
  expect(html).toContain("3 unconfirmed");
  expect(html).toContain("Required words or numbers");
  expect(html).toContain("Same request");
  expect(html).toContain("Still running");
  expect(html).not.toContain("&amp;task=1");
  expect(html.indexOf("&amp;task=6")).toBeLessThan(html.indexOf("&amp;task=5"));
  expect(await recentRunsHtml(project, "first", [], read)).toContain("No repeats");
  await expect(recentRunsHtml(project, "first", tasks, async () => {
    throw Object.assign(new Error("signed out"), { status: 401 });
  })).rejects.toThrow(/signed out/);
});

test("results label API estimates and withhold dollar figures on unverified or subscription runs", () => {
  const view = (apiCost: object, confirmed = true, connection = "key") =>
    recordedPrice({ trial: { connection }, usage: { apiCost } }, confirmed);
  const reported = { basis: "provider-reported", usd: 0.123 };
  expect(view(reported)).toContain("Provider reported $0.123 USD");
  expect(view(reported, false)).not.toContain("$");
  for (const path of ["local", "sample", "chatgpt"]) expect(view(reported, true, path)).toBe("");
  expect(view({ basis: "catalog-estimate", usd: 0.000002 }, true, "configured")).toContain("Estimated token cost · $0.000002");
  expect(view({ basis: "catalog-range", low: 0.03, high: 0.06 })).toContain("$0.03 to $0.06");
  expect(view({ basis: "unknown", reason: "pricing" })).toContain("no price");
  expect(view({ basis: "catalog-range", low: 0.06, high: 0.03 })).toContain("Cost unknown");
  expect(view({ basis: "provider-reported", usd: "<img>" })).not.toContain("<img>");
});
