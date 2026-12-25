/** Which AI works best for a person: only their own chats and choices, only from records that check out, and no winner. */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { best } from "../src/console/assets/connections/aiMore.js";
import { aiReport, recordTaken, takenAnswers } from "../src/llm/aiReport.js";
import { foldUsageReport, readVerifiedNativeRows, renderUsageReport } from "../src/observability/usageReport.js";
import { browserChat, chatNumber, chatProject, PERSON } from "./helpers/aboutYouChat.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";

const OTHER = "9b2f4c1e-0a55-4d0e-8a77-2f6f6f0f9a10", ME = `session:LOCAL_USER:${PERSON}`, SOMEBODY = `session:LOCAL_USER:${OTHER}`;
let project = "", home = "";
beforeEach(() => {
  clearAgentMarkersForTest();
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "ai-report-fixture");
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-ais-home-")));
  vi.stubEnv("AMC_HOME", home);
  project = chatProject();
});
afterEach(() => { vi.unstubAllEnvs(); for (const dir of [project, home]) rmSync(dir, { recursive: true, force: true }); });

const chat = (provider: "openai" | "gemini", model: string, person = PERSON) => chatNumber(project, `session-${Math.random()}`, person, { provider, model });
const pair = () => ({ took: chat("openai", "m-1"), left: chat("gemini", "m-2") });
const log = () => join(project, ".amc", "studio", "audit", "human.log");

describe("which answer the person took", () => {
  test("counts for both AIs, the same two answers once, and only for this person", () => {
    const first = pair();
    recordTaken(project, ME, "me", { took: first.left, left: first.took });
    recordTaken(project, ME, "me", first); // the last choice counts
    recordTaken(project, ME, "me", pair());
    recordTaken(project, SOMEBODY, "somebody", { took: chat("gemini", "m-2", OTHER), left: chat("openai", "m-1", OTHER) });
    expect(Object.fromEntries(takenAnswers(project, { principal: ME })!)).toEqual({ "openai/m-1": { asked: 2, taken: 2 }, "gemini/m-2": { asked: 2, taken: 0 } });
    expect(takenAnswers(project)!.get("gemini/m-2")).toEqual({ asked: 3, taken: 1 });
    expect(takenAnswers(project, { until: 1 })!.size).toBe(0);
  });

  test("a chat of somebody else, one chat twice and a chat without an answer are refused, and nothing is signed", () => {
    const { took, left } = pair();
    for (const [input, code] of [[{ took, left: chat("gemini", "m-2", OTHER) }, "CHAT_NOT_FOUND"], [{ took, left: "../../x" }, "CHAT_NOT_FOUND"],
      [{ took, left: took }, "NO_TWO_ANSWERS"], [{ took: chatNumber(project, null, PERSON, { model: "m-1" }), left }, "NO_TWO_ANSWERS"]] as const)
      expect(() => recordTaken(project, ME, "me", input)).toThrow(expect.objectContaining({ code }));
    expect(takenAnswers(project)!.size).toBe(0);
  });

  test("a changed list gives no number at all", () => {
    recordTaken(project, ME, "me", pair());
    writeFileSync(log(), readFileSync(log(), "utf8").replaceAll("m-1", "m-9"));
    expect(takenAnswers(project)).toBeNull();
    expect(aiReport(project, ME).takenKnown).toBe(false);
  });
});

test("the numbers come only from the chats of this person", async () => {
  const [mine, theirs] = [await browserChat(project, home), await browserChat(project, home)];
  await mine.say("hello"); await mine.say("again"); await theirs.say("hello");
  await mine.close(); await theirs.close();
  const id = chatNumber(project, mine.sessionId, PERSON, { model: "amc-stub-1" });
  chatNumber(project, theirs.sessionId, OTHER, { model: "amc-stub-1" });
  expect(aiReport(project, ME)).toMatchObject({ takenKnown: true, ais: [{ provider: "stub", model: "amc-stub-1", answers: 2, noAnswer: 0, asked: 0, taken: 0, chats: [{ chat: id }] }] });
  expect(aiReport(project, SOMEBODY).ais).toMatchObject([{ answers: 1 }]);
  expect(aiReport(project, "session:LOCAL_USER:nobody").ais).toEqual([]);

  const { rows, verification } = readVerifiedNativeRows(project);
  const text = (taken?: Parameters<typeof renderUsageReport>[1]) => renderUsageReport(foldUsageReport(rows, { since: 0, until: Date.now(), by: "model" }, verification), taken);
  const of = (asked: number) => new Map([["stub/amc-stub-1", { asked, taken: 3 }]]);
  expect(text()).not.toContain("two AIs");
  expect(text(of(4))).toContain("taken when two AIs answered: Too few to say");
  expect(text(of(5))).toContain("taken when two AIs answered: 3 of 5");
  expect(text(null)).toContain("AMC cannot check the record of it");
});

test("the table names no winner and says when there is too little to say", () => {
  const one = { provider: "openai", model: "m-1", answers: 7, noAnswer: 1, waitMs: 2400, usd: 0.5, estimate: true, unknownRequests: 0, chats: [{ chat: "a".repeat(64), at: 0 }], asked: 4, taken: 4 };
  const draw = (more: object, takenKnown = true) => String(best({ now: 0, best: { takenKnown, ais: [{ ...one, ...more }] } }));
  expect(draw({})).toMatch(/<td>7<\/td><td>1<\/td><td>2 seconds<\/td><td>About \$0\.50<\/td><td>Too few to say<\/td>/);
  expect(draw({})).toContain(`href="./chat?chat=${"a".repeat(64)}"`);
  expect(draw({ asked: 5 })).toContain("4 of 5 times");
  expect(draw({ asked: 5 }, false)).toContain("AMC cannot check it");
  expect(draw({ provider: "stub" })).toContain("No answers yet.");
  expect(draw({})).toContain("They do not say which AI is better for others.");
});
