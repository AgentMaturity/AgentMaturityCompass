/** Real records of chats, as the engine leaves them. It only writes; the test makes the folder and removes it. */
import { writeFileSync } from "node:fs";
import { encryptExistingLedger } from "../../src/ledger/encryption/encryptMigration.js";
import YAML from "yaml";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../../src/ops/policy.js";
import { recordDeliveredContext } from "../../src/prompt/context/nativeCompositionContext.js";
import { LoopInbox } from "../../src/agent/inbox.js";
import { SessionService } from "../../src/session/sessionService.js";
import { saveChatSettings, type ChatSettings } from "../../src/setup/nativeChatInput.js";

export interface RecordedChat {
  readonly settings?: ChatSettings;
  readonly provider?: string;
  readonly model?: string;
  /** Where its AI was asked, when that is no usual address. */
  readonly address?: string;
  /** `active` leaves it open, as in another window; the test closes what comes back. */
  readonly end?: "released" | "active" | "sealed";
  /** The AI thought before it answered. */
  readonly thought?: string;
  readonly contextNote?: string;
  /** The chat that this one is a copy of. */
  readonly parent?: string;
  /** What one tool gave back. */
  readonly result?: string;
}

/** One question and its answer. */
export function seedChat(project: string, sessionId: string, question: string, answer: string, more: RecordedChat = {}): SessionService {
  const session = new SessionService(project);
  session.open({ sessionId, agentId: "default", harnessVersion: "recorded", compositionDigest: "composition", policyDigest: "policy",
    ...(more.parent === undefined ? {} : { parent: { sessionId: more.parent, finalEventHash: "a".repeat(64), seq: 1 } }) });
  new LoopInbox(session, () => {}).insert("next-turn", question, "followup", { wake: true, demotedFrom: null });
  session.startTurn({ trigger: "user" }); session.startStep();
  session.recordUserMessage(question);
  if (more.contextNote) recordDeliveredContext(session, session.recordUserMessage(more.contextNote), { turn: 1, step: 1 });
  const route = { providerId: more.provider ?? "anthropic", model: more.model ?? "claude-opus-5", encoderId: "anthropic-messages", encoderVersion: 1 };
  session.recordRequestHeader({ ...route, params: {}, systemPromptEventId: "prompt", toolSchema: null,
    ...(more.address === undefined ? {} : { physicalRoute: { ...route, schemaVersion: 1 as const, protocol: "anthropic-messages", baseUrl: more.address, adapterId: route.providerId, adapterVersion: 1, routeConfigDigest: "a".repeat(64) } }),
    projectionCutoffEventId: "cutoff", projectionDigest: "projection", sourceEventIds: [], requestBytes: "bytes" });
  if (more.thought !== undefined) session.recordAssistantBlock({ blockIndex: 0, blockKind: "thinking", stopReason: null, content: more.thought });
  if (more.result !== undefined) {
    session.recordToolCall({ toolCallId: "call-1", toolName: "read", dispatch: "native", parentToken: null, args: "{}" });
    session.recordToolResult({ toolCallId: "call-1", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: more.result });
  }
  session.recordAssistantBlock({ blockIndex: 1, blockKind: "text", stopReason: "end_turn", content: answer });
  session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn();
  if (more.settings !== undefined) saveChatSettings(project, sessionId, more.settings);
  if (more.end === "sealed") { session.close({ reason: "completed" }); session.disposeWithoutClosing(); }
  else if (more.end !== "active") session.releaseWithoutClosing();
  return session;
}

export async function protectChatRecords(project: string): Promise<void> {
  const { opsPolicy } = loadOpsPolicy(project);
  writeFileSync(opsPolicyPath(project), YAML.stringify({ opsPolicy: { ...opsPolicy,
    encryption: { ...opsPolicy.encryption, protectedLedger: true }, backups: { ...opsPolicy.backups, requireEncryptedBackups: false } } }));
  signOpsPolicy(project);
  await encryptExistingLedger(project);
}
