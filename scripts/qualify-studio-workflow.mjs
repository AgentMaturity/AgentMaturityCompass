#!/usr/bin/env node
// Real time only. Clone the built runtime for a long run so rebuilding cannot replace a worker halfway through.
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const mode = process.argv[2];
assert.ok(["--smoke", "--six-hours", "--smoke-task", "--six-hour-task"].includes(mode),
  "Choose --smoke or --six-hours for a series. Choose --smoke-task or --six-hour-task for a single task.");
const short = mode.startsWith("--smoke"), single = mode.endsWith("-task");
const dir = mkdtempSync(join(resolve(process.argv[3] ?? tmpdir()), "amc-workflow-"));
const workspace = join(dir, "workspace"), home = join(dir, "home");
for (const path of [workspace, home]) mkdirSync(path, { mode: 0o700 });
process.umask(0o077);
for (const key of Object.keys(process.env)) if (/^AMC_|API_KEY|^OPENAI_|^ANTHROPIC_/.test(key)) delete process.env[key];
Object.assign(process.env, { HOME: home, AMC_HOME: home, AMC_CREDENTIALS_FILE: join(home, "credentials.yaml"),
  AMC_VAULT_PASSPHRASE: randomUUID() + randomUUID(), AMC_VAULT_REMEMBER: "0", AMC_DETACHED_TASKS: "1",
  AMC_CONTROL_CHECKPOINT_DIR: join(dir, "checkpoints") });
process.chdir(workspace);
const { initWorkspace } = await import("../dist/workspace.js");
const { initUsersConfig } = await import("../dist/auth/authApi.js");
const { openLedger } = await import("../dist/ledger/ledger.js");
const { taskQueue } = await import("../dist/studio/taskQueueStore.js");
const { openSessionEventStore } = await import("../dist/persistence/openSessionEventStore.js");
const { scheduleStatus, saveSchedules } = await import("../dist/autonomy/scheduleStore.js");
const { loadTrustContext } = await import("../dist/trust/trustContext.js");
const { verifyAgentRuns } = await import("../dist/agent/runReport.js");
const { readSessionWriter } = await import("../dist/session/sessionOwnership.js");
const { startStudioApiServer } = await import("../dist/studio/studioServer.js");
const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const maxRuns = single ? 1 : short ? 2 : 25, everyMs = short ? 60_000 : 900_000;
const minElapsed = short ? 60_000 : 6 * 3600_000;
const turns = single ? 2 : 1;
const followUp = { afterMs: minElapsed, prompt: "Use the first inventory answer to list anything a person still needs to check." };
initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
openSessionEventStore(workspace, "sqlite").close();
const { owner } = initUsersConfig({ workspace, username: "workflow-reviewer", password: randomUUID() + randomUUID() });
const fingerprint = hash(join(workspace, ".amc/keys/monitor_ed25519.pub"));
process.env.AMC_EXPECTED_MONITOR_FINGERPRINT = fingerprint;
const started = Date.now(), monotonic = performance.now();
saveSchedules(workspace, [{ id: "sample-inventory", runAs: "default", maxRounds: 1, everyMs,
  goal: "Name the two fictional inventory items, grapes and lemons. Ask a person to verify the count.",
  dispatch: { kind: "timer", ownerUserId: owner.userId, provider: "stub", maxTokens: 128, maxRuns,
    expiresTs: started + minElapsed + 900_000, ...(single ? { followUp } : {}) } }]);
const service = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: randomUUID() });
let requests = 0;
service.server.on("request", () => { requests++; });
const store = taskQueue(workspace), rows = [];
const report = { kind: "studio-signed-workflow-v1", qualification: !short, started, maxRuns, everyMs, node: process.version,
  platform: process.platform, arch: process.arch, fingerprint, provider: "scripted stub", workflowSha256: scheduleStatus(workspace, started).configDigest,
  automation: (single ? "One signed task, two turns in one session with the worker released between them." :
    "One signed timer workflow, bounded one-turn occurrences.") + " No tools or HTTP clients. Local fixture key only.",
  build: Object.fromEntries(["studio/nativeWorkflow", "studio/taskQueueStore", "studio/nativeTaskSupervisor", "autonomy/scheduleStore",
    "acp/acpStdioMain", "agent/agentSession", "studio/nativeTaskService", "agent/runReport", "cli"]
    .map(name => [name, hash(fileURLToPath(new URL(`../dist/${name}.js`, import.meta.url)))])), rows };
const log = event => { console.log(JSON.stringify({ utc: new Date().toISOString(), event, requests, completed: rows.length, dir })); };
const save = fields => writeFileSync(join(dir, "report.json"), JSON.stringify({ ...report, httpRequests: requests, ...fields }, null, 2) + "\n");
function ids() {
  const ledger = openLedger(workspace, { readonly: true });
  try { return ledger.db.prepare("SELECT task_id FROM task_queue ORDER BY created_ts").all().map(r => r.task_id); }
  finally { ledger.close(); }
}
let waitStarted;
try {
  log("started"); save({ status: "running" });
  for (;;) {
    const tasks = ids();
    assert.equal(requests, 0);
    assert.ok(tasks.length <= maxRuns && tasks.length >= rows.length);
    const id = tasks[rows.length];
    if (id) {
      const head = store.read(id);
      assert.equal(head.admission.workflow.ordinal, rows.length + 1);
      assert.equal(head.admission.parentTaskId, rows[0]?.id ?? null);
      assert.equal(head.admission.workflow.configDigest, report.workflowSha256);
      assert.equal(head.admission.input.tools, "none");
      assert.equal(head.admission.input.provider, "stub");
      if (single && head.reason === "FOLLOW_UP_AT" && !report.pause) {
        assert.equal(head.state, "QUEUED");
        assert.ok(head.sessionId);
        assert.equal(head.attempt, 1);
        assert.equal(head.nextTs - head.ts, minElapsed);
        report.pause = { id, sessionId: head.sessionId, eventId: head.eventId, digest: head.digest, at: head.ts,
          due: head.nextTs, epoch: head.epoch };
        waitStarted = performance.now();
        log("worker released"); save({ status: "running" });
      }
      if (head.teardown) {
        assert.equal(head.teardown, "sealed", head.reason);
        assert.equal(head.state, "NOT_CHECKABLE", head.reason);
        assert.equal(head.attempt, turns);
        assert.ok(head.sessionId);
        if (single) {
          assert.equal(head.sessionId, report.pause?.sessionId);
          assert.equal(id, report.pause.id);
          assert.equal(head.epoch, report.pause.epoch + 1);
          assert.ok(head.ts >= report.pause.due);
          report.pause.observedMs = Math.floor(performance.now() - waitStarted);
        }
        const clock = scheduleStatus(workspace, Date.now()).schedules[0];
        if (clock.lastOutcome?.claimId === head.admission.occurrence) {
          assert.equal(clock.lastOutcome.ok, true);
          rows.push({ id, occurrence: head.admission.occurrence, sessionId: head.sessionId, eventId: head.eventId, digest: head.digest,
            started: head.createdTs, ended: head.ts, attempt: head.attempt, state: head.state, teardown: head.teardown });
          log("sealed"); save({ status: "running" });
        }
      }
    }
    if (rows.length === maxRuns) break;
    const due = report.pause?.due ?? (rows.length ? rows.at(-1).started + everyMs : started);
    assert.ok(Date.now() < due + 180_000, "Missing or stuck task");
    await delay(Date.now() < due - 30_000 ? 15000 : 2000);
  }
} catch (error) { save({ status: "incomplete", reason: error.message }); throw error; }
finally { await service.close(); }
const elapsedMs = Math.floor(performance.now() - monotonic);
assert.equal(requests, 0);
assert.equal(service.server.listening, false);
assert.ok(elapsedMs >= minElapsed && (single ? rows[0].ended : rows.at(-1).started) - rows[0].started >= minElapsed);
for (const field of ["id", "occurrence", "sessionId", "eventId"]) assert.equal(new Set(rows.map(r => r[field])).size, maxRuns);
assert.deepEqual(ids(), rows.map(r => r.id));
for (const r of rows) assert.equal(store.read(r.id).digest, r.digest);
const proofs = await verifyAgentRuns(workspace, rows.map(r => r.sessionId), loadTrustContext(), (_, events) => {
  const headers = events.filter(e => e.event_type === "request/header");
  assert.equal(headers.length, turns);
  assert.equal(events.filter(e => e.event_type === "turn/end").length, turns);
  if (single) {
    assert.ok(headers[0].ts <= report.pause.at && headers[1].ts >= report.pause.due);
    assert.ok(events.some(e => e.ts >= headers[0].ts && e.ts <= report.pause.at && readSessionWriter(e)?.state === "released"));
    report.requestTimes = headers.map(e => e.ts);
  }
  assert.equal(events.filter(e => e.event_type === "tool/call").length, 0);
});
for (const proof of proofs) {
  assert.ok(proof.ok && proof.trustRoot.anchored && proof.integrityOk, JSON.stringify(proof.ledgerErrors.slice(0, 2)));
  assert.equal(proof.requests.length, turns);
  for (const request of proof.requests) assert.equal(request.status, "reconstructed");
}
assert.equal(proofs.length, maxRuns);
save({ status: "passed", finished: Date.now(), elapsedMs, serverClosed: true, verifiedSessions: proofs.length });
log(short ? "smoke passed" : "six hours passed");
