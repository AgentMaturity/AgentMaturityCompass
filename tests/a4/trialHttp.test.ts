import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, vi } from "vitest";
import { SessionService } from "../../src/session/sessionService.js";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";
import { getSigningPublicKeyPem } from "../../src/crypto/keys.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { loadSessionEventHistory } from "../../src/session/sessionEventHistory.js";
import { readEventPayload } from "../../src/session/eventPayload.js";
import { foldSurfaceEntries } from "../../src/session/surfaceProjection.js";
import { STARTED_BY_AI } from "../../src/utils/providerKeys.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { aspireAnswers } from "./a4Harness.js";
import { checkReport } from "../helpers/checkedWork.js";

test.each([true, false])("real Studio verifies a tool-free A4 sample without a second dispatch (reply rules %s)", async checked => {
  clearAgentMarkersForTest(); // a person runs this Studio, also when an AI runs this test
  // Keep the operator's signed workspace consent in AMC_HOME even if the
  // credentials file has a different private directory.
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, splitCredentials: !checked });
  try {
    const create = await f.request("/api/v1/a4/projects", { body: { clientRequestId: randomUUID(), name: "Invoice desk", expertise: "novice" } });
    expect(create.status, JSON.stringify(create.body)).toBe(201);
    const { projectId, agentId } = create.body.data;
    const path = "/api/v1/a4/projects/" + projectId;
    const save = await f.request(path + "/stages/aspire/answers",
      { body: { clientRequestId: randomUUID(), expectedHeadSeq: create.body.data.seq, answers: aspireAnswers() } });
    expect(save.status, JSON.stringify(save.body)).toBe(201);
    const checks = { include: "secret-free-purple-lantern", avoid: "medieval castle", maxCharacters: 4000, startsWith: "private opening words" };
    const body = { expectedHeadSeq: save.body.data.seq, clientRequestId: randomUUID(), provider: "stub",
      ...(checked ? { checks } : {}),
      connection: "sample", example: "A fictional invoice is missing a date." };
    const local = await f.request(path + "/trial/review", { body: { ...body, provider: "ondevice", connection: "local",
      model: "Qwen3-4B-Instruct-2507-Q4_K_M-3605803b982c" } });
    expect(local.status).toBe(409);
    expect(local.body.code).toBe("A4_MODEL_UNAVAILABLE");
    const codex = await f.request(path + "/trial/review", { body: { ...body,
      provider: "codex", connection: "codex", model: "codex-default" } });
    expect(codex.status).toBe(409);
    expect(codex.body.code).toBe("A4_CODEX_UNAVAILABLE");
    const batch = { expectedHeadSeq: save.body.data.seq, clientRequestId: randomUUID(),
      provider: "codex", connection: "codex", model: "codex-default", practice: true };
    const practice = await f.request(path + "/trial/review", { body: batch });
    expect(practice.status).toBe(409);
    expect(practice.body.code).toBe("A4_CODEX_UNAVAILABLE");
    for (const extra of [{ connection: "key" }, { example: "Note" }, { checks: { avoid: "Sent" } }, { repeatOf: "a".repeat(64) }]) {
      const mixed = await f.request(path + "/trial/review", { body: { ...batch, ...extra } });
      expect(mixed.status).toBe(400);
      expect(mixed.body.code).toBe("INPUT_INVALID");
    }
    // The first two answer only a person, never a Studio that an AI started. The third works only on a reviewed draft.
    vi.stubEnv(STARTED_BY_AI, "1");
    for (const [provider, code] of [["ondevice", "NATIVE_PERSON_ONLY"], ["chatgpt", "NATIVE_PERSON_ONLY"], ["codex", "NATIVE_REVIEW_REQUIRED"]] as const) {
      const input = { agentId, clientRequestId: randomUUID(), provider, tools: "none", prompt: "Fictional example", model: "example" };
      const direct = await f.request("/api/v1/native-tasks", { body: input });
      expect(direct.status, JSON.stringify(direct.body)).toBe(403);
      expect(direct.body.code, provider).toBe(code);
      expect((await f.request("/api/v1/native-tasks", { body: { ...input, detached: true } })).status).toBe(400);
    }
    vi.stubEnv(STARTED_BY_AI, "");
    for (const headers of [{ "x-amc-native-csrf": undefined }, { "x-forwarded-for": "127.0.0.1" }]) {
      expect((await f.request(path + "/trial/review", { body, headers })).status).toBe(403);
    }
    const review = await f.request(path + "/trial/review", { body });
    expect(review.status, JSON.stringify(review.body)).toBe(200);
    expect(review.body.data.systemPrompt).toContain("Use plain sentences unless the job or a required output contract specifies another format.");
    expect(review.body.data.systemPrompt).toContain("Do not invent a risk tier, an approval decision or a tool result.");
    expect(review.body.data.systemPrompt).toContain("Give the actual words to the recipient.");
    if (checked) {
      expect(review.body.data.prompt).not.toContain(checks.include);
      expect(review.body.data.prompt + review.body.data.systemPrompt).not.toContain(checks.startsWith);
      expect(review.body.data.checksDigest).toMatch(/^[0-9a-f]{64}$/);
      for (const invalid of [{}, { include: " " }, { command: "example" }, { maxCharacters: 0 }, { maxCharacters: 8193 }]) {
        const res = await f.request(path + "/trial/review", { body: { ...body, checks: invalid } });
        expect(res.status).toBe(400);
      }
      for (const changed of [undefined, { ...checks, maxCharacters: 2000 }, { ...checks, startsWith: "different opening" }]) {
        const res = await f.request(path + "/trial/run", { body: { ...body, checks: changed, confirmed: true,
          reviewDigest: review.body.data.reviewDigest } });
        expect(res.status).toBe(409);
      }
    }
    const submit = () => f.request(path + "/trial/run", { body: { ...body, confirmed: true, reviewDigest: review.body.data.reviewDigest } });
    // A scheduler may publish its own valid entry while the run verifier yields.
    // The earlier verified history must still be present, and no model call may be retried.
    const verifier = await import(pathToFileURL(resolve("dist/agent/runReport.js")).href) as typeof import("../../src/agent/runReport.js");
    const verify = verifier.verifyAgentRun;
    const publishAudit = () => {
      const audit = new SessionService(f.workspace);
      audit.open({ agentId: "scheduler", harnessVersion: "timer", compositionDigest: sha256Hex("timer"), policyDigest: sha256Hex("read") });
      audit.recordProjectedEvidence({ eventType: "audit", payload: "timer", meta: { auditType: "SCHEDULED_OBSERVATION" } });
      audit.close({ reason: "completed" });
    };
    const interleave = checked ? vi.spyOn(verifier, "verifyAgentRun").mockImplementationOnce(async (...args) => {
      const report = await verify(...args);
      publishAudit();
      return report;
    }) : null;
    const start = await submit();
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const task = start.body.data.task;
    expect(task.error, JSON.stringify(task)).toBeNull();
    expect(task).toMatchObject({ agentId, tools: "none", maxSteps: 1, trial: { projectId, reviewDigest: review.body.data.reviewDigest } });
    expect((await submit()).body.data.task.taskId).toBe(task.taskId);
    const taskPath = "/api/v1/native-tasks/" + task.taskId;
    const query = "?agentId=" + agentId;
    const poll = () => f.request(taskPath + query);
    await expect.poll(async () => (await poll()).body.data?.task.state, { timeout: 25_000 }).toBe("closed");
    if (interleave) {
      expect(interleave).toHaveBeenCalled();
      interleave.mockRestore();
    }
    const closed = await f.request(taskPath + "/verify" + query, { body: { expectedRevision: 1 } });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(closed.body.data.verification, JSON.stringify(closed.body.data)).toMatch(/^(externally-anchored|anchored-prefix)$/);
    if (checked) {
      // Another signed audit can also arrive after the task is verified and before the owner reads it.
      publishAudit();
      expect((await poll()).body.data.task.verification).toBe("not-verified");
    }
    const { task: current, events } = await f.readClosedTrial(agentId, task.taskId);
    expect(current.verification).toMatch(/^(externally-anchored|anchored-prefix)$/);
    expect(current).toMatchObject({ taskId: task.taskId, revision: closed.body.data.revision, sessionId: closed.body.data.sessionId });
    expect(current.state).toBe("closed");
    if (!current.sessionId) throw new Error("The closed trial has no recorded session.");
    const history = loadSessionEventHistory({ workspace: f.workspace, sessionId: current.sessionId, agentId, requireSealed: true });
    const submitted = foldSurfaceEntries(history.events).filter(entry => entry.role === "system" || entry.role === "user")
      .map(entry => {
        const payload = readEventPayload(f.workspace, history.events.find(row => row.id === entry.sourceEventId)!);
        return [entry.role, payload.status === "ok" ? payload.bytes.toString("utf8") : null];
      });
    expect(submitted).toEqual([["system", review.body.data.systemPrompt], ["user", review.body.data.prompt]]);
    expect(events.some((event: { kind: string }) => event.kind === "assistant")).toBe(true);
    expect(events.some((event: { kind: string }) => event.kind === "tool")).toBe(false);
    const download = (change = {}, headers = {}) => f.request(path + "/trial/manifest",
      { body: { taskId: current.taskId, sessionId: current.sessionId, ...change }, headers });
    expect((await download({}, { "x-amc-native-csrf": undefined })).status).toBe(403);
    expect((await download({}, { "x-forwarded-for": "127.0.0.1" })).status).toBe(403);
    expect((await download({ sessionId: randomUUID() })).status).toBe(404);
    expect((await download({ taskId: "b".repeat(64) })).status).toBe(404);
    expect((await download({ monitor: "e".repeat(64) })).status).toBe(400);
    const response = await download();
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const { manifest, keyFingerprint } = response.body.data;
    const pin = sha256Hex(getSigningPublicKeyPem(f.workspace, "artifact-seal"));
    expect(keyFingerprint).toBe(pin);
    const { verifyRunManifest } = await import("../../src/attest/runManifestVerification.js");
    const run = verifyRunManifest(manifest, pin);
    const displayed = events.filter(event => event.kind === "assistant").map(event => event.text).join("");
    expect.soft(response.body.data.replyTextSha256).toBe(sha256Hex(displayed));
    expect.soft(run.trial?.replyTextBlock).toBe(checked ? undefined : 0);
    expect.soft(response.body.data.replyRulesSha256).toBe(checked ? run.trial!.check!.setup.checksDigest : undefined);
    if (checked) {
      const proof = run.trial?.check?.proof;
      expect(proof).toBeDefined();
      const verdict = JSON.parse(Buffer.from(proof!.payload, "base64").toString("utf8"));
      expect(verdict).toMatchObject({ role: "verifier", status: "did-not-pass", rules: [
        { kind: "include", passed: false }, { kind: "avoid", passed: true }, { kind: "maxCharacters", passed: true },
        { kind: "startsWith", passed: false }
      ] });
      expect(response.body.data.replyCheck).toEqual(verdict);
      expect(JSON.stringify(task)).not.toContain(checks.include);
      expect(JSON.stringify(response.body.data)).not.toContain(checks.include);
      expect(JSON.stringify([task, response.body.data])).not.toContain(checks.startsWith);
      expect((await download()).body.data.runCode).toBe(response.body.data.runCode);
      const rows = openLedger(f.workspace, { readonly: true });
      try {
        const ordered = rows.db.prepare("SELECT DISTINCT session_id FROM evidence_events WHERE session_id GLOB 'reply-check-*' OR session_id=? ORDER BY rowid").all(current.sessionId);
        expect(ordered).toEqual([{ session_id: expect.stringMatching(/^reply-check-begin-/) },
          { session_id: current.sessionId }, { session_id: expect.stringMatching(/^reply-check-result-/) }]);
      } finally { rows.close(); }
    } else expect(run.trial?.check).toBeUndefined();
    expect(run).toMatchObject({ schema: "amc.run-manifest/v2", sessionSha256: sha256Hex(current.sessionId),
      identity: { agentId, trigger: { kind: "studio", provider: "LOCAL_USER" } },
      trial: { reviewDigest: review.body.data.reviewDigest, connection: "sample" } });
    expect(run.endings).toEqual(["complete"]);
    expect(run.requests).toHaveLength(1);
    expect(run.requests[0]).toMatchObject({ offeredTools: [], toolSchemaSha256: null });
    expect(run.requests[0]).toMatchObject({ providerId: "stub", model: expect.any(String),
      systemPromptSha256: sha256Hex(review.body.data.systemPrompt), requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(run.harnesses[0]).toMatchObject({ tools: [], mcpServers: [], policy: expect.any(Object) });
    const serialized = JSON.stringify(run);
    for (const text of [body.example, review.body.data.systemPrompt, f.workspace, current.sessionId, "connectionId", "principalId"]) {
      expect(serialized).not.toContain(text);
    }
    expect(() => verifyRunManifest(manifest, "a".repeat(64))).toThrow();
    expect(() => verifyRunManifest({ ...manifest, trusted: true }, pin)).toThrow();
    const tampered = structuredClone(manifest);
    tampered.envelope.payload = Buffer.from(JSON.stringify({ ...run, trial: null })).toString("base64");
    expect(() => verifyRunManifest(tampered, pin)).toThrow();
    expect((await f.request("/api/v1/native-tasks" + query)).body.data.tasks).toHaveLength(1);
    expect((await f.request(path)).body.data.headSeq).toBe(save.body.data.seq);
    if (checked) {
      const { rotatePurposeKeys } = await import(pathToFileURL(resolve("dist/keys/purposeKeys.js")).href) as typeof import("../../src/keys/purposeKeys.js");
      rotatePurposeKeys({ workspace: f.workspace, purposes: ["artifact-seal"], passphrase: process.env.AMC_VAULT_PASSPHRASE });
      const rotated = await download();
      expect(rotated.status, JSON.stringify(rotated.body)).toBe(200);
      expect(rotated.body.data).toEqual(response.body.data);
      const report = await checkReport(f.workspace, agentId);
      expect(report).toMatchObject({ status: "checked", sample: { passed: 0, didNotPass: 1 }, model: { passed: 0, didNotPass: 0 },
        verdicts: [{ scope: "reply-text", source: "sample", status: "did-not-pass" }], actions: [] });
      expect(JSON.stringify(report)).not.toContain("secret-free-purple-lantern");
    }
    const ledger = openLedger(f.workspace);
    try {
      const corrupt = ledger.db.prepare("UPDATE evidence_events SET writer_sig='invalid' WHERE session_id=? AND event_type='request/header'");
      expect(() => corrupt.run(current.sessionId)).toThrow(/immutable/);
      // Simulate damaged storage in this disposable fixture after checking the normal write protection.
      ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
      expect(corrupt.run(current.sessionId).changes).toBe(1);
    } finally { ledger.close(); }
    expect((await download()).status).toBe(409);
  } finally { vi.restoreAllMocks(); await f.close(); vi.unstubAllEnvs(); }
}, 90_000);

test("leaving Studio closes a pending ChatGPT browser sign-in", async () => {
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  try {
    const start = await f.request("/api/v1/a4/connections/chatgpt", { body: { action: "begin" } });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const auth = new URL(start.body.data.authorizeUrl);
    const redirect = new URL(auth.searchParams.get("redirect_uri")!);
    redirect.search = new URLSearchParams({ state: auth.searchParams.get("state")!, error: "access_denied" }).toString();
    expect((await f.request("/auth/logout", { body: {} })).status).toBe(200);
    await expect(fetch(redirect, { signal: AbortSignal.timeout(2000) })).rejects.toThrow();
  } finally { await f.close(); }
}, 60_000);
