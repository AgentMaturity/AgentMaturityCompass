import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { verifyReplyCheck, verifyRunCode } from "../../src/attest/runManifestVerification.js";
import { getSigningPublicKeyPem } from "../../src/crypto/keys.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { draftFor } from "../../src/console/assets/a4TrialView.js";
import { containsRequiredTerms, matchReplyRules } from "../../src/attest/replyTerms.js";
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
      if (process.env.AMC_A4_CHANGED_FACTS === "1") {
        const checkBoth = process.env.AMC_DRAFT_CHECKS === "pack";
        const drafts = [pack.example, pack.alternative.example].map((example, i) => ({
          file: "draft-" + i + ".txt", example,
          checks: checkBoth ? i === 0 ? { include: pack.examplePhrase, ...pack.exampleChecks } : pack.alternativeChecks : undefined
        }));
        const input = { drafts, clientRequestId: randomUUID(), expectedHeadSeq: saved.seq, provider: "llamacpp", connection: "local",
          model, level: "separate" };
        const endpoint = path + "/trial/drafts/";
        const review = await post(endpoint + "review", input);
        expect(review.children).toHaveLength(2);
        for (const [i, child] of review.children.entries()) {
          expect(child.prompt).toContain(drafts[i]!.example);
          const messages = child.systemPrompt + "\n" + child.prompt;
          for (const privateNote of [drafts[1 - i]!.example, pack.check, pack.alternative.check])
            expect(messages, pack.id).not.toContain(privateNote);
        }
        const confirmed = { ...input, reviewDigest: review.reviewDigest, confirmed: true };
        const queued = await post(endpoint + "run", confirmed);
        expect(queued.state, pack.id).toBe("working");
        const read = () => post(endpoint + "read", confirmed);
        await expect.poll(async () => (await read()).state, { timeout: 180_000, interval: 800 }).not.toBe("working");
        const result = await read();
        expect(result.state, JSON.stringify(result)).toBe("separate");
        expect(result.children).toHaveLength(2);
        expect(result.children[0].sessionId).not.toBe(result.children[1].sessionId);
        const pin = sha256Hex(getSigningPublicKeyPem(f.workspace, "artifact-seal"));
        for (const [i, child] of result.children.entries()) {
          const { taskId, sessionId, replySha256, text } = child;
          expect(taskId).toBe(review.children[i].taskId);
          const { manifest, runCode, replyTextSha256 } = await post(path + "/trial/manifest", { taskId, sessionId });
          const { run, key } = verifyRunCode(manifest, runCode);
          expect(key).toBe(pin);
          expect(run.sessionSha256).toBe(sha256Hex(sessionId));
          expect(run.trial).toMatchObject({ reviewDigest: review.children[i].reviewDigest, packDigest: pack.digest, connection: "local" });
          expect(run.endings).toEqual(["complete"]);
          expect(run.requests).toHaveLength(1);
          expect(run.requests[0]).toMatchObject({ providerId: "llamacpp", model, offeredTools: [] });
          expect(sha256Hex(text)).toBe(replySha256);
          // This exercise requires a single independently checkable text block per answer.
          expect(run.replies).toEqual([replySha256]);
          const checks = drafts[i]!.checks;
          if (checks) {
            const expected = matchReplyRules(text, checks);
            const status = expected.every(rule => rule.passed) ? "passed" : "did-not-pass";
            expect(child.check).toMatchObject({ status, rules: expected });
            expect(verifyReplyCheck(run, pin)).toMatchObject({ ...child.check, textDigest: replySha256 });
            expect(run.trial).not.toHaveProperty("replyTextBlock");
          } else {
            expect(run.trial?.replyTextBlock).toBe(0);
            expect(child).not.toHaveProperty("check");
          }
          expect(replyTextSha256).toBe(replySha256);
          console.info("A4_LOCAL_PAIR", JSON.stringify({ pack: pack.id, station: pack.stationId, projectId, agentId, model, taskId,
            sessionId, index: i, input: drafts[i]!.example, answer: text, replySha256, check: child.check,
            reviewDigest: review.children[i].reviewDigest }));
        }
        continue;
      }
      const body = { example: pack.example, expectedHeadSeq: saved.seq, clientRequestId: randomUUID(),
        provider: "llamacpp", connection: "local", model, checks: { include: pack.examplePhrase, ...pack.exampleChecks } };
      const { reviewDigest } = await post(path + "/trial/review", body);
      const { task } = await post(path + "/trial/run", { ...body, reviewDigest, confirmed: true });
      expect(task.error, JSON.stringify(task)).toBeNull();
      const taskPath = "/api/v1/native-tasks/" + task.taskId;
      const query = "?agentId=" + agentId;
      const read = async () => (await f.request(taskPath + query)).body.data;
      await expect.poll(async () => (await read())?.task.state, { timeout: 145_000, interval: 500 }).toMatch(/^(failed|released|closed)$/);
      const { task: checked, events, truncated } = await f.readClosedTrial(agentId, task.taskId);
      const answer = events.filter(event => event.kind === "assistant").map(event => event.text).join("");
      const { replyCheck } = await post(path + "/trial/manifest", { taskId: task.taskId, sessionId: checked.sessionId });
      const included = includesPhrase(answer, pack.examplePhrase);
      const { requiredTerms, avoid, startsWith } = pack.exampleChecks;
      const prefix = startsWith && folded(startsWith.trim());
      const reply = folded(answer).trimStart();
      const rules = [{ kind: "include", passed: included },
        ...(avoid ? [{ kind: "avoid", passed: avoid.split("\n").every(phrase => !includesPhrase(answer, phrase)) }] : []),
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
      expect(events.some(event => event.kind.startsWith("tool"))).toBe(false);
    }
  } finally { await f.close(); }
}, 3_600_000);
