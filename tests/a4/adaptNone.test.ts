import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { afterEach, expect, test } from "vitest";
import { contextPluginDraft, writeContextPlugin } from "../../src/a4/adaptContextPlugin.js";
import { agentContextPluginPath, readSignedAgentContextPlugin } from "../../src/prompt/agentContextPluginFile.js";
import { answerGaps, factList } from "../../src/a4/spec/adapt.js";
import { choiceField, answerSummary } from "../../src/console/assets/a4Choices.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { ADAPT_ANSWERS, ASSEMBLE_ANSWERS, Journey } from "./a4Journey.js";
import { aspireAnswers } from "./a4Harness.js";

const four = ["useCases", "dataClasses", "entityTypes", "domains"];
const invalid = (questionId: string, value: unknown) => answerGaps([{ questionId, value, source: "user", answeredAtRevision: 1, dependencyDigest: "0".repeat(64) }], new Map()).invalid;
test("only a single none declares a known empty list, on four questions", () => {
  expect(factList(["none"])).toEqual([]);
  for (const old of [[], "", null, "unknown", ["unknown"]]) expect(factList(old)).toBeNull();
  expect(factList(["reconciliation"])).toEqual(["reconciliation"]);
  for (const id of four) {
    expect(invalid(id, ["none"])).toEqual([]);
    for (const extra of ["none", "unknown", "reconciliation"]) expect(invalid(id, ["none", extra])).toEqual([id]);
  }
  for (const id of ["stations", "jurisdictions", "roles", "primaryStation", "riskClass"]) expect(invalid(id, ["none"])).toEqual([id]);
});

test("the optional form offers none only where the plan accepts it", () => {
  for (const id of [...four, "jurisdictions", "roles"]) {
    const q = { id, terms: ["one"] }, ctx = { stage: "adapt", questions: [q] }, answer = { questionId: id, value: ["none"] };
    expect(choiceField(ctx, q, null, id)?.includes("None of these")).toBe(four.includes(id));
    if (four.includes(id)) expect(answerSummary(ctx, answer)).toBe("None of these");
  }
});

afterEach(() => cleanupGovernanceFixtures());
test("a new assertion settles matching requirements through review and leaves the earlier revision unchanged", async () => {
  const j = await Journey.start(), who = j.t.alice;
  const draft = contextPluginDraft({ workspace: j.t.workspace, agentId: "default", projectId: j.p.projectId, revisionNo: 2,
    answers: [{ questionId: "useCases", value: ["none"], source: "user", answeredAtRevision: 1, dependencyDigest: "0".repeat(64) }], clocks: [] });
  expect(draft.bytes).toContain("Activities (use cases): none named by the owner");
  expect(draft.bytes).toContain("Data classes: not stated");
  await j.throughAspire();
  await j.stage("assemble", ASSEMBLE_ANSWERS);
  await j.propose("adapt", ADAPT_ANSWERS, {}, []);
  const number = async () => (await j.p.get(who)).body.data!.revisionNo;
  const read = async (n: unknown) => (await j.p.get(who, "/revisions/" + String(n) + "/resolved")).body.data!.spec as {
    plan: { requirements: { controlId: string; missingFacts: string[]; applicability: string }[] };
    understanding: { facts: { profile: { useCases: { value: unknown } } } };
  };
  const old = await number(), before = await read(old);
  expect(before.understanding.facts.profile.useCases.value).toBeNull();
  const open = before.plan.requirements.filter(r => r.missingFacts.includes("useCases")).map(r => r.controlId);
  expect(open.length).toBeGreaterThan(0);
  await j.propose("adapt", Object.fromEntries(four.map(id => [id, ["none"]])), {}, []);
  const after = await read(await number());
  expect(after.understanding.facts.profile.useCases).toMatchObject({ value: [], provenance: "asserted", source: expect.stringContaining("@r") });
  expect((await read(old)).understanding.facts.profile.useCases.value).toBeNull();
  expect((await j.item("data_handling_declared"))?.reasonCodes).not.toContain("DATA_CLASSES_UNKNOWN");
  const excluded = after.plan.requirements.filter(r => open.includes(r.controlId) && r.applicability === "not_applicable");
  expect(excluded.length).toBeGreaterThan(0);
  expect(after.plan.requirements.some(r => r.missingFacts.includes("useCases"))).toBe(false);
  const ack = (await j.item("plan_unresolved"))?.status === "WAITING" ? ["plan_unresolved"] : [];
  for (const item of ack) await j.acknowledge("adapt", item);
  await j.complete("adapt", await j.approve("adapt", "direction"));
  await j.build("adapt", []);
  // What Studio hands to every chat with this agent: its job as the signed-off brief states it, before audience and market.
  const { agentId } = (await j.p.get(who)).body.data!, notes = readSignedAgentContextPlugin(j.t.workspace, String(agentId));
  if (notes.status !== "verified") throw new Error("Build left no signed notes for the agent's chats");
  const job = notes.plugin.text.split("\n\n").find(part => part.startsWith("# A4 context: job"));
  for (const { value } of aspireAnswers().filter(({ questionId }) => ["agent", "goals", "forbiddenActions"].includes(questionId)))
    for (const words of [value].flat()) expect(job).toContain(words);
  expect(job).toContain("Say so when a request falls outside it.");
  const { statement } = (await j.p.get(who, "/conformance?stage=adapt")).body.data!;
  expect(statement).toMatchObject({ missingFacts: expect.not.arrayContaining(["useCases"]),
    controls: expect.arrayContaining(excluded.map(r => expect.objectContaining({ controlId: r.controlId, notEvaluatedReason: "not applicable (compiled plan)" }))) });
}, 180_000);

test("Job records the signed instructions and accepts only the newest build of the plan", async () => {
  const j = await Journey.start(), workspace = j.t.workspace;
  const { agentId } = (await j.p.get(j.t.alice)).body.data!;
  const id = String(agentId);
  const earlier = contextPluginDraft({ workspace, agentId: id, projectId: j.p.projectId, revisionNo: 1, answers: [], clocks: [] });
  writeContextPlugin(workspace, earlier);
  await j.throughAspire();
  const latest = readSignedAgentContextPlugin(workspace, id);
  if (latest.status !== "verified") throw new Error("Job must leave signed instructions");
  expect(latest.plugin.text).toContain("# A4 context: job");
  expect(await j.item("chats_told_rules", "aspire")).toBeUndefined();
  writeContextPlugin(workspace, earlier);
  expect(readSignedAgentContextPlugin(workspace, id)).toMatchObject({ status: "unverified", anew: true, reason: expect.stringContaining("another file") });
}, 60_000);

test("a changed Rules file stays in place through Job sign-off and leaves a point to review", async () => {
  const j = await Journey.start(), { workspace, alice } = j.t;
  await j.toActivate();
  const id = String((await j.p.get(alice)).body.data!.agentId), file = agentContextPluginPath(workspace, id);
  const latest = readSignedAgentContextPlugin(workspace, id);
  expect(latest.status).toBe("verified");
  await j.p.ok(alice, "/reopen", { toStage: "aspire", reason: "Check the goals again." });
  expect(readSignedAgentContextPlugin(workspace, id)).toEqual(latest);
  const changed = readFileSync(file, "utf8") + "\nChanged outside the plan.";
  writeFileSync(file, changed);
  const before = readSignedAgentContextPlugin(workspace, id);
  expect(before.status).toBe("unverified");
  expect(before).not.toHaveProperty("anew");
  await j.throughAspire(aspireAnswers({ goals: ["Faster answers for returning customers"] }));
  expect((await j.p.get(alice)).body.data).toMatchObject({ stage: "assemble" });
  expect(await j.item("chats_told_rules", "aspire")).toMatchObject({
    status: "BLOCKED", mandatory: false, reasonCodes: ["CONTEXT_PLUGIN_UNVERIFIED"]
  });
  expect(readFileSync(file, "utf8")).toBe(changed);
  renameSync(file, file + ".kept");
  expect(readSignedAgentContextPlugin(workspace, id)).toMatchObject({ status: "unverified", reason: "the file is gone", anew: true });
}, 180_000);

test("an open Setup request stays open when the chats cannot read their rules", async () => {
  const { startFacts } = await import("../../src/a4/a4Onboarding.js");
  const { agentRulesNote, untoldRules } = await import("../../src/prompt/context/agentRulesContext.js");
  const j = await Journey.start(), { workspace, alice } = j.t;
  await j.throughAspire();
  const id = String((await j.p.get(alice)).body.data!.agentId);
  const signed = startFacts(workspace, null, false).gateRules;
  const stages = ["aspire", "assemble", "adapt", "activate"];
  expect(signed?.map(rule => [rule.stage, rule.gate])).toEqual(stages.flatMap(stage => [[stage, "direction"], [stage, "completion"]]));
  expect(untoldRules(workspace, id)).toBeNull();
  await j.propose("assemble", ASSEMBLE_ANSWERS);
  const gate = await j.p.openGate(alice, "assemble", "direction");
  const file = agentContextPluginPath(workspace, id), before = readFileSync(file);
  writeFileSync(file, before.toString() + "\nOutside the plan");
  expect(untoldRules(workspace, id)).toMatchObject({ stops: false });
  expect(agentRulesNote(workspace, id).join(" ")).toContain("works without the rules");
  for (const stage of stages) expect(await j.item("chats_told_rules", stage)).toMatchObject({
    mandatory: false, status: "BLOCKED", reasonCodes: ["CONTEXT_PLUGIN_UNVERIFIED"]
  });
  expect((await j.p.gate(alice, gate.gateId)).status).toBe("PENDING");
  writeFileSync(file, before);
  expect(await j.item("chats_told_rules")).toBeUndefined();
  expect(agentRulesNote(workspace, id)).toEqual([]);
}, 120_000);

test("a new Setup proposal takes its baseline from the resources accepted after a provider change", async () => {
  const { default: inquirer } = await import("inquirer");
  const { vi } = await import("vitest");
  const { changeAi } = await import("../../src/cli/agentAi.js");
  const { applyEnforceResourceLifecycle, validateEnforceResourceLifecycle } = await import("../../src/enforce/resourceManifest.js");
  const { initGatewayConfig } = await import("../../src/gateway/config.js");
  const j = await Journey.start(), { workspace, alice } = j.t;
  initGatewayConfig(workspace);
  await j.throughAspire();
  await j.stage("assemble", ASSEMBLE_ANSWERS);
  const agentId = String((await j.p.get(alice)).body.data!.agentId);
  const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  const ask = vi.spyOn(inquirer, "prompt").mockResolvedValueOnce({ templateId: "now", baseUrl: "https://reports.example.org", authType: "none" })
    .mockResolvedValueOnce({ go: true });
  const screen = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    expect((await changeAi(workspace, agentId, true)).join(" ")).toContain("Saved for");
  } finally {
    ask.mockRestore();
    screen.mockRestore();
    if (tty) Object.defineProperty(process.stdin, "isTTY", tty); else Reflect.deleteProperty(process.stdin, "isTTY");
  }
  const applied = applyEnforceResourceLifecycle({ workspace, agentId, dryRun: false });
  expect(applied.applied).toBe(true);
  expect(validateEnforceResourceLifecycle({ workspace, agentId }).status).toBe("valid");
  await j.p.ok(alice, "/reopen", { toStage: "assemble", reason: "Use the new address." });
  await j.p.ok(alice, "/stages/assemble/answers", { answers: [{ questionId: "capabilities", value: ASSEMBLE_ANSWERS.capabilities }] });
  expect(await j.item("baseline_manifest")).toMatchObject({ status: "WAITING", reasonCodes: ["PRODUCED_AT_PROPOSE"] });
  await j.propose("assemble", ASSEMBLE_ANSWERS, {}, []);
  expect(await j.item("baseline_manifest")).toMatchObject({ status: "READY" });
}, 180_000);
