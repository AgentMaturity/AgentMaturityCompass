import { expect, test } from "vitest";
import "../../../src/workspace.js";
import { answerGaps } from "../../../src/a4/spec/assemble.js";
import { catalogTerms } from "../../../src/a4/spec/adapt.js";
import { answerGaps as liveGaps } from "../../../src/a4/spec/activate.js";
import { renderPart } from "../../../src/console/assets/make/partView.js";
import { partQuestions, partAnswers, problem, liveRoute, partValues, papers } from "../../../src/console/assets/make/partQuestions.js";

const setup = { stage: "assemble", job: { goals: ["Read. Reply."] }, options: { choices: { assemble: { path: ["native", "other"] } } },
  scope: { ready: true, tools: [{ name: "fs.write" }, { name: "fs.read", actionClass: "READ_ONLY", paths: ["reports"] }] },
  providers: [{ id: "openai", credential: { configured: true }, models: [{ id: "sample", name: "Sample" }] }],
  values: { capabilities: ["Reply."], autonomy: "act_with_approval", tools: ["fs.read"], providers: "openai:sample", path: "native", workflow: "private" },
  seen: ["capabilities", "autonomy", "tools", "providers"], saved: {} };

test("Setup shows job sentences, signed tools in reading order and saves only the visible choices", () => {
  const questions = partQuestions(setup);
  expect(questions.map(q => q.id)).toEqual(setup.seen);
  expect(questions[0]?.choices.map(c => c.value)).toEqual(["Read.", "Reply."]);
  expect(questions[2]?.choices[0]).toMatchObject({ value: "fs.read", detail: expect.stringContaining("reports") });
  expect(questions[3]?.choices.map(c => c.value)).toEqual(["openai:sample", "stub"]);
  const sent = partAnswers(setup);
  expect(Object.fromEntries(sent.map(a => [a.questionId, a.value]))).toEqual({
    capabilities: ["Reply."], autonomy: "act_with_approval", tools: ["fs.read"], providers: "openai:sample", path: "native"
  });
  expect(answerGaps(sent as never, new Map())).toMatchObject({ missing: [], invalid: [] });
  expect(partAnswers({ ...setup, seen: ["providers"] })).toEqual([{ questionId: "providers", value: "openai:sample" }]);
});

const facts = ["jurisdictions", "primaryStation", "domains", "roles", "entityTypes", "riskClass", "dataClasses"];
const rules = { stage: "adapt", job: { audience: ["The desk"], stations: ["health"] }, options: { catalogTerms: catalogTerms() },
  languages: ["fr"], readiness: { items: [{ id: "plan_no_missing_facts", reasonCodes: facts.map(f => "ANSWER_NEEDED:" + f) }] },
  values: { audiences: ["The desk"], languages: ["fr"], useCases: ["reconciliation"], roles: ["deployer"] }, saved: {}, seen: ["roles"] };

test("Rules uses the server vocabulary, asks only for named facts and preserves lists", () => {
  const qs = partQuestions(rules);
  expect(qs.map(q => q.id)).toEqual(["audiences", "languages", "useCases", ...facts]);
  expect(qs[1]?.choices.map(c => c.label)).toEqual(["French", "English"]);
  expect(qs[2]?.choices.slice(4, 6).map(c => c.value)).toEqual(["payment_proposal", "reconciliation"]);
  expect(qs[2]?.choices.at(-1)?.value).toBe("none");
  expect(partQuestions({ ...rules, ask: ["roles", "fake"] }).map(q => q.id)).toEqual(["roles"]);
  expect(partQuestions({ ...rules, readiness: {} })).toHaveLength(3);
  expect(partAnswers(rules)).toEqual([{ questionId: "roles", value: ["deployer"] }]);
  expect(papers(rules).roles).toBe("We use it");
  expect(partValues([{ questionId: "languages", value: "fr\nen" }])).toEqual({ languages: ["fr", "en"] });
});

const live = { stage: "activate", setup: { providers: "openai:sample" }, values: { target: "compose", destinationRef: "amc.example.internal:443",
  modelAllowlist: ["sample"], stagingRoutes: ["/openai"], productionRoutes: ["/openai"], leaseScopes: ["gateway:llm"],
  budgetRequestsPerMinute: "30", budgetTokensPerMinute: "60000" }, saved: {}, seen: ["target", "destinationRef", "modelAllowlist", "leaseScopes", "budgetRequestsPerMinute"] };

test("Go live shows both routes and both limits and sends all eight server answers", () => {
  const qs = partQuestions(live);
  expect(qs.map(q => q.id)).toEqual(live.seen);
  expect(liveRoute("openai:sample")).toBe("/openai");
  expect(liveRoute("stub")).toBe("");
  expect(liveRoute("xai:sample")).toBe("/grok");
  for (const destinationRef of ["https://host", "host/path", "name@host", "host:65536"]) {
    expect(problem(live, "destinationRef", { destinationRef })).toContain("host");
  }
  const sent = partAnswers(live);
  expect(Object.fromEntries(sent.map(a => [a.questionId, a.value]))).toEqual(live.values);
  expect(liveGaps(sent as never, new Map())).toMatchObject({ missing: [], invalid: [] });
  expect(partAnswers({ ...live, saved: partValues(sent) })).toEqual([]);
});

test("tool limits and dependencies are in words and restricted to the signed list", () => {
  const state = { ...setup, scope: { ready: true, tools: [{ name: "job_start" }, { name: "bash" }] } };
  expect(partQuestions(setup)[2]?.choices[0]?.detail).toContain("Read only");
  expect(problem(state, "tools", { tools: ["job_start"] })).toContain("Run a command");
  expect(problem(state, "tools", { tools: ["job_start", "bash"] })).toBe("");
  expect(problem(state, "tools", { tools: ["missing"] })).toContain("current list");
  expect(problem(state, "tools", { tools: [] })).not.toBe("");
});

test("the folder renders a saved choice and escapes a long name, even with many suggestions", () => {
  const name = "<b>Agent</b>" + "a".repeat(300);
  const goals = Array.from({ length: 100 }, (_, i) => "Task " + i);
  const state = { ...setup, part: "setup", name, job: { goals }, plan: "./a4Project?project=test&stage=assemble",
    project: { agentId: "test" }, owner: true, mayChange: true, history: [], saved: setup.values };
  const show = (patch: object) => String(renderPart({ ...state, ...patch }));
  const page = show({ current: "capabilities", edits: { capabilities: { capabilities: ["Reply."], text: "" } } });
  expect(page).toContain("Task 99");
  expect(page).toContain('data-val="Reply." aria-pressed="true"');
  expect(page).toContain("&lt;b&gt;Agent&lt;/b&gt;");
  expect(page.match(/<h1>/g)).toHaveLength(1);
  expect(page).not.toMatch(/undefined|NaN|\[object Object\]/);
  expect(show({})).toContain("Do you want to change one?");
  const blocked = show({ scope: null, current: "tools", edits: { tools: { tools: [] } } });
  expect(blocked).toContain("AMC could not read the tool list.");
  expect(blocked).toContain("Open Rules");
  expect(blocked).not.toContain('data-act="next"');
  const none = show({ providers: [], current: "providers", edits: { providers: { providers: "" } } });
  expect(none).toContain("No AI is connected yet.");
  expect(none).toContain('href="./connect"');
});

test("custom numbers and both routes are checked before writing", () => {
  expect(problem(live, "budgetRequestsPerMinute", live.values)).toBe("");
  expect(problem(live, "budgetRequestsPerMinute", { ...live.values, budgetTokensPerMinute: "10.5" })).toContain("whole numbers");
  expect(problem(live, "modelAllowlist", { ...live.values, productionRoutes: [] })).toContain("route");
});

test("Setup selects the usual chat AI first and leaves the custom model field closed", () => {
  const start = { ais: [{ provider: "ollama", model: "mine" }, { provider: "openai", model: "sample" }] };
  const state = { ...setup, start, providers: [...setup.providers, { id: "ollama", local: true }], part: "setup", name: "Reader",
    project: { agentId: "reader" }, owner: true, mayChange: true, history: [], current: "providers" };
  const ai = partQuestions(state).find(q => q.id === "providers")!;
  expect(ai).toMatchObject({ initial: "ollama:mine" });
  expect(ai.choices.map(c => c.value)).toEqual(["ollama:mine", "openai:sample", "ollama:", "stub"]);
  const show = (providers: string) => String(renderPart({ ...state, edits: { providers: { providers } } }));
  expect(show("ollama:mine")).toContain('data-val="ollama:mine" aria-pressed="true"');
  expect(show("ollama:mine")).not.toContain("Model name");
  expect(show("ollama:custom")).toContain('data-val="ollama:" aria-pressed="true"');
  expect(show("ollama:custom")).toContain('value="custom"');
});
