import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { chatDraft, personalChat } from "../../src/studio/chatDraft.js";
import { NativeTaskDescriptors, nativeTaskId, taskBodyHash, type NativeTaskDescriptor } from "../../src/studio/nativeTaskDescriptors.js";
import { loadVerifiedToolsConfigSnapshot } from "../../src/toolhub/toolhubValidators.js";
import { textStep } from "../helpers/agentLoopHarness.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { loadStep, skillChat, skillChatWorkspace, type SkillChatWorkspace } from "../helpers/skillChat.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
const actor = { principalId: "session:LOCAL_USER:writer", agentId: "default", demo: false };
let fixture: SkillChatWorkspace, workspace: string;
beforeEach(() => {
  clearAgentMarkersForTest();
  fixture = skillChatWorkspace();
  workspace = fixture.workspace;
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(workspace, "credentials.json"));
  pinWorkspaceMonitor(workspace);
}, LOADED_MS);
afterEach(() => fixture.remove());

function descriptor(sessionId: string, prompts: string[]): NativeTaskDescriptor {
  const toolsDigest = loadVerifiedToolsConfigSnapshot(workspace).digestSha256;
  const settings = { agentId: actor.agentId, provider: "stub", tools: "workspace", toolsDigest, maxSteps: 4, maxTokens: 256 } as const;
  const submissions = prompts.map((prompt, index) => {
    const clientRequestId = randomUUID();
    return { clientRequestId, revision: index + 1, bodyHash: taskBodyHash({ ...settings, clientRequestId, prompt }) };
  });
  return { kind: "amc/studio-native-task/v1", taskId: nativeTaskId(actor.principalId, submissions[0]!.clientRequestId),
    ...actor, ...settings, sessionId, model: null, createdAt: 1, updatedAt: 2, revision: prompts.length,
    pendingTurn: false, closed: false, submissions };
}

test("only the original person can recover a finished draft, with the first prompt and final answer", async () => {
  const marker = "\n\nAttached UTF-8 text (reference data included in this prompt, not separate uploaded objects):\n";
  const prompts = ["Read this" + marker + JSON.stringify([{ name: "note.txt", text: "private attachment" }]), "Shorter"];
  const { sessionId } = await skillChat(workspace, [textStep("Long first answer"), textStep("Final answer")], prompts);
  const chat = descriptor(sessionId, prompts);
  new NativeTaskDescriptors(workspace).write(chat);
  expect(personalChat(workspace, chat.taskId, actor)?.sessionId).toBe(sessionId);
  expect(personalChat(workspace, chat.taskId, { ...actor, principalId: "other" })).toBeNull();
  expect(personalChat(workspace, chat.taskId, { ...actor, thisComputer: true })).toBeNull();
  expect(chatDraft(workspace, chat)).toMatchObject({ firstQuestion: "Read this", lastAnswer: "Final answer",
    answerSha256: createHash("sha256").update("Final answer").digest("hex"), revision: 2,
    folder: { label: basename(workspace), toolsDigest: chat.toolsDigest }, skills: [] });
  expect(chatDraft(workspace, { ...chat, toolsDigest: "0".repeat(64) })?.folder).toBeNull();
  expect(chatDraft(workspace, { ...chat, pendingTurn: true })).toBeNull();
  expect(chatDraft(workspace, { ...chat, sessionId: null })).toBeNull();
}, LOADED_MS);

test("a slash command needs the matching submission, and a changed skill needs review", async () => {
  const prompts = ["/plain revise this"];
  const { sessionId } = await skillChat(workspace, [textStep("Revised.")], prompts);
  const chat = descriptor(sessionId, prompts);
  const draft = chatDraft(workspace, chat);
  expect(draft).toMatchObject({ firstQuestion: prompts[0], lastAnswer: "Revised.", skills: [{ name: "plain" }] });
  expect(chatDraft(workspace, descriptor(sessionId, ["/plain another request"]))).toBeNull();
  const skill = draft!.skills[0]!;
  expect(skill.review).toBeUndefined();
  appendFileSync(join(workspace, ".amc", "skills", "plain", "SKILL.md"), "Changed.\n");
  expect(chatDraft(workspace, chat)?.skills).toEqual([{ ...skill, review: true }]);
}, LOADED_MS);

test("a successful skill tool call preserves the person's own text, including a literal attachment heading", async () => {
  const prompt = "Explain\n\nAttached UTF-8 text (reference data included in this prompt, not separate uploaded objects):\nwords";
  const { sessionId } = await skillChat(workspace, [loadStep("read", "strict"), textStep("Done.")], [prompt]);
  expect(chatDraft(workspace, descriptor(sessionId, [prompt]))).toMatchObject({
    firstQuestion: prompt, lastAnswer: "Done.", skills: [{ name: "strict", digest: expect.stringMatching(/^[a-f0-9]{64}$/) }]
  });
}, LOADED_MS);
