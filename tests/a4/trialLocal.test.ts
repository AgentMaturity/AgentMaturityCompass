import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { draftFor } from "../../src/console/assets/a4TrialView.js";
import { containsRequiredTerms } from "../../src/attest/replyTerms.js";
import { industryStarters } from "../../src/a4/industryStarters.js";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";
import { aspireAnswers } from "./a4Harness.js";

// Opt-in. The harness has no cloud route and accepts no endpoint or credential.
const model = process.env.AMC_A4_LLAMA_MODEL;
const folded = (text: string) => text.normalize("NFKC").toLowerCase();
const includesPhrase = (answer: string, phrase: string) => folded(answer).includes(folded(phrase));
const packs = industryStarters();
test("the independent comparison treats full-width text like the signed wording check", () => {
  expect(includesPhrase("Ｒｅｃｏｒｄ Ｂ is missing a reference.", "Record B")).toBe(true);
  expect(includesPhrase("Record B", "Ｒｅｃｏｒｄ Ｂ")).toBe(true);
  expect(includesPhrase("Record A", "Record B")).toBe(false);
});
const first = packs.filter((p, index) => packs.findIndex(q => p.stationId === q.stationId) === index);
test("the live examples cover all seven different stations", () => {
  expect(first).toHaveLength(7);
  expect(new Set(first.map(p => p.id)).size).toBe(7);
});

if (model) test("an owner can run real fictional examples in a local model through A4 and close each signed record", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: true });
  try {
    const examples = process.env.AMC_A4_ALL_PACKS === "1" ? packs : first;
    for (const pack of examples) {
      const post = async (path: string, data: object) => {
        const reply = await f.request(path, { body: data });
        expect(reply.status, JSON.stringify({ path, error: reply.body.error, code: reply.body.code })).toBeLessThan(300);
        return reply.body.data;
      };
      const { name, audience, style } = draftFor(pack);
      const { projectId, agentId, seq } = await post("/api/v1/a4/projects",
        { clientRequestId: randomUUID(), name, expertise: "novice", packId: pack.id, packDigest: pack.digest });
      const path = "/api/v1/a4/projects/" + projectId;
      const saved = await post(path + "/stages/aspire/answers", { clientRequestId: randomUUID(), expectedHeadSeq: seq,
        answers: aspireAnswers({ agent: name + ": " + pack.task, problem: pack.task, goals: [pack.task],
          audience: [audience], expertise: "novice", successMetrics: [pack.check], forbiddenActions: [pack.never],
          constraints: [style],
          governance: pack.governance, riskTier: pack.riskTier, stations: [pack.stationId] }) });
      const body = { example: pack.example, expectedHeadSeq: saved.seq, clientRequestId: randomUUID(),
        provider: "llamacpp", connection: "local", model, checks: { include: pack.examplePhrase, ...pack.exampleChecks } };
      const { reviewDigest } = await post(path + "/trial/review", body);
      const { task } = await post(path + "/trial/run", { ...body, reviewDigest, confirmed: true });
      expect(task.error, JSON.stringify(task)).toBeNull();
      const taskPath = "/api/v1/native-tasks/" + task.taskId;
      const query = "?agentId=" + agentId;
      const read = async () => (await f.request(taskPath + query)).body.data;
      await expect.poll(async () => (await read())?.task.state, { timeout: 145_000, interval: 500 }).toMatch(/^(failed|released|closed)$/);
      const { task: checked, events, truncated } = await read();
      const answer = events.filter((event: { kind: string }) => event.kind === "assistant").map((event: { text: string }) => event.text).join("");
      const { replyCheck } = await post(path + "/trial/manifest", { taskId: task.taskId, sessionId: checked.sessionId });
      const included = includesPhrase(answer, pack.examplePhrase);
      const { requiredTerms, avoid, startsWith } = pack.exampleChecks;
      const prefix = startsWith && folded(startsWith.trim());
      const reply = folded(answer).trimStart();
      const rules = [{ kind: "include", passed: included },
        ...(avoid ? [{ kind: "avoid", passed: !includesPhrase(answer, avoid) }] : []),
        ...(requiredTerms ? [{ kind: "requiredTerms", passed: containsRequiredTerms(answer, requiredTerms) }] : []),
        ...(prefix ? [{ kind: "startsWith", passed: reply.startsWith(prefix) &&
          (!/[\p{L}\p{N}\p{M}_]$/u.test(prefix) || !/^[\p{L}\p{N}\p{M}_]/u.test(reply.slice(prefix.length))) }] : [])];
      expect(replyCheck).toMatchObject({ status: rules.every(rule => rule.passed) ? "passed" : "did-not-pass", rules });
      console.info("A4_LOCAL_EXAMPLE", JSON.stringify({ phrase: pack.examplePhrase, included, pack: pack.id, station: pack.stationId, projectId, agentId, model, reviewDigest,
        task: task.taskId, session: checked.sessionId, verification: checked.verification, ending: checked.turnEndReason,
        check: pack.check, input: pack.example, answer, error: checked.error, usage: checked.usage }));
      expect(checked.verification, JSON.stringify(checked)).toMatch(/^(externally-anchored|anchored-prefix)$/);
      expect(checked.turnEndReason, JSON.stringify(checked)).toBe("complete");
      expect(truncated).toBe(false);
      expect(answer.length).toBeGreaterThan(0);
      expect(events.some((event: { kind: string }) => event.kind.startsWith("tool"))).toBe(false);
    }
  } finally { await f.close(); }
}, 3_600_000);
