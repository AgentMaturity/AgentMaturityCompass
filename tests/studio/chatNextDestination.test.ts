import { chmodSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { SessionService } from "../../src/session/sessionService.js";
import { nextAi, refusedChatRoutes, wordsDestination } from "../../src/studio/chatNext.js";
import { NativeTaskDescriptors, taskDescriptorSchema, visible, withName, type NativeTaskDescriptor } from "../../src/studio/nativeTaskDescriptors.js";
import { createNativeTaskService } from "../../src/studio/nativeTaskService.js";
import type { NativeTaskConfiguration } from "../../src/studio/nativeTaskTypes.js";
import { changeAboutYou } from "../../src/you/aboutYouStore.js";
import { governanceFixture, cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { chatNumber, PERSON } from "../helpers/aboutYouChat.js";

const LOADED_MS = 120_000;
afterEach(() => {
  cleanupGovernanceFixtures();
  vi.unstubAllEnvs();
});

test("suggest only the next available choice after a recorded failure and warn before copying online", async () => {
  clearAgentMarkersForTest();
  const { workspace } = governanceFixture();
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(process.env.HOME!, "credentials"));
  const session = new SessionService(workspace);
  session.open({ agentId: "default", harnessVersion: "chat", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
  const actor = { principalId: "session:LOCAL_USER:" + PERSON, agentId: "default", demo: false };
  const service = createNativeTaskService({ workspace });
  try {
    const descriptors = new NativeTaskDescriptors(workspace);
    const id = chatNumber(workspace, session.sessionId, PERSON, { provider: "openai", model: "original",
      lastFailure: { kind: "ai", code: "NO_CONTACT", revision: 1 } });
    const chat = descriptors.read(id)!;
    const config = await service.configuration(actor);
    const providers: NativeTaskConfiguration["providers"] = [
      { id: "stub", local: true, model: "fixed", credential: null },
      { id: "gemini", local: false, model: "required", credential: { ref: "GEMINI_API_KEY", configured: false, source: null } },
      { id: "ondevice", local: true, model: "required", credential: null },
      { id: "anthropic", local: false, model: "required", credential: { ref: "ANTHROPIC_API_KEY", configured: true, source: "env" },
        models: [{ id: "next", name: "Next" }] },
      { id: "ollama", local: true, model: "required", credential: null }
    ];
    const suggest = (changes: Partial<NativeTaskDescriptor> = {}) => nextAi(workspace, { ...chat, ...changes }, actor, { ...config, providers });
    expect(suggest()).toBeNull();
    changeAboutYou(PERSON, value => ({ ...value, order: [
      { provider: "ollama", model: "earlier" }, { provider: "openai", model: "original" },
      { provider: "unavailable", model: "absent" }, { provider: "stub", model: "demo" },
      { provider: "gemini", model: "unconfigured" }, { provider: "ondevice", model: "personal" },
      { provider: "anthropic", model: "retired" }, { provider: "anthropic", model: "next" },
      { provider: "ollama", model: "local" }
    ] }));
    session.startTurn({ trigger: "user" });
    session.recordUserMessage("Summarize the fictional shipment.");
    expect(suggest()).toBeNull();
    session.startStep();
    session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: "end_turn", content: "Recorded reply." });
    session.endStep({ stopReason: "end_turn", usage: null });
    session.endTurn({ reason: "complete" });
    session.sealTurn();
    session.close({ reason: "done" });
    expect(suggest()).toMatchObject({ provider: "anthropic", model: "next", name: "Claude", online: true,
      sentence: "It gets your messages and the finished answers of this chat. Your words will leave this computer." });
    expect(suggest({ tools: "web" })).toBeNull();
    expect(suggest({ tools: "workspace", toolsDigest: "changed" })).toBeNull();
    expect(suggest({ principalId: "demo" })).toBeNull();
    expect(suggest({ archivedAt: Date.now() })).toBeNull();
    expect(suggest({ continuedBy: "b".repeat(64) })).toBeNull();
    expect(suggest({ lastFailure: { kind: "ai", code: "NO_CONTACT", revision: 2 } })).toBeNull();
    expect(suggest({ sessionId: null })).toBeNull();
    expect(nextAi(workspace, chat, { ...actor, demo: true }, { ...config, providers })).toBeNull();
    expect(nextAi(workspace, chat, actor, { ...config, providers: providers.filter(row => row.local) }))
      .toMatchObject({ provider: "ollama", model: "local", online: false, sentence: "It gets your messages and the finished answers of this chat." });
    expect(wordsDestination(workspace, { ...chat, sessionId: null }, [], "chatgpt", "test")).toBeNull();
    expect(wordsDestination(workspace, chat, [], "chatgpt", "test")).toEqual({ online: true });
    expect(wordsDestination(workspace, chat, [], "ondevice", "test")).toEqual({ online: false });
    expect(refusedChatRoutes(workspace, ["stub", "ondevice", "chatgpt", "codex", "anthropic", "ollama"]).has("anthropic")).toBe(false);
    expect(descriptors.read(id)?.revision).toBe(1);
    expect(descriptors.list()).toHaveLength(1);
  } finally { await service.close(); }
}, LOADED_MS);

test("a changed descriptor cannot take a lease even if the original owner releases it", () => {
  const { workspace } = governanceFixture();
  const store = new NativeTaskDescriptors(workspace);
  const task = store.read(chatNumber(workspace, randomUUID()))!;
  const next = { ...task, updatedAt: task.updatedAt + 1, closed: true, archivedAt: task.updatedAt + 1 };
  store.lock(() => store.write(next));
  expect(() => store.claimLeasedRuntime(task)).toThrow("task changed before");
  const release = store.claimLeasedRuntime(next);
  release();
  expect(store.list()).toHaveLength(0);
  expect(store.list(true).map(row => row.taskId)).toEqual([task.taskId]);
}, LOADED_MS);

test("visibility follows the current owner and a computer-only sign-in never grants folder access", () => {
  const { workspace } = governanceFixture();
  const store = new NativeTaskDescriptors(workspace);
  const task = store.read(chatNumber(workspace, randomUUID()))!;
  const actor = { principalId: task.principalId, agentId: task.agentId, demo: false };
  const folder = { ...task, tools: "workspace" as const, toolsDigest: "1".repeat(64), approvalMode: "default" as const };
  const local = { ...actor, thisComputer: true as const };
  expect(visible(local, task)).toBe(true);
  expect(visible(local, folder)).toBe(false);
  expect(visible(local, { ...task, detached: true })).toBe(false);
  expect(visible({ ...actor, agentId: "other" }, task)).toBe(false);
  expect(visible({ ...actor, principalId: "another" }, task)).toBe(false);
  expect(visible({ ...actor, demo: true }, task)).toBe(false);
  expect(visible({ ...actor, demo: true }, { ...task, demo: true })).toBe(true);
  expect(withName(withName(task, "a".repeat(120)), undefined)).toEqual(task);
  const leaseId = "lease_" + "a".repeat(32);
  expect(taskDescriptorSchema.safeParse({ ...folder, retiringLeaseIds: [leaseId] }).success).toBe(true);
  for (const invalid of [
    { ...folder, retiringLeaseIds: [leaseId, leaseId] }, { ...folder, retiringLeaseIds: [leaseId], leaseId },
    { ...task, retiringLeaseIds: [leaseId] }, { ...folder, detached: true }, { ...folder, demo: true },
    { ...task, approvalMode: "default" }, { ...task, tools: "web", provider: "anthropic", leaseId },
    { ...task, tools: "web", provider: "anthropic", detached: true }, { ...task, tools: "web" },
    { ...task, dispatchSession: { digest: "a".repeat(64) } }, { ...task, detached: true, provider: "chatgpt" },
    { ...task, archivedAt: task.createdAt }, { ...task, closed: true, archivedAt: task.createdAt - 1 },
    { ...task, closed: true, archivedAt: task.updatedAt + 1 }
  ]) expect(taskDescriptorSchema.safeParse(invalid).success).toBe(false);
  expect(taskDescriptorSchema.safeParse({ ...task, tools: "web", provider: "anthropic" }).success).toBe(true);
  if (process.getuid?.() !== 0) {
    chmodSync(store.directory, 0o500);
    try { expect(() => store.claimLeasedRuntime(task)).toThrow("could not reserve"); }
    finally { chmodSync(store.directory, 0o700); }
  }
}, LOADED_MS);
