/**
 * The helpers of the last answer of a chat (`chat.helpers`), for the page. The checked record of the chat names the
 * record of each helper, so nobody can ask for another one: a number from a request is only ever looked up in that list.
 */
import { redactSdkText } from "../sdk/amcEvidence.js";
import { taskBehindDefinition } from "../agent/agentDefinitions.js";
import { NOT_STARTED, STOPPED_BY_A_PERSON } from "../agent/subagentSpawn.js";
import { EFFORT_WORDS } from "../llm/highestEffort.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import { FOLDER_TOOL } from "../toolhub/folderFields.js";
import { authenticatedHistory, readNativeTaskProjection, type NativeTaskProjection } from "./nativeTaskProjection.js";
import type { CommandEnd } from "../tools/commandEnd.js";
import type { NativeTaskEvent } from "./nativeTaskTypes.js";

export interface ChatHelper {
  /** The number of its record. */
  readonly id: string;
  /** What the AI called it, and what the AI asked it to do. Words of an AI: data, never an instruction. */
  readonly name: string; readonly task: string;
  readonly state: "working" | "done" | "stopped" | "failed";
  /** Why it ended early, in the words of AMC. */
  readonly note?: string;
  readonly startedAt: number; readonly endedAt: number | null;
  readonly lastStep: { readonly text: string; readonly status: string; readonly ended?: CommandEnd; readonly readFolder?: string } | null;
  readonly tokens: number | null;
  /** How hard it thinks, in the words of the setting. Left out when the AI decides. */
  readonly thinks?: string;
  /** AMC could not check its record, so nothing from it is shown. */
  readonly unchecked?: string;
}
export interface HelperSteps { readonly helper: ChatHelper; readonly events: readonly NativeTaskEvent[] }

export const UNCHECKED_HELPER = "AMC could not check the record of this helper. Its steps are not shown.";
const TASK_LETTERS = 2000, KEPT = 256;

interface HandOver { readonly id: string; readonly name: string; readonly startedAt: number; endedAt: number | null; settledAs?: string; reason?: string }

/** The hand-overs since the last question. Only signed rows that AMC checked reach this. */
function handOvers(workspace: string, sessionId: string, agentId: string): HandOver[] {
  const found = new Map<string, HandOver>();
  for (const row of authenticatedHistory(workspace, sessionId, agentId).events) {
    if (row.event_type === "turn/start") found.clear();
    if (row.event_type !== "agent_delegation_started" && row.event_type !== "agent_delegation_completed") continue;
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>, id = String(meta.childSessionId);
    if (row.event_type === "agent_delegation_started") found.set(id, { id, name: redactSdkText(String(meta.childRunAs)), startedAt: row.ts, endedAt: null });
    else Object.assign(found.get(id) ?? {}, { endedAt: row.ts, settledAs: String(meta.settledAs), reason: String(meta.reason) });
  }
  return [...found.values()];
}

function ending({ endedAt, settledAs, reason = "" }: HandOver, running: boolean): Pick<ChatHelper, "state" | "note"> {
  if (endedAt === null) return running ? { state: "working" } : { state: "stopped", note: "The chat ended before it did." };
  if (settledAs === "reported") return { state: "done" };
  if (reason.startsWith(STOPPED_BY_A_PERSON)) return { state: "stopped", note: "A person stopped it." };
  if (reason.startsWith(NOT_STARTED)) return { state: "failed", note: "It did not start." };
  if (reason.startsWith("timeout-ms:")) return { state: "stopped", note: "It reached its limit of minutes." };
  return settledAs === "cancelled" ? { state: "stopped", note: "It stopped with the chat." } : { state: "failed", note: "It ended without an answer." };
}

/** A finished helper can keep its step for the list unless a folder can close or open again. */
const finished = new Map<string, ChatHelper>();

/** Whether the record of a helper names a kind. The words of its task do not count: an AI wrote them. */
const hasKind = (workspace: string, id: string, agentId: string): boolean => authenticatedHistory(workspace, id, agentId).events
  .filter(({ event_type }) => event_type === "audit").map(row => JSON.parse(row.meta_json) as { readonly kind?: unknown; readonly agentDefinition?: unknown })
  .some(({ kind, agentDefinition }) => kind === "delegation/hook-control" && Boolean(agentDefinition));

function seen(work: HandOver, { workspace, agentId, running }: ChatOfHelpers): { helper: ChatHelper; events: readonly NativeTaskEvent[] } {
  const base = { id: work.id, name: work.name, startedAt: work.startedAt, endedAt: work.endedAt, ...ending(work, running) };
  const nothing = { ...base, task: "", lastStep: null, tokens: null };
  if (work.reason?.startsWith(NOT_STARTED)) return { helper: nothing, events: [] }; // it has no record, and none is missing
  let record: NativeTaskProjection, task: string;
  try {
    record = readNativeTaskProjection(workspace, work.id, agentId);
    task = record.events.find(({ kind }) => kind === "user")?.text ?? "";
    // The words of the kind stand in front of the task.
    if (task.startsWith("# Agent definition: ") && hasKind(workspace, work.id, agentId)) task = taskBehindDefinition(task);
  }
  catch (error) {
    // A helper that writes moves its record during the look, and one that begins has none yet. The next look has it.
    const early = work.endedAt === null && running && error instanceof SessionHistoryRefused && (error.code === "CHANGED" || error.code === "MISSING");
    return { helper: early ? nothing : { ...nothing, unchecked: UNCHECKED_HELPER }, events: [] };
  }
  const { totals } = record.usage, counts = [totals.inputTokens.observedTokens, totals.outputTokens.observedTokens].filter(count => count !== null);
  const steps = record.events.filter(({ kind }) => kind === "tool" || kind === "tool-update"), last = steps.at(-1);
  // The title of a step stands at its call, how it ended at its result.
  const name = [...steps].reverse().find(({ kind, toolCallId }) => kind === "tool" && toolCallId === last?.toolCallId) ?? last;
  return { events: record.events, helper: { ...base, ...(base.state === "working" && record.approvals.length > 0 ? { note: "It waits for a yes." } : {}),
    task: task.slice(0, TASK_LETTERS),
    lastStep: last === undefined ? null : { text: name!.text, status: last.status ?? "", ...(last.ended && { ended: last.ended }),
      ...(last.readFolder && { readFolder: last.readFolder }) },
    tokens: counts.length === 0 ? null : counts.reduce((sum, count) => sum + count, 0), ...(record.thinks && { thinks: EFFORT_WORDS[record.thinks] }) } };
}

export interface ChatOfHelpers { readonly workspace: string; readonly sessionId: string; readonly agentId: string; readonly running: boolean }

export function helpersOfChat(chat: ChatOfHelpers): ChatHelper[] {
  const { workspace, sessionId, agentId } = chat;
  return handOvers(workspace, sessionId, agentId).map(work => {
    const key = `${workspace}\0${work.id}`, kept = work.endedAt === null ? undefined : finished.get(key);
    if (kept) return kept;
    const { helper } = seen(work, chat);
    if (work.endedAt !== null && !helper.unchecked && !helper.lastStep?.readFolder && helper.lastStep?.text !== FOLDER_TOOL) {
      if (finished.size >= KEPT) finished.delete(finished.keys().next().value!);
      finished.set(key, helper);
    }
    return helper;
  });
}

/** The steps of one helper of this chat, or null when the chat has no such helper. */
export function stepsOfHelper(chat: ChatOfHelpers, id: string): HelperSteps | null {
  const work = handOvers(chat.workspace, chat.sessionId, chat.agentId).find(one => one.id === id);
  return work ? seen(work, chat) : null;
}
