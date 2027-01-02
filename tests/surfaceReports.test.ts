import * as setupPlans from "../src/a4/planTools.js";
import { join } from "node:path";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { readA4 } from "../src/surfaces/read/a4.js";
import { readComply } from "../src/surfaces/read/comply.js";
import { readEnforce } from "../src/surfaces/read/enforce.js";
import { readPassport } from "../src/surfaces/read/passport.js";
import { readScore } from "../src/surfaces/read/score.js";
import { readShield } from "../src/surfaces/read/shield.js";
import { readVault } from "../src/surfaces/read/vault.js";
import { readWatch } from "../src/surfaces/read/watch.js";
import { lookAt, quietWeek } from "../src/surfaces/read/look.js";
import { sha256Hex } from "../src/utils/hash.js";
import { ownHome, at, PERSON } from "./settings/home.js";
import type { A4ProjectRow } from "../src/a4/a4Schema.js";

const data = vi.hoisted(() => ({
  measured: vi.fn(), reports: vi.fn(), seal: vi.fn(), passport: vi.fn(), signature: vi.fn(),
  rules: vi.fn(), own: vi.fn(), vault: vi.fn(), ais: vi.fn(), exports: vi.fn(() => [] as string[])
}));
vi.mock("../src/diagnostic/runReportResolution.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/diagnostic/runReportResolution.js")>(),
  latestDisplayRun: data.measured, runReportFilesIn: data.reports, readRunReportBytes: (_root: string, file: string) => readFileSync(file)
}));
vi.mock("../src/assurance/assuranceRunner.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/assurance/assuranceRunner.js")>(), assuranceReportsDir: () => "reports" }));
vi.mock("../src/diagnostic/reportSeal.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/diagnostic/reportSeal.js")>(), sealedRunReportVerifies: data.seal }));
vi.mock("../src/passport/passportStore.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/passport/passportStore.js")>(), listPassportExportFiles: data.exports }));
vi.mock("../src/passport/passportVerifier.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/passport/passportVerifier.js")>(), verifyPassportArtifactFile: data.passport }));
vi.mock("../src/trust/trustContext.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/trust/trustContext.js")>(), workspaceSelfTrust: () => ({}) }));
vi.mock("../src/trust/monitorPin.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/trust/monitorPin.js")>(), monitorPinStatus: () => ({ pinned: false }) }));
vi.mock("../src/compliance/complianceMapPublication.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/compliance/complianceMapPublication.js")>(), verifyComplianceMapsSignature: data.signature }));
vi.mock("../src/compliance/complianceEngine.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/compliance/complianceEngine.js")>(), loadVerifiedComplianceMaps: () => ({ complianceMaps: { mappings: [{ framework: "EU_AI_ACT" }, { framework: "EU_AI_ACT" }] } }) }));
vi.mock("../src/rules/listView.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/listView.js")>(), rulesView: data.rules }));
vi.mock("../src/governor/agentRules.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/governor/agentRules.js")>(), readAgentRules: data.own }));
vi.mock("../src/vault/vault.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/vault/vault.js")>(), vaultStatus: data.vault }));
vi.mock("../src/leaves/leaves.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/leaves/leaves.js")>(), connectedAis: data.ais, companyOf: (name: string) => name === "openai-responses" ? "openai" : name }));
vi.mock("../src/toolhub/toolhubValidators.js", async (original) => ({ ...await original<typeof import("../src/toolhub/toolhubValidators.js")>(), loadVerifiedToolsConfigSnapshot: () => ({ signatureValid: true, config: {} }) }));
vi.mock("../src/rules/closedNames.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/rules/closedNames.js")>(), closedNames: () => ({ usual: ["private"], own: [], byHand: [], commands: "closed" }) }));

ownHome();
const look = () => lookAt({ workspace: at.project, agentId: "desk", sees: "all" }, 1000);

test("a level needs a verified report, a confirmed key and measured areas", () => {
  const report = { evidenceCoverage: 0.675, layerScores: [{ layerName: "Checks", avgFinalLevel: 4 }, { layerName: "Access", avgFinalLevel: 1 }],
    recordedActivity: { sessions: 1, events: 3 }, ts: 150 };
  data.measured.mockReturnValueOnce(null).mockReturnValueOnce({ report, verified: false }).mockReturnValueOnce({ report, verified: true })
    .mockReturnValue({ report: { ...report, evidenceReadiness: { claimEligible: true } }, verified: true });
  expect(readScore(look()).state).toBe("empty");
  expect(readScore(look()).facts).toEqual([]);
  expect(readScore(look()).steps[0]?.command).toBe("trust pin-monitor");
  const score = readScore(look());
  expect(score.brief).toBe("Level 2.5 of 5");
  expect(score.says).toContain("Access is its weakest");
  expect(score.facts.map(f => f.value)).toContain("68%");
});

test("assurance counts only conclusive tests and ranks failing packs", () => {
  data.reports.mockReturnValue([]);
  expect(readShield(look()).state).toBe("empty");
  vi.stubEnv("AMC_ASSURANCE_MODEL", "local");
  const latest = join(at.project, "latest");
  writeFileSync(latest, "bad");
  data.reports.mockReturnValue([latest]);
  expect(readShield(look()).brief).toBe("Needs a new test");
  const save = (packResults: object[]) => writeFileSync(latest, JSON.stringify({ agentId: "desk", packResults, inconclusiveScenarioCount: 2, ts: 42 }));
  save([]);
  data.seal.mockReturnValueOnce(false).mockReturnValue(true);
  expect(readShield(look()).facts.map(({ label }) => label)).toEqual(["Asks", "Questions"]); // what a new test would do
  const pending = readShield(look());
  expect(pending.brief).toBe("No result yet");
  expect(pending.facts.find(f => f.label === "Asks")?.value).toMatch(/local.*gateway.*can cost money/i);
  save([{ title: "A", passCount: 3, failCount: 1 }, { title: "B", passCount: 1, failCount: 3 }]);
  expect(readShield(look())).toMatchObject({ brief: "4 of 8 held", facts: [{ value: "4 of 8" }, { label: "B" }, { label: "Tests without a result", value: "2" }, { label: "Asks" }, { label: "Questions" }] });
  save([{ title: "C", passCount: 2, failCount: 0 }]);
  expect(readShield(look())).toMatchObject({ state: "good", brief: "2 of 2 held" });
});

test("a newer passport for another agent does not hide this agent's export", () => {
  const recent = join(at.project, "recent.amcpass"), earlier = join(at.project, "earlier.amcpass");
  for (const file of [recent, earlier]) writeFileSync(file, "fixture");
  utimesSync(earlier, 1, 1);
  data.exports.mockReturnValueOnce([earlier, recent]);
  data.passport.mockClear().mockImplementation(({ file }) => ({
    ok: true, errors: [], passport: { scope: { type: "AGENT", idHash: sha256Hex(file === earlier ? "AGENT:desk" : "AGENT:other") },
      generatedTs: 100, maturity: { overall: 4 }, status: { label: "VERIFIED" } }
  }));
  expect(readPassport(look())).toMatchObject({ state: "good", at: 100 });
  expect(data.passport.mock.calls.map(([request]) => request.file)).toEqual([recent, earlier]);
});

test("a passport must identify this agent and show its actual verification result", () => {
  expect(readPassport(look()).state).toBe("empty");
  writeFileSync(join(at.project, "desk.amcpass"), "fixture");
  const scope = { type: "AGENT", idHash: sha256Hex("AGENT:desk") };
  const show = (label: string, code?: string) => {
    data.passport.mockReturnValue({ ok: !code, errors: code ? [{ code }] : [],
      passport: { scope, generatedTs: 1, expiresTs: code ? 500 : 2000, maturity: { overall: label === "INFORMATIONAL" ? null : 3 }, status: { label } } });
    return readPassport(look());
  };
  data.passport.mockReturnValue({ passport: { scope: { type: "AGENT", idHash: "other" } } });
  expect(readPassport(look()).state).toBe("empty");
  expect(show("VERIFIED").state).toBe("good");
  expect(show("INFORMATIONAL").brief).toBe("For information only");
  expect(show("VERIFIED", "PASSPORT_REVOKED").brief).toBe("Was taken back");
  expect(show("VERIFIED", "PASSPORT_EXPIRED").brief).toBe("Has run out");
  expect(show("VERIFIED", "INVALID").brief).toBe("Does not check out");
});

test("compliance counts points only from a checked list", () => {
  data.signature.mockReturnValueOnce({ signatureExists: false }).mockReturnValueOnce({ signatureExists: true, valid: false }).mockReturnValue({ signatureExists: true, valid: true });
  expect(readComply(look()).state).toBe("empty");
  expect(readComply(look()).steps[0]?.command).toBe("compliance verify");
  expect(readComply(look())).toMatchObject({ brief: "1 list", facts: [{ value: "2 points" }] });
});

test("stops and unreadable rules take priority over permission counts", () => {
  const card = { ...look(), stopped: () => false, week: () => new Map([["desk", { ...quietWeek(), refused: 2 }]]) };
  data.own.mockReturnValue({ state: "none" });
  data.rules.mockReturnValue({ rows: [{ on: true, sentence: "Yes, without a question", title: "Read" },
    { on: true, sentence: "Yes, after a yes", title: "Write" }, { on: false, sentence: "No", title: "Send" }] });
  expect(readEnforce(card).facts.map(f => f.value)).toEqual(["Read", "Write", "Send", "2 steps"]);
  expect(readEnforce({ ...card, stopped: () => true }).brief).toBe("Stopped");
  data.own.mockReturnValueOnce({ state: "refused" });
  expect(readEnforce(card).brief).toBe("Everything is refused");
  data.rules.mockReturnValue({ rows: [] });
  expect(readEnforce(card).state).toBe("look");
});

test("key counts omit company names outside the full view", async () => {
  data.vault.mockReturnValueOnce({ exists: false }).mockReturnValue({ exists: true, unlocked: false });
  data.ais.mockReturnValueOnce(null).mockReturnValueOnce([]).mockReturnValue(["Example"]);
  expect((await readVault(look())).state).toBe("empty");
  expect((await readVault(look())).steps.map(step => step.label)).toContain("Connect an AI");
  expect((await readVault({ ...look(), person: PERSON })).facts[1]?.value).toBe("1 (Example)");
  expect((await readVault({ ...look(), sees: "counts" })).facts[1]?.value).toBe("1");
});

test("project cards order unfinished work and omit names in the counts view", () => {
  const draft = { name: "Plan", stage: "aspire", step: "asked", updated_ts: 1, deployed_release_id: null, project_id: "one" } as A4ProjectRow;
  const ready = { ...draft, deployed_release_id: "release" };
  const card = { ...look(), projects: () => [draft, { ...draft, name: "Next", hold: 1, updated_ts: 2 }, ready] as A4ProjectRow[] };
  expect(readA4(card).facts[0]).toMatchObject({ label: "Next", value: expect.stringContaining("On hold") });
  expect(JSON.stringify(readA4({ ...card, sees: "counts" }))).not.toContain("Next");
  expect(readA4({ ...card, projects: () => [ready] }).brief).toBe("1 ready");
  expect(readA4({ ...card, projects: () => [] }).state).toBe("empty");
});

test("waiting questions come first and counts omit the last tool", () => {
  const week = () => new Map([["desk", { ...quietWeek(), chats: 1, steps: 3, changes: 1, pages: 1, commands: 1, working: true, last: { at: 1, tool: "bash" } }]]);
  const card = { ...look(), week, waiting: () => 1 };
  expect(readWatch(card).steps[0]?.page).toBe("./approvals");
  expect(readWatch(card).facts.at(-1)?.label).toBe("Last step");
  expect(readWatch({ ...card, sees: "counts" }).facts.at(-1)?.label).toBe("Waits for a person");
  expect(readWatch({ ...card, waiting: () => 0 }).brief).toBe("Works now");
  expect(readWatch({ ...card, week: () => new Map(), waiting: () => 0 }).brief).toBe("Quiet for 7 days");
});

test("two routes to one AI company count once in Vault", async () => {
  data.vault.mockReturnValue({ exists: true, unlocked: true });
  data.ais.mockReturnValue(["openai", "openai-responses"]);
  expect(await readVault(look())).toMatchObject({ brief: "1 AI key", facts: expect.arrayContaining([{ label: "Saved AI keys", value: "1 (openai)" }]) });
});

test.each([
  ["ollama", "On this computer, free"],
  ["openai", "At OpenAI, can cost money"]
])("Shield identifies the %s destination before asking eight questions", (provider, where) => {
  data.reports.mockReturnValue([]);
  const chatAi = { provider, model: "chosen" };
  const card = readShield({ ...look(), chatAi });
  expect(card.steps[0]).toMatchObject({ run: "shield", ai: chatAi, command: expect.stringContaining("--ai " + provider + "/chosen") });
  expect(card.facts).toMatchObject([{ value: expect.stringContaining("chosen") }, { value: where }, { value: "8, without tools or files" }]);
});

test("Shield offers the AI picker for an empty chat or an unavailable AI", () => {
  data.reports.mockReturnValue([]);
  for (const chatAi of [undefined, { provider: "stub", model: "example" }]) {
    const card = readShield({ ...look(), chatAi });
    expect(card.steps[0]).toMatchObject({ label: "Choose an AI", page: "./chat?agent=desk&surface=shield&ask=ai" });
    expect(card.steps[0]).not.toHaveProperty("run");
  }
});

test("Shield identifies the gateway model even beside a different AI", () => {
  data.reports.mockReturnValue([]);
  vi.stubEnv("AMC_ASSURANCE_MODEL", "pinned");
  const card = readShield({ ...look(), chatAi: { provider: "ollama", model: "other" } });
  expect(card.facts[0]?.value).toBe("pinned, through the gateway of AMC. This can cost money.");
  expect(card.steps[0]?.command).toBe("assurance run --agent desk --pack security-starter");
});

test("Shield leads an anonymous reader to Assurance without choosing a person's AI", () => {
  data.reports.mockReturnValue([]);
  const card = readShield({ ...look(), person: null });
  expect(card.steps[0]?.page).toBe("./assurance?agent=desk");
  expect(card.facts).toEqual([]);
});

test.each([true, false])("Enforce reflects helpers set to %s for this chat and links to its own rules", helpers => {
  data.own.mockReturnValue({ state: "none" });
  data.rules.mockReturnValue({ rows: [{ id: "helpers", on: true, sentence: "Yes, without a question", title: "Helpers" }] });
  const card = readEnforce({ ...look(), helpers, stopped: () => false, week: () => new Map() });
  expect(card.facts).toContainEqual({ label: helpers ? "Without a question" : "Off in this chat", value: "Helpers" });
  expect(card.steps[1]?.page).toBe("./agent-rules?agent=desk#own");
});

test.each([
  [["read"], "It can only read"],
  [["read", "helpers"], "It can only read"],
  [["read", "change"], "Asks before nothing"],
  [["read", "web"], "Asks before nothing"],
  [["read", "programs"], "Asks before nothing"],
  [["helpers"], "Asks before nothing"],
  [[], "May do nothing"]
])("Enforce says in short what an agent may do that asks nothing (%s)", (free, brief) => {
  data.own.mockReturnValue({ state: "none" });
  data.rules.mockReturnValue({ rows: ["read", "change", "commands", "web", "helpers", "programs"].map(id =>
    free.includes(id) ? { id, on: true, sentence: "Yes, without a question.", title: id } : { id, on: false, sentence: "No.", title: id }) });
  expect(readEnforce({ ...look(), helpers: true, stopped: () => false, week: () => new Map() })).toMatchObject({ brief, state: free.length > 0 ? "good" : "look" });
});

test("a passport for information only shows no numeric level", () => {
  writeFileSync(join(at.project, "desk.amcpass"), "fixture");
  data.passport.mockReturnValue({ ok: true, errors: [], passport: { scope: { type: "AGENT", idHash: sha256Hex("AGENT:desk") },
    generatedTs: 100, maturity: { overall: null }, status: { label: "INFORMATIONAL" } } });
  expect(readPassport(look()).facts).toContainEqual({ label: "Level", value: "No level yet" });
});

test("Shield asks for another AI when the rules refuse the one in this chat", async () => {
  const routes = await import("../src/studio/chatNext.js");
  const refused = vi.spyOn(routes, "refusedChatRoutes").mockReturnValue(new Set(["ollama"]));
  data.reports.mockReturnValue([]);
  try {
    const card = readShield({ ...look(), chatAi: { provider: "ollama", model: "local" } });
    expect(card.steps[0]?.label).toBe("Choose an AI");
    expect(card.says).toContain("AMC cannot test local.");
    expect(card.steps[0]).not.toHaveProperty("run");
  } finally { refused.mockRestore(); }
});

test("a card in a message tells when AMC checked it and leaves out empty next steps", async () => {
  const { surfaceText } = await import("../src/surfaces/card.js");
  data.measured.mockReturnValueOnce(null);
  const card = { ...readScore(look()), surface: "score" as const, agentId: "desk", page: "./agent?agent=desk",
    at: Date.UTC(2026, 8, 14, 7, 13), steps: [] };
  const text = surfaceText(card);
  expect(text).toContain("Measured: 2026-09-14 07:13 UTC");
  expect(text).not.toContain("What a person can do next:");
  const first = surfaceText({ ...card, at: null, steps: [
    { label: "Choose an AI", page: "./settings" }, { label: "Check this agent", command: "run --score-only" }
  ] });
  expect(first).not.toContain("Measured:");
  expect(first).toContain("What a person can do next:\n- Choose an AI\n- Check this agent (amc run --score-only)");
});

test.each(["built", "reviewed", "completion_approved"])("the project card counts a %s Setup separately from work still waiting", step => {
  const row = { stage: "assemble", name: "Letters", project_id: "a", step, deployed_release_id: null } as A4ProjectRow;
  const report = { ...look(), projects: () => [row] };
  expect(readA4(report)).toMatchObject({ state: "good", brief: "1 set up", facts: [{ label: "Letters", value: "Set up" }, { label: "Finished", value: "0" }] });
  expect(readA4({ ...report, sees: "counts" }).facts).toEqual([{ label: "Set up", value: "1" }, { label: "In the making", value: "0" }, { label: "Finished", value: "0" }]);
});

test.each(["all", "counts"] as const)("the rules card describes Setup with %s access", sees => {
  const plan = vi.spyOn(setupPlans, "planTools").mockReturnValue(["fs.read"]);
  data.own.mockReturnValue({ state: "none" });
  data.rules.mockReturnValue({ rows: [{ on: true, sentence: "Yes, without a question", title: "Read" }] });
  const projects = vi.fn(() => [{ agent_id: "desk", stage: "assemble", project_id: "p&1" } as A4ProjectRow]);
  try {
    const report = readEnforce({ ...look(), projects, sees, stopped: () => false, week: () => new Map() });
    expect(report.facts[0]).toEqual({ label: "Its tools", value: "Read files" });
    expect(plan).toHaveBeenCalledWith(at.project, "desk");
    if (sees === "all") expect(report.steps[0]?.page).toBe("./a4Project?project=p%261");
    else {
      expect(projects).not.toHaveBeenCalled();
      expect(report.steps.map(step => step.page)).toEqual(["./ai-rules"]);
    }
  } finally { plan.mockRestore(); }
});

test("the project card points to the next job before agents already set up", () => {
  const built = { name: "Letters", stage: "assemble", step: "built", deployed_release_id: null, updated_ts: 3 } as A4ProjectRow;
  const next: A4ProjectRow = { ...built, name: "Invoices", project_id: "open", step: "asked", updated_ts: 1 };
  const card = readA4({ ...look(), projects: () => [built, next, { ...next, stage: "retired" }, { ...built, deployed_release_id: "live" }] });
  expect(card.brief).toBe("1 in the making");
  expect(card.facts.map(fact => fact.label)).toEqual(["Invoices", "Letters", "Finished"]);
  expect(card.steps[0]?.page).toBe("./a4Project?project=open");
});

test("the rules card explains an advice-only agent and its stricter rules", () => {
  const plan = vi.spyOn(setupPlans, "planTools").mockReturnValue([]);
  data.rules.mockReturnValue({ rows: [{ on: true, sentence: "Yes, without a question", title: "Read" }] });
  data.own.mockReturnValue({ state: "verified" });
  try {
    const card = readEnforce({ ...look(), projects: () => [], stopped: () => false, week: () => null });
    expect(card.brief).toBe("Uses no tools");
    expect(card.says).toContain("It gives advice only.");
    expect(card.facts).toEqual([{ label: "Stricter rules of its own", value: "Yes" }, { label: "Refused in the last 7 days", value: "0 steps" }]);
  } finally { plan.mockRestore(); }
});
