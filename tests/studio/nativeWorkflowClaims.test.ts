import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { Command } from "commander";
import { afterEach, expect, test, vi } from "vitest";
import { registerNativeScheduleCommands } from "../../src/cli-native-schedule-commands.js";
import { readSchedules, saveSchedules, scheduleStatus } from "../../src/autonomy/scheduleStore.js";
import { issueWorkflowPermit } from "../../src/autonomy/workflowPermit.js";
import { NativeTaskDescriptors } from "../../src/studio/nativeTaskDescriptors.js";
import { createNativeTaskService } from "../../src/studio/nativeTaskService.js";
import { workflowRunner } from "../../src/studio/nativeWorkflow.js";
import { taskQueue } from "../../src/studio/taskQueueStore.js";
import { a4Workspace } from "../a4/a4Harness.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
  vi.unstubAllEnvs();
});

function setup(kind: "event" | "timer", followUp?: { afterMs: number; prompt: string }) {
  clearAgentMarkersForTest();
  const { workspace, owner } = a4Workspace({ solo: true });
  pinWorkspaceMonitor(workspace);
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(dirname(workspace), "credentials"));
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  const id = "inventory";
  const definition = { id, goal: "Count two fictional apples.", runAs: "default", everyMs: 60000, maxRounds: 1,
    dispatch: { kind, ownerUserId: owner.userId, provider: "stub", maxTokens: 128, maxRuns: 1,
      expiresTs: Date.now() + 600000, ...(followUp ? { followUp } : {}) } };
  saveSchedules(workspace, [definition]);
  const config = readSchedules(workspace);
  if (!config.ok) throw new Error(config.reason);
  // Take one scheduling interval at a time, before a worker can start the next turn.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const service = createNativeTaskService({ workspace, environment: { ...process.env, AMC_DETACHED_TASKS: "1", AMC_UNSAFE_UNCONFINED_SHELL: "0" } });
  const queue = taskQueue(workspace), descriptors = new NativeTaskDescriptors(workspace);
  const recovery = workflowRunner(workspace, queue, service, descriptors, () => { throw new Error("No new admissions during recovery"); });
  const status = () => scheduleStatus(workspace, Date.now()).schedules[0]!;
  return { workspace, id, digest: config.digest, queue, descriptors, service, recovery, status, definition };
}

test("a private event permission admits one fixed job and the same delivery returns its first task", async () => {
  const { workspace, id, digest, queue, descriptors, service, recovery, status, definition } = setup("event");
  try {
    const io = { log: vi.fn(), fail: vi.fn(), error: vi.fn() };
    const run = (...args: string[]) => {
      const program = new Command();
      registerNativeScheduleCommands(program, io, { workspace: () => workspace });
      return program.parseAsync(["native-schedule", ...args], { from: "user" });
    };
    await run("list");
    expect(JSON.stringify(io.log.mock.calls)).toContain(definition.dispatch.ownerUserId);
    const key = (file: string) => run("trigger-key", id, "--expect-digest", digest, "--out", file);
    await key(join(workspace, "private"));
    expect(io.error).toHaveBeenCalledWith(expect.stringContaining("outside this workspace"));
    const path = join(dirname(workspace), "private");
    await key(path);
    expect(io.fail).toHaveBeenCalledOnce();
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const token = readFileSync(path, "utf8").trim();
    expect(JSON.stringify(io.log.mock.calls).includes(token)).toBe(false);
    const trigger = service.triggerWorkflow!;
    await expect(trigger("absent", token)).rejects.toMatchObject({ code: "NATIVE_WORKFLOW_REFUSED" });
    await expect(trigger(id, "invalid")).rejects.toThrow("permission is unavailable");
    const taskId = await trigger(id, token);
    expect(await trigger(id, token)).toBe(taskId);
    const head = queue.read(taskId)!;
    expect(head.admission).toMatchObject({ scheduleId: id, workflow: { ordinal: 1, configDigest: digest },
      input: { prompt: definition.goal, tools: "none", maxSteps: 1, maxTokens: 128, detached: true } });
    expect(JSON.stringify(head).includes(token)).toBe(false);
    expect(descriptors.read(taskId)?.detached).toBe(true);
    expect(recovery.authorize(head)).toBeUndefined();
    expect(() => recovery.finish(head)).toThrow("cannot start");
    for (const change of [{ principalId: "session:LOCAL_USER:other" }, { workflow: undefined },
      { input: { ...head.admission.input, input: undefined, prompt: "Changed" } },
      { workflow: { ...head.admission.workflow!, permit: undefined } }]) {
      expect(() => recovery.authorize({ ...head, admission: { ...head.admission, ...change } })).toThrow("cannot start");
    }
    const claimed = queue.advance(head, "CLAIMED");
    const running = queue.advance(claimed, "RUNNING", { sessionId: "session-inventory", epoch: 1 });
    expect(recovery.authorize(running)).toBeUndefined();
    queue.advance(running, "NOT_CHECKABLE", { teardown: "sealed" });
    recovery.tick();
    recovery.tick();
    await recovery.drained();
    expect(status().lastOutcome).toMatchObject({ ok: true, outcome: "completed", sessionId: "session-inventory" });
    const second = issueWorkflowPermit(workspace, id, digest);
    await expect(trigger(id, second.token)).rejects.toMatchObject({ code: "NATIVE_WORKFLOW_REFUSED" });
    expect(await trigger(id, token)).toBe(taskId);
  } finally { await service.close(); }
}, LOADED_MS);

test("a timer authorizes only the signed delayed follow-up and starts one attempt", async () => {
  const followUp = { afterMs: 60000, prompt: "Now check the result." };
  const { service, descriptors, queue, recovery } = setup("timer", followUp);
  try {
    vi.advanceTimersByTime(1500);
    const tasks = descriptors.list();
    expect(tasks).toHaveLength(1);
    const head = queue.read(tasks[0]!.taskId)!;
    expect(head).toMatchObject({ attempt: 1, admission: { workflow: { followUpMs: 60000, ordinal: 1 } } });
    expect(recovery.authorize(head)).toEqual(followUp);
    const workflow = { ...head.admission.workflow!, followUpMs: 120000 };
    expect(() => recovery.authorize({ ...head, admission: { ...head.admission, workflow } })).toThrow("cannot start");
  } finally { await service.close(); }
}, LOADED_MS);

test("a timer refuses a follow-up past expiry and suppresses repeated warnings", async () => {
  const { service, descriptors, recovery, status } = setup("timer", { afterMs: 900000, prompt: "Late follow-up." });
  const warning = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    recovery.tick();
    await recovery.drained();
    const later = Date.now() + 5000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    recovery.tick();
    await recovery.drained();
    expect(warning.mock.calls.filter(([line]) => String(line).includes("could not be scheduled"))).toHaveLength(1);
    expect(descriptors.list()).toHaveLength(0);
    expect(status().lastOutcome).toBeNull();
  } finally { await service.close(); }
}, LOADED_MS);
