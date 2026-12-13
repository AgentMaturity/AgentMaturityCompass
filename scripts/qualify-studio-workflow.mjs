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

const short = process.argv[2] === "--smoke";
assert.ok(short || process.argv[2] === "--six-hours", "Choose --smoke or --six-hours");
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
const { startStudioApiServer } = await import("../dist/studio/studioServer.js");
const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const maxRuns = short ? 2 : 25, everyMs = short ? 60_000 : 900_000;
const minElapsed = (maxRuns - 1) * everyMs;
initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
openSessionEventStore(workspace, "sqlite").close();
const { owner } = initUsersConfig({ workspace, username: "workflow-reviewer", password: randomUUID() + randomUUID() });
const fingerprint = hash(join(workspace, ".amc/keys/monitor_ed25519.pub"));
process.env.AMC_EXPECTED_MONITOR_FINGERPRINT = fingerprint;
const started = Date.now(), monotonic = performance.now();
saveSchedules(workspace, [{ id: "sample-inventory", runAs: "default", maxRounds: 1, everyMs,
  goal: "Name the two fictional inventory items, grapes and lemons. Ask a person to verify the count.",
  dispatch: { kind: "timer", ownerUserId: owner.userId, provider: "stub", maxTokens: 128, maxRuns,
    expiresTs: started + minElapsed + 900_000 } }]);
const service = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: randomUUID() });
let requests = 0;
service.server.on("request", () => { requests++; });
const store = taskQueue(workspace), rows = [];
const report = { kind: "studio-signed-workflow-v1", qualification: !short, started, maxRuns, everyMs, node: process.version,
  platform: process.platform, arch: process.arch, fingerprint, provider: "scripted stub", workflowSha256: scheduleStatus(workspace, started).configDigest,
  automation: "One signed timer workflow, bounded one-turn no-tool occurrences. No HTTP requests after start. Local fixture key only.",
  build: Object.fromEntries(["studio/nativeWorkflow", "studio/taskQueueStore", "studio/nativeTaskSupervisor", "autonomy/scheduleStore", "cli"]
    .map(name => [name, hash(fileURLToPath(new URL(`../dist/${name}.js`, import.meta.url)))])), rows };
const log = event => { console.log(JSON.stringify({ utc: new Date().toISOString(), event, requests, completed: rows.length, dir })); };
const save = fields => writeFileSync(join(dir, "report.json"), JSON.stringify({ ...report, httpRequests: requests, ...fields }, null, 2) + "\n");
function ids() {
  const ledger = openLedger(workspace, { readonly: true });
  try { return ledger.db.prepare("SELECT task_id FROM task_queue ORDER BY created_ts").all().map(r => r.task_id); }
  finally { ledger.close(); }
}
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
      if (head.teardown) {
        assert.equal(head.teardown, "sealed", head.reason);
        assert.equal(head.state, "NOT_CHECKABLE", head.reason);
        assert.equal(head.attempt, 1);
        assert.ok(head.sessionId);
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
    assert.ok(Date.now() < (rows.at(-1)?.started ?? started) + (rows.length ? everyMs : 0) + 180_000, "Missing or stuck task");
    await delay(rows.length && Date.now() < rows.at(-1).started + everyMs - 30_000 ? 15000 : 2000);
  }
} catch (error) { save({ status: "incomplete", reason: error.message }); throw error; }
finally { await service.close(); }
const elapsedMs = Math.floor(performance.now() - monotonic);
assert.equal(requests, 0);
assert.equal(service.server.listening, false);
assert.ok(elapsedMs >= minElapsed && rows.at(-1).started - rows[0].started >= minElapsed);
for (const field of ["id", "occurrence", "sessionId", "eventId"]) assert.equal(new Set(rows.map(r => r[field])).size, maxRuns);
assert.deepEqual(ids(), rows.map(r => r.id));
for (const r of rows) assert.equal(store.read(r.id).digest, r.digest);
const proofs = await verifyAgentRuns(workspace, rows.map(r => r.sessionId), loadTrustContext(), (_, events) => {
  assert.equal(events.filter(e => e.event_type === "request/header").length, 1);
  assert.equal(events.filter(e => e.event_type === "tool/call").length, 0);
});
for (const proof of proofs) {
  assert.ok(proof.ok && proof.trustRoot.anchored && proof.integrityOk, JSON.stringify(proof.ledgerErrors.slice(0, 2)));
  assert.equal(proof.requests.length, 1);
  assert.equal(proof.requests[0].status, "reconstructed");
}
assert.equal(proofs.length, maxRuns);
save({ status: "passed", finished: Date.now(), elapsedMs, serverClosed: true, verifiedSessions: proofs.length });
log(short ? "smoke passed" : "six hours passed");
