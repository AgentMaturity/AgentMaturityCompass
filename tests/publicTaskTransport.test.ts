import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { afterEach, expect, test } from "vitest";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "./helpers/publicTaskHttpFixture.js";

const fixtures: PublicTaskFixture[] = [];
async function fixture(backend: "sqlite" | "jsonl" = "sqlite") {
  const f = await publicTaskHttpFixture("success", backend); fixtures.push(f); return f;
}
afterEach(async () => { for (const f of fixtures.splice(0).reverse()) await f.close(); });

test("actual authenticated HTTP refuses ambiguous query selection before native admission or controls", async () => {
  const f = await fixture(), input = f.input();
  for (const query of ["?agentId=default", "?workspace=other", "?x=1&x=2"]) {
    const result = await f.request(`/api/v1/native-tasks${query}`, { body: input });
    expect(result.status).toBe(400); expect(result.body.code).toBe("NATIVE_QUERY_INVALID");
  }
  for (const query of ["agentId=default&agentId=other", "agentId=default&cursor=0", "nativeCsrfToken=private"]) {
    expect((await f.request(`/api/v1/native-tasks/options?${query}`)).status).toBe(400);
  }
  expect((await f.request("/api/v1/native-tasks", { body: input, headers: { "x-amc-native-csrf": undefined } })).status).toBe(403);
  expect((await f.request("/api/v1/native-tasks", { body: input, identity: "viewer" })).status).toBe(403);
  const admission = await f.request("/api/v1/native-tasks", { body: input }); expect(admission.status).toBe(202);
  const task = await f.settle(admission.body.data.taskId), before = f.history(task.sessionId!).events;
  expect(task.history).toMatchObject({ status: "authenticated", backend: "sqlite" });
  for (const query of ["agentId=default&agentId=other", "agentId=default&cursor=0&cursor=1", "agentId=default&command=whoami"]) {
    expect((await f.request(`/api/v1/native-tasks/${task.taskId}?${query}`)).status).toBe(400);
  }
  for (const action of ["turn", "cancel", "release", "resume", "verify", "archive"]) {
    const body = action === "turn" ? { clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Not admitted." } : { expectedRevision: 1 };
    const denied = await f.request(`${f.taskPath(task.taskId, action)}&agentId=other`, { body });
    expect(denied.status).toBe(400); expect(denied.body.code).toBe("NATIVE_QUERY_INVALID");
    expect((await f.request(f.taskPath(task.taskId, action), { identity: "other", body })).status).toBe(404);
  }
  expect(f.history(task.sessionId!).events).toEqual(before);
}, 60_000);

test("actual HTTP admitted follow-up lost acknowledgement remains exact across restart and stale controls refuse", async () => {
  const f = await fixture();
  const start = await f.request("/api/v1/native-tasks", { body: f.input() });
  let task = await f.settle(start.body.data.taskId);
  const original = { clientRequestId: randomUUID(), expectedRevision: task.revision, prompt: "An admitted follow-up whose response is discarded." };
  const lost = await f.request(f.taskPath(task.taskId, "turn"), { body: original }); expect(lost.status).toBe(202);
  task = await f.settle(task.taskId); const before = f.history(task.sessionId!).events;
  expect(before.filter(row => row.event_type === "request/header")).toHaveLength(2);
  const replay = await f.request(f.taskPath(task.taskId, "turn"), { body: original });
  expect(replay.status).toBe(202); expect(replay.body.data.revision).toBe(2);
  const conflict = await f.request(f.taskPath(task.taskId, "turn"), { body: { ...original, prompt: "Changed body must not run." } });
  expect(conflict.status).toBe(409); expect(conflict.body.code).toBe("NATIVE_REQUEST_CONFLICT");
  for (const action of ["cancel", "release", "resume", "verify", "archive"]) {
    const stale = await f.control(task.taskId, action, 1);
    expect(stale.status).toBe(409); expect(stale.body.code).toBe("NATIVE_STALE_REVISION");
  }
  expect(f.history(task.sessionId!).events).toEqual(before);
  expect((await f.control(task.taskId, "release", 2)).status).toBe(200);
  await f.restart(); const cold = await f.poll(task.taskId);
  expect(cold.task.history.status).toBe("authenticated"); expect(cold.events.some(e => e.text === original.prompt)).toBe(true);
  const coldBefore = f.history(task.sessionId!).events;
  expect((await f.request(f.taskPath(task.taskId, "turn"), { body: original })).status).toBe(202);
  expect(f.history(task.sessionId!).events).toEqual(coldBefore);
}, 60_000);

test("JSONL HTTP cold history grants only eligible explicit recovery and withdraws displays after tampering", async () => {
  const f = await fixture("jsonl");
  const admitted = await f.request("/api/v1/native-tasks", { body: f.input() });
  let task = await f.settle(admitted.body.data.taskId);
  const released = await f.control(task.taskId, "release", task.revision); expect(released.status).toBe(200);
  await f.restart(); task = (await f.poll(task.taskId)).task;
  expect(task.history.backend).toBe("jsonl"); expect(task.canResume).toBe(true);
  expect(task.recovery).toMatchObject({ eligible: true, state: "ready" });
  const before = f.jsonlBytes();
  const resumed = await f.control(task.taskId, "resume", task.revision);
  expect(resumed.status).toBe(200); expect(resumed.body.data.state).toBe("idle"); expect(resumed.body.data.sessionId).toBe(task.sessionId);
  expect(f.jsonlBytes().subarray(0, before.length)).toEqual(before);
  expect(f.history(task.sessionId!).events.filter(row => row.event_type === "request/header")).toHaveLength(1);
  // A released-then-resumed session is not sealed, so verification fails (P0-14 8c4bc10ec, P0-57 bcaac341c). Loss of
  // authentic history withdraws every display, but never softens that failed verdict (P0-62 a207d1606).
  const verify = await f.control(task.taskId, "verify", task.revision);
  expect(verify.body.data.verification, JSON.stringify(verify.body)).toBe("failed");
  const path = join(f.workspace, ".amc/jsonl/events.jsonl"), authentic = f.jsonlBytes();
  const lines = authentic.toString("utf8").trimEnd().split("\n"); const row = JSON.parse(lines[0]!); row.writer_sig = "unsigned"; lines[0] = JSON.stringify(row);
  try {
    writeFileSync(path, lines.join("\n") + "\n"); await new Promise(done => setTimeout(done, 300));
    const invalid = await f.poll(task.taskId, task.nextCursor);
    expect(invalid.task.history.status).toBe("unavailable"); expect(invalid.task.verification).toBe("failed");
    expect(invalid.events).toEqual([]); expect(invalid.task.approvals).toEqual([]); expect(invalid.task.validationOutputs).toEqual([]);
    expect(invalid.task.canResume).toBe(false); expect(invalid.truncated).toBe(true);
  } finally { writeFileSync(path, authentic); }
  expect((await f.poll(task.taskId)).task.history.status).toBe("authenticated");
}, 60_000);

// Opt-in real-browser scenario: registered only with AMC_PUBLIC_TASK_BROWSER=1 on darwin so the mandatory profile never reports it as skipped.
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1" && process.platform === "darwin") test("real Chromium public validation, lost-ACK and evidence reconnect controls", async () => {
  const { chromium, expect: browserExpect } = await import("@playwright/test");
  const { runPublicTaskBrowser } = await import("./e2e/public-task-transport-browser.mjs");
  const browser = await chromium.launch({ headless: true,
    ...(process.env.AMC_TEST_BROWSER_EXECUTABLE ? { executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE } : {}) });
  try { await runPublicTaskBrowser({ browser, expect: browserExpect.configure({ timeout: 15_000 }), createFixture: publicTaskHttpFixture }); }
  finally { await browser.close(); }
}, 240_000);

test("an HTTP verifier label is withdrawn on evidence loss and is not restored by a metadata read", async () => {
  const f = await fixture("jsonl");
  const start = await f.request("/api/v1/native-tasks", { body: f.input("Closed task verification freshness.") });
  const task = await f.settle(start.body.data.taskId);
  const verified = await f.control(task.taskId, "verify", task.revision);
  expect(verified.status).toBe(200);
  // The fixture pins no monitor key, so the intact run is untrusted, never verified (P0-51).
  expect(verified.body.data.verification, JSON.stringify(verified.body)).toBe("failed");
  expect(verified.body.data.error).toContain("NOT PINNED: the recorded evidence is internally consistent");
  const path = join(f.workspace, ".amc/jsonl/events.jsonl"), original = f.jsonlBytes();
  try {
    writeFileSync(path, Buffer.concat([original, Buffer.from('{"torn":')]));
    const unavailable = await f.poll(task.taskId, verified.body.data.nextCursor);
    expect(unavailable.task.history.status).toBe("unavailable");
    // A later read never softens a failed verdict (P0-62 a207d1606).
    expect(unavailable.task.verification).toBe("failed"); expect(unavailable.events).toEqual([]);
  } finally { writeFileSync(path, original); }
  const restored = await f.poll(task.taskId);
  expect(restored.task.history.status).toBe("authenticated"); expect(restored.task.verification).toBe("failed");
  // With the operator's pin the same run verifies; that positive label is withdrawn on evidence loss, and a metadata
  // read of the restored history does not bring it back.
  process.env.AMC_EXPECTED_MONITOR_FINGERPRINT = createHash("sha256").update(readFileSync(join(f.workspace, ".amc/keys/monitor_ed25519.pub"))).digest("hex");
  await f.restart();
  const pinned = await f.control(task.taskId, "verify", restored.task.revision);
  expect(pinned.body.data.verification, JSON.stringify(pinned.body)).toMatch(/^(externally-anchored|anchored-prefix)$/);
  try {
    writeFileSync(path, Buffer.concat([original, Buffer.from('{"torn":')]));
    const lost = await f.poll(task.taskId, pinned.body.data.nextCursor);
    expect(lost.task.history.status).toBe("unavailable"); expect(lost.task.verification).toBe("not-verified");
  } finally { writeFileSync(path, original); }
  const reread = await f.poll(task.taskId);
  expect(reread.task.history.status).toBe("authenticated"); expect(reread.task.verification).toBe("not-verified");
}, 60_000);

test.each(["deny", "cancel"])("a second person's Studio stream learns of a chat approval without the call · %s", async action => {
  const f = await publicTaskHttpFixture("success", "sqlite", { fileCheck: true });
  fixtures.push(f);
  const config = defaultToolsConfig();
  config.tools.allowedTools = config.tools.allowedTools.filter(tool => tool.name === "fs.write");
  initToolsConfig(f.workspace, config);
  const setup = await f.request("/api/v1/native-tasks/options?agentId=default");
  const stop = new AbortController();
  const response = await fetch(f.base + "/events/org", { headers: { cookie: f.identities.ada!.cookie }, signal: stop.signal });
  expect(response.status).toBe(200);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let events = "";
  const watch = (async () => {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      events += chunk.value;
    }
  })().catch(() => {});
  try {
    const start = await f.request("/api/v1/native-tasks", { body: {
      ...f.input(JSON.stringify({ tool: "fs.write", arguments: { path: "workspace/output/receipt.txt", content: "recorded" } })),
      tools: "workspace", toolsDigest: setup.body.data.scope.digest
    } });
    expect(start.status).toBe(202);
    const taskId = start.body.data.taskId;
    await expect.poll(async () => (await f.poll(taskId)).task.approvals.length, { timeout: 15000, interval: 100 }).toBe(1);
    await expect.poll(() => events, { timeout: 2000, interval: 25 }).toContain("event: APPROVAL_REQUEST_CREATED");
    const { task } = await f.poll(taskId);
    const id = task.approvals[0]!.approvalRequestId;
    if (action === "deny") {
      const denied = await f.request("/approvals/" + id + "/deny?agentId=default", { identity: "ada", body: { reason: "Review later" } });
      expect(denied.status).toBe(200);
    } else {
      const stopped = await f.request(f.taskPath(taskId, "cancel"), { body: { expectedRevision: task.revision } });
      expect(stopped.status).toBeLessThan(300);
    }
    await expect.poll(() => events, { timeout: 2000, interval: 25 }).toContain(action === "deny" ? "event: APPROVAL_DENIED" : "event: APPROVAL_CANCELLED");
    expect(events).not.toMatch(/receipt\.txt|fs\.write|Review later/);
    expect(events).not.toContain(id);
  } finally { stop.abort(); await watch; }
}, 60000);
