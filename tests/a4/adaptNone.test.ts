import { afterEach, expect, test } from "vitest";
import { contextPluginDraft } from "../../src/a4/adaptContextPlugin.js";
import { readSignedAgentContextPlugin } from "../../src/prompt/agentContextPluginFile.js";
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
