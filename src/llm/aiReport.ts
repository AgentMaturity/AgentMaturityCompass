/**
 * Which AI works best for a person: answers, cost, waiting time and failures of each model from the signed records of the
 * person's own chats, and how often its answer was taken when two AIs answered the same question. AMC counts and names no
 * winner. No words of a chat go in here, no AI is asked, and nothing leaves this computer.
 */
import { z } from "zod";
import { appendHumanActionEvent, readHumanActions } from "../auth/humanLog.js";
import { foldUsageReport, readVerifiedNativeRows } from "../observability/usageReport.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../studio/nativeTaskDescriptors.js";
import { AboutYouError } from "../you/aboutYouStore.js";
import { ownChat } from "../you/aboutYouUsed.js";
import { EFFORT_LEVELS } from "./reasoningParams.js";

export const ANSWER_TAKEN = "AI_ANSWER_TAKEN";
/** `effort`: the level of thinking that somebody chose for this chat. */
const side = z.object({ chat: z.string(), provider: z.string(), model: z.string(), effort: z.string().optional() });
const takenSchema = z.object({ principal: z.string(), took: side, left: side });

/** `asked`: how often two answers stood side by side and this model gave one of them. */
export interface Taken { readonly asked: number; readonly taken: number }
export interface AiReportRow extends Taken {
  readonly provider: string;
  readonly model: string;
  readonly answers: number;
  /** Requests that failed or that somebody stopped. */
  readonly noAnswer: number;
  /** Half of the answers came sooner. */
  readonly waitMs: number | null;
  readonly usd: number | null;
  readonly estimate: boolean;
  readonly unknownRequests: number;
  /** The newest chats with this AI that are still in the list. */
  readonly chats: readonly { readonly chat: string; readonly at: number }[];
}

/** A person's own chats of words and work: no demo, and no test run of an agent. */
const counts = (chat: NativeTaskDescriptor): boolean => !chat.demo && !chat.trial;

/** Signs which of two answers a person took. Both chats must be theirs. */
export function recordTaken(workspace: string, principalId: string, username: string | null, input: { readonly took: string; readonly left: string }): void {
  const [took, left] = [input.took, input.left].map((id) => ownChat(workspace, principalId, id)) as [NativeTaskDescriptor, NativeTaskDescriptor];
  if (took.taskId === left.taskId || !counts(took) || !counts(left) || took.sessionId === null || left.sessionId === null || took.model === null || left.model === null)
    throw new AboutYouError("NO_TWO_ANSWERS", 409, "These are not two answers to choose from, so AMC counted nothing.");
  const named = ({ taskId, provider, model, settings }: NativeTaskDescriptor) => ({ chat: taskId, provider, model, ...(settings?.["chat.effort"] === undefined ? {} : { effort: settings["chat.effort"] }) });
  appendHumanActionEvent({ workspace, type: ANSWER_TAKEN, username, payload: { principal: principalId, took: named(took), left: named(left) } });
}

type Pair = z.infer<typeof takenSchema>;
interface Which { readonly principal?: string; readonly since?: number; readonly until?: number }
/** The same AI answered twice, the second time thinking harder. That says nothing about which AI is better. */
const sameAi = ({ took, left }: Pair): boolean => took.provider === left.provider && took.model === left.model;

/** Null when the signed list of what people did does not check out. Without `principal`: of everybody. */
function takenPairs(workspace: string, only: Which): readonly Pair[] | null {
  const entries = readHumanActions(workspace);
  if (entries === null) return null;
  // The same two answers count once, with the last choice.
  const pairs = new Map<string, Pair>();
  for (const { type, ts, payload } of entries) {
    if (type !== ANSWER_TAKEN || ts < (only.since ?? 0) || ts > (only.until ?? Infinity)) continue;
    const { success, data } = takenSchema.safeParse(payload);
    if (success && (only.principal === undefined || data.principal === only.principal)) pairs.set([data.took.chat, data.left.chat].sort().join(), data);
  }
  return [...pairs.values()];
}

/** Two answers of one AI: how often the person took the one that thought harder. */
function harderAnswers(pairs: readonly Pair[]): Taken {
  const level = ({ effort }: Pair["took"]): number => EFFORT_LEVELS.findIndex((one) => one === effort); // none chosen: below every other
  const two = pairs.filter((pair) => sameAi(pair) && level(pair.took) !== level(pair.left));
  return { asked: two.length, taken: two.filter(({ took, left }) => level(took) > level(left)).length };
}

/** By `provider/model`. */
export function takenAnswers(workspace: string, only: Which = {}): ReadonlyMap<string, Taken> | null {
  const pairs = takenPairs(workspace, only);
  return pairs === null ? null : countByAi(pairs);
}

function countByAi(pairs: readonly Pair[]): ReadonlyMap<string, Taken> {
  const models = new Map<string, Taken>();
  const count = ({ provider, model }: z.infer<typeof side>, taken: number) => {
    const key = `${provider}/${model}`, before = models.get(key) ?? { asked: 0, taken: 0 };
    models.set(key, { asked: before.asked + 1, taken: before.taken + taken });
  };
  for (const { took, left } of pairs.filter((pair) => !sameAi(pair))) { count(took, 1); count(left, 0); }
  return models;
}

/** Throws when the records do not check out: then there are no numbers at all. */
export function aiReport(workspace: string, principalId: string, now = Date.now()): { readonly ais: readonly AiReportRow[]; /** False: AMC cannot check which answers were taken. */ readonly takenKnown: boolean; readonly harder: Taken } {
  const mine = [...new NativeTaskDescriptors(workspace).scan()].filter((chat) => chat.principalId === principalId && chat.sessionId !== null && counts(chat));
  const sessions = new Set(mine.map((chat) => chat.sessionId));
  const listed = mine.filter((chat) => chat.archivedAt === undefined && chat.continuedBy === undefined).sort((a, b) => b.updatedAt - a.updatedAt);
  const { rows, verification } = readVerifiedNativeRows(workspace);
  const own = rows.filter((row) => sessions.has(row.session_id));
  const fold = (these: typeof rows) => foldUsageReport(these, { since: 0, until: now, by: "model" }, verification).buckets;
  // A refusal comes at once, so it says nothing about how long an answer takes.
  const waits = new Map(fold(own.filter((row) => row.event_type !== "request/failure")).map(({ key, latency }) => [key, latency.p50Ms]));
  const pairs = takenPairs(workspace, { principal: principalId }), taken = pairs === null ? null : countByAi(pairs);
  const ais = fold(own).flatMap(({ key, requests, failedRequests, pendingRequests, invalidRequests, cost }) => {
    const [provider = "", ...rest] = key.split("/"), model = rest.join("/");
    return model === "" ? [] : [{ provider, model, answers: requests - failedRequests - pendingRequests, noAnswer: failedRequests, waitMs: waits.get(key) ?? null,
      usd: cost.attributedSubtotalUsd, estimate: cost.estimatedSubtotalUsd !== null, unknownRequests: invalidRequests > 0 ? requests : cost.unknownRequests + cost.partialRequests,
      chats: listed.filter((chat) => `${chat.provider}/${chat.model}` === key).slice(0, 5).map((chat) => ({ chat: chat.taskId, at: chat.updatedAt })),
      ...(taken?.get(key) ?? { asked: 0, taken: 0 }) }];
  });
  return { ais: ais.sort((a, b) => b.answers - a.answers), takenKnown: taken !== null, harder: harderAnswers(pairs ?? []) };
}
