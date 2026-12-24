import type { IncomingMessage } from "node:http";
import { basename } from "node:path";
import type { NativeTaskApiContext } from "../api/nativeTasksRouter.js";
import { projectSessionUpdates } from "../acp/acpProjection.js";
import { redactSdkText } from "../sdk/amcEvidence.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import { listSkills } from "../skills/skillDesk.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { agentMarker } from "../vault/operatorContext.js";
import { isDirectPerson } from "./directPerson.js";
import { NativeTaskDescriptors, taskBodyHash, visible, type NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { authenticatedHistory } from "./nativeTaskProjection.js";
import type { NativeTaskActor } from "./nativeTaskTypes.js";

export function directChatPerson(req: IncomingMessage, native?: NativeTaskApiContext): boolean {
  return agentMarker() === null && directChatSession(req, native);
}

export function directChatSession(req: IncomingMessage, native?: NativeTaskApiContext): boolean {
  const auth = native?.currentAuth?.();
  if (!native || native.demo || !auth?.userId || !auth.nativeCsrfToken || auth.agentId || auth.isAdmin
    || auth.userId === "local-demo" || native.principalId !== "session:LOCAL_USER:" + auth.userId) return false;
  const person = { authSource: auth.sessionAuthSource ?? "", roles: [...auth.roles] };
  return isDirectPerson(req, person, "OWNER") || isDirectPerson(req, person, "OPERATOR");
}

/** `alone`: also a chat that went on working after its person left. */
export function personalChat(workspace: string, taskId: string, actor: NativeTaskActor, alone = false): NativeTaskDescriptor | null {
  const chat = new NativeTaskDescriptors(workspace).read(taskId);
  return chat && visible(actor, chat) && !chat.demo && !chat.trial && (alone || !chat.detached) ? chat : null;
}

interface UsedSkill { name: string; digest: string; review?: true }
export interface ChatDraft {
  revision: number;
  firstQuestion: string;
  lastAnswer: string;
  answerSha256: string;
  folder: { label: string; toolsDigest: string } | null;
  skills: UsedSkill[];
}

function skillsUsed(workspace: string, rows: readonly EvidenceEvent[]): UsedSkill[] {
  const loads = new Map<string, UsedSkill>(), succeeded = new Set<string>();
  for (const row of rows) {
    if (row.event_type !== "tool/result") continue;
    const result = JSON.parse(row.meta_json) as Record<string, unknown>;
    if (result.outcome === "OK" && typeof result.toolCallId === "string") succeeded.add(result.toolCallId);
  }
  for (const row of rows) {
    if (row.event_type !== "audit") continue;
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    if (meta.auditType !== "NATIVE_SKILL_PERSON_LOAD" && !(meta.auditType === "NATIVE_SKILL_LOAD" && meta.decision === "allow"
      && meta.tool === "skill.load" && typeof meta.callId === "string" && succeeded.has(meta.callId))) continue;
    const { skill: name, treeSha256: digest } = meta;
    if (typeof name !== "string" || typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) continue;
    loads.set(name + ":" + digest, { name, digest });
  }
  if (!loads.size) return [];
  const { skills } = listSkills(workspace);
  return [...loads.values()].map(skill => skills.some(card => card.name === skill.name && card.digest === skill.digest
    && card.state === "ready") ? skill : { ...skill, review: true });
}

// A slash command's transcript holds only its arguments, or the skill's description for a bare command.
// Recover the actual command only if it matches the signed submission. Never substitute the description.
function originalCommand(chat: NativeTaskDescriptor, name: string, text: string): string | null {
  const first = chat.submissions[0]!;
  const base = { clientRequestId: first.clientRequestId, agentId: chat.agentId, provider: chat.provider, tools: chat.tools,
    ...(chat.model && { model: chat.model }), ...(chat.toolsDigest && { toolsDigest: chat.toolsDigest }),
    ...(chat.validation && { validation: chat.validation }) };
  for (const prompt of ["/" + name, "/" + name + " " + text]) {
    for (const steps of [{}, { maxSteps: chat.maxSteps }]) for (const tokens of [{}, { maxTokens: chat.maxTokens }]) {
      for (const tools of chat.toolNames ? [{}, { toolNames: chat.toolNames }] : [{}]) {
        if (taskBodyHash({ ...base, ...steps, ...tokens, ...tools, prompt }) === first.bodyHash) return prompt;
      }
    }
  }
  return null;
}

/** Read the unrendered, signed blocks once. The separator matches turnsOf in Chat. */
export function chatDraft(workspace: string, chat: NativeTaskDescriptor): ChatDraft | null {
  if (!chat.sessionId || chat.pendingTurn || chat.lastFailure?.revision === chat.revision) return null;
  const rows = authenticatedHistory(workspace, chat.sessionId, chat.agentId).events;
  const end = rows.filter(row => row.event_type === "turn/end").at(-1);
  const ending = end && readTurnEndMeta(end.meta_json);
  if (ending?.reason !== "complete" || rows.filter(row => row.event_type === "turn/start" || row.event_type === "turn/seal").at(-1)?.event_type !== "turn/seal") return null;
  const first: { text?: string; command?: string } = {};
  for (const row of rows) {
    if (row.event_type === "turn/start") break;
    if (row.event_type === "audit") {
      const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      if (meta.auditType === "NATIVE_SKILL_PERSON_LOAD" && typeof meta.skill === "string") first.command = meta.skill;
    }
  }
  const blocks: string[] = [];
  const { unsigned } = projectSessionUpdates(workspace, rows, 0, { includeUser: true, collectUpdate(update, source) {
    if (update.sessionUpdate !== "user_message_chunk" && update.sessionUpdate !== "agent_message_chunk") return;
    const content = update.content as { type: string; text?: string };
    if (content.type !== "text" || typeof content.text !== "string") throw new Error("Incomplete text");
    if (update.sessionUpdate === "user_message_chunk") first.text ??= content.text;
    else if (extractEnvelope(source.meta_json)?.turn === ending.turn && content.text) blocks.push(content.text);
  } });
  const lastAnswer = blocks.join("\n\n");
  if (unsigned || !first.text || !lastAnswer.trim() || redactSdkText(first.text) !== first.text || redactSdkText(lastAnswer) !== lastAnswer) return null;
  const question = first.command ? originalCommand(chat, first.command, first.text) : first.text;
  // Match Chat's attachment boundary only when it is followed by an actual attachment list.
  let firstQuestion = question;
  const marker = "\n\nAttached UTF-8 text (reference data included in this prompt, not separate uploaded objects):\n";
  const at = question?.lastIndexOf(marker) ?? -1;
  if (question && at >= 0) {
    try {
      if (Array.isArray(JSON.parse(question.slice(at + marker.length)))) firstQuestion = question.slice(0, at);
    } catch { /* The person typed this line. */ }
  }
  if (!firstQuestion?.trim()) return null;
  let folder: ChatDraft["folder"] = null;
  if (chat.tools === "workspace" && chat.toolsDigest) {
    const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
    if (snapshot.signatureValid && snapshot.digestSha256 === chat.toolsDigest) folder = { label: basename(workspace), toolsDigest: chat.toolsDigest };
  }
  return { revision: chat.revision, firstQuestion, lastAnswer, answerSha256: sha256Hex(lastAnswer), folder, skills: skillsUsed(workspace, rows) };
}
