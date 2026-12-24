/** The whole way in the compiled program: the page's routes, Studio's service, the process of the chat, and its signed record. */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type * as RouterModule from "../../src/api/aboutYouRouter.js";
import type { NativeTaskApiContext } from "../../src/api/nativeTasksRouter.js";
import { holdsAboutYou } from "../../src/prompt/context/aboutYouContext.js";
import type * as VaultModule from "../../src/vault/vault.js";
import type * as ServiceModule from "../../src/studio/nativeTaskService.js";
import type { NativeTaskActor, NativeTaskService, NativeTaskView } from "../../src/studio/nativeTaskTypes.js";
import { trialContext, trialReview } from "../../src/studio/nativeTrial.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { givenMessages, PERSON } from "../helpers/aboutYouChat.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { callRoute } from "../helpers/routeCall.js";

const pass = "about-you-process-fixture";
const me: NativeTaskActor = { principalId: `session:LOCAL_USER:${PERSON}`, agentId: "default", demo: false };
let createService: typeof ServiceModule.createNativeTaskService, route: typeof RouterModule.handleAboutYouRoute, unlock: typeof VaultModule.unlockVault, lock: typeof VaultModule.lockVault;
beforeAll(async () => {
  const built = async <T>(file: string): Promise<T> => {
    if (!existsSync(resolve(file))) throw new Error("Build AMC before this test.");
    return await import(pathToFileURL(resolve(file)).href) as T;
  };
  ({ createNativeTaskService: createService } = await built<typeof ServiceModule>("dist/studio/nativeTaskService.js"));
  ({ unlockVault: unlock, lockVault: lock } = await built<typeof VaultModule>("dist/vault/vault.js"));
  ({ handleAboutYouRoute: route } = await built<typeof RouterModule>("dist/api/aboutYouRouter.js"));
}, 120_000);

let project = "", home = "", service: NativeTaskService | null = null;
beforeEach(() => {
  clearAgentMarkersForTest();
  home = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-home-")));
  mkdirSync(join(home, ".amc"), { mode: 0o700 });
  vi.stubEnv("AMC_HOME", join(home, ".amc"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", pass);
  project = realpathSync(mkdtempSync(join(tmpdir(), "amc-you-project-")));
  initWorkspace({ workspacePath: project, trustBoundaryMode: "isolated" });
  // As Studio does it: one environment names AMC's folder for the page's routes and for the chat's own process.
  service = createService({ workspace: project,
    environment: { HOME: home, AMC_HOME: join(home, ".amc"), PATH: process.env.PATH, AMC_VAULT_PASSPHRASE: pass, AMC_TRUST_WORKSPACE: "1",
      AMC_EXPECTED_MONITOR_FINGERPRINT: sha256Hex(readFileSync(join(project, ".amc", "keys", "monitor_ed25519.pub"))) } });
}, 120_000);
afterEach(async () => {
  await service?.close();
  lockVault(project); lock(project); vi.unstubAllEnvs();
  for (const dir of [project, home]) rmSync(dir, { recursive: true, force: true });
}, 120_000);

const page = async (method: string, path: string, body?: unknown) => {
  const context = { workspace: project, nativeTasks: { principalId: me.principalId } as NativeTaskApiContext };
  const { status, json } = await callRoute((pathname, verb, req, res) => route(pathname, verb, req, res, context), project, method, `/api/v1/about-you${path}`, body);
  expect(status, json?.error).toBe(200);
  return json!.data;
};
async function answered(taskId: string): Promise<NativeTaskView> {
  let task = service!.poll(me, taskId).task;
  await vi.waitFor(() => { task = service!.poll(me, taskId).task; expect(["idle", "failed"]).toContain(task.state); }, { timeout: 100_000, interval: 50 });
  expect([task.state, task.error]).toEqual(["idle", null]);
  return task;
}

test("a line written on the page reaches the AI, a deleted one is gone from the next message, and the chat still verifies", async () => {
  const { lines: [line] } = await page("POST", "/lines", { kind: "answers", text: "Short answers first." });
  const { taskId } = await service!.start(me, { agentId: "default", clientRequestId: randomUUID(), provider: "stub", tools: "none", prompt: "hello", maxSteps: 2, maxTokens: 64 });
  let task = await answered(taskId);
  await page("DELETE", `/lines/${line.id}`, {});
  await service!.turn(me, taskId, { clientRequestId: randomUUID(), expectedRevision: task.revision, prompt: "hello again" });
  task = await answered(taskId);
  expect(await page("GET", `/used?chat=${taskId}`)).toEqual({ turns: [
    { turn: 1, lines: [{ id: line.id, kind: "answers", text: "Short answers first." }] },
    { turn: 2, lines: [] }
  ] });
  expect(await service!.verify(me, taskId, task.revision)).toMatchObject({ state: "closed", verification: "externally-anchored", error: null });
}, 240_000);

test("an example that the person reviews while they build an agent gets no lines", async () => {
  await page("POST", "/lines", { kind: "answers", text: "Short answers first." });
  const request = { agentId: "default", clientRequestId: randomUUID(), provider: "stub", tools: "none", prompt: "hello", maxSteps: 1, maxTokens: 1024 } as const;
  const digest = "3".repeat(64);
  const binding = trialReview(me, request, { contextDigest: trialContext(project, "default", "stub").contextDigest, projectId: `a4p_${"a".repeat(32)}`,
    headDigest: digest, headSeq: 2, answersDigest: digest, packDigest: null, connection: "sample" });
  const { taskId } = await service!.start(me, request, { binding, assertCurrent: () => undefined });
  await vi.waitFor(() => expect(service!.poll(me, taskId).task.state).toBe("closed"), { timeout: 100_000, interval: 50 });
  const given = givenMessages(project, service!.poll(me, taskId).task.sessionId!);
  expect(given).toContain("hello");
  expect(given.some(holdsAboutYou)).toBe(false);
}, 240_000);

test("a private chat gets no lines, and its record says that it is private", async () => {
  unlock(project, pass); // as Studio does it when it starts
  await page("POST", "/lines", { kind: "answers", text: "Short answers first." });
  const { taskId } = await service!.start({ ...me, pageChat: true }, { agentId: "default", clientRequestId: randomUUID(), provider: "stub", tools: "none", prompt: "hello", maxSteps: 1, maxTokens: 64,
    settings: { "chat.private": true } });
  const task = await answered(taskId), given = givenMessages(project, task.sessionId!);
  expect(task.settings).toEqual({ "chat.private": true });
  expect(given).toContain("hello");
  expect(given.some(holdsAboutYou)).toBe(false);
}, 240_000);
