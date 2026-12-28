import chalk from "chalk";
import { sessionDetailLines } from "./nativeChatFailure.js";
import { toolsetConfinementNotice, type ToolsetReadiness } from "../agent/agentToolset.js";
import type { NativeChatChildSummary } from "./nativeChatResult.js";
import type { ChatContextReading } from "./nativeChatDisplay.js";
import { describeTurnCheck, needsCheckWarning } from "../agent/turnVerification.js";

/** The few numbers chat shows under a reply, read defensively from the child's serialized usage projection. */
export interface ChatUsageTotals {
  readonly requests: number;
  readonly standIn: boolean;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly partialTokens?: true;
  readonly costUsd: number | null;
  readonly costComplete: boolean;
  /** The whole cost comes from web searches, because the AI said none. */
  readonly searchesOnly?: true;
  /** The chat sent out helpers. What they used is in none of these numbers. */
  readonly helpers?: true;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function amount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}
const tokens = (value: number) => value.toLocaleString("en-US");

export function chatUsageTotals(usage: unknown): ChatUsageTotals {
  const row = record(usage);
  const totals = record(row?.totals);
  const metric = (name: string) => amount(record(totals?.[name])?.observedTokens);
  const input = [metric("inputTokens"), metric("cacheReadTokens"), metric("cacheWriteTokens")];
  const cost = record(row?.cost), searches = amount(row?.searchesUsd), asked = amount(cost?.attributedSubtotalUsd) ?? amount(cost?.estimatedSubtotalUsd) ?? amount(cost?.reportedSubtotalUsd);
  const requests = amount(row?.requests) ?? 0;
  return {
    requests,
    standIn: requests > 0 && amount(row?.syntheticRequests) === requests,
    inputTokens: input.every(value => value === null) ? null : input.reduce<number>((sum, value) => sum + (value ?? 0), 0),
    outputTokens: metric("outputTokens"),
    ...(row?.status === "partial" ? { partialTokens: true as const } : {}),
    costUsd: searches === null ? asked : (asked ?? 0) + searches,
    costComplete: cost?.status === "complete",
    ...(searches !== null && asked === null ? { searchesOnly: true as const } : {}),
    ...(amount(row?.helpers) ? { helpers: true as const } : {})
  };
}

/** Tokens and cost so far, in one phrase. Cost is a catalog estimate unless the provider reported it, so it says so. */
function renderChatUsage(totals: ChatUsageTotals, free = false): string {
  if (totals.standIn) return "no AI used, no cost";
  if (totals.requests === 0) return "no model requests yet";
  const counted = totals.inputTokens === null && totals.outputTokens === null ? "AI did not report token use"
    : `${totals.partialTokens ? "at least " : ""}${tokens(totals.inputTokens ?? 0)} tokens in, ${tokens(totals.outputTokens ?? 0)} out`;
  const cost = totals.costUsd === null ? free ? "no cost" : "cost unknown" : `cost about $${totals.costUsd.toFixed(totals.costUsd < 0.01 ? 4 : 2)}${totals.costComplete || (free && totals.searchesOnly) ? "" : " or more"} (estimated)`;
  return `${counted} · ${cost}${totals.helpers ? " · helpers not counted" : ""}`;
}

/** The same phrase for the usage of an answer's summary. `free`: the AI runs on this computer. */
export const usageInWords = (usage: unknown, free = false): string => renderChatUsage(chatUsageTotals(usage), free);

/** /status lines about the workspace tools, from this process's own readiness check. */
export function toolsetNotes(readiness: ToolsetReadiness): string[] {
  const confinement = toolsetConfinementNotice(readiness);
  return [`Tool writes are scoped to: ${readiness.writeScope.length > 0 ? readiness.writeScope.join(", ") : "(nothing)"}.`,
    `Action policy: ${readiness.actionPolicy}.`, ...(confinement === null ? [] : [confinement])];
}

function renderContext(reading: ChatContextReading | null): string | null {
  if (reading === null || reading.promptTokens === null || reading.windowTokens === null || reading.windowTokens <= 0) return null;
  const full = Math.round(reading.promptTokens / reading.windowTokens * 100);
  // AMC shortens by itself at 80 percent at the latest, so the hint comes earlier.
  return `context ${full}% of ${tokens(reading.windowTokens)} (estimated)${full >= 60 ? " · /compact makes it shorter" : ""}`;
}

/** The dim line under each reply: recorded or not, the turn's ending, session usage so far, and context fill. */
export function renderTurnFooter(input: { readonly recorded: boolean; readonly turn: number | undefined; readonly ending: string | undefined;
  readonly usage: unknown; readonly context: ChatContextReading | null; readonly free?: boolean;
  /** It changed something and nobody set up a check. /status has the whole sentence. */ readonly unchecked?: boolean }): string {
  const parts = [input.recorded ? "reply recorded" : "no reply recorded",
    `turn ${input.turn ?? "?"} ${input.ending === "blocked" ? "ended by AMC before its next step (blocked)" : input.ending ?? "has no recorded ending"}`, input.unchecked === true ? "changes not checked" : null, usageInWords(input.usage, input.free), renderContext(input.context)];
  return chalk.dim(`${parts.filter(part => part !== null).join(" · ")}`);
}

/** On leaving a chat with Pro (starterStatus.ts has the short form): at most six lines, the last one says what the AI did when it used tools; the details are in /status. */
export function renderExitSummary(input: { readonly sessionId: string; readonly summary: NativeChatChildSummary | null;
  readonly receipt?: string | null; readonly resume: string; readonly verify: string }): string[] {
  const ending = input.summary?.endings.at(-1);
  const turns = input.summary?.endings.length ?? 0;
  return [
    `Chat ${input.sessionId} · ${turns} turn${turns === 1 ? "" : "s"}${ending === undefined ? "" : ` · last turn ${ending.reason === "blocked" ? "ended by AMC before its next step" : ending.reason}`}`,
    `Usage: ${renderChatUsage(chatUsageTotals(input.summary?.usage))}`,
    `Continue in this folder: ${input.resume}`,
    `Check the record: ${input.verify}`,
    input.receipt ?? "Details: type /status during a chat, or run amc session show <session id>."
  ];
}

/** /cost: the tokens and the cost of the chat. /status has the parts of the estimate. */
export function renderCostLines(summary: NativeChatChildSummary | null, free = false): string[] {
  if (summary === null) return ["No answer came since you opened this chat, so there is nothing to count yet. After the next answer /cost counts the whole chat."];
  const totals = chatUsageTotals(summary.usage);
  if (totals.standIn || totals.requests === 0) return [`This chat: ${renderChatUsage(totals)}.`];
  if (free && (totals.costUsd === null || totals.searchesOnly)) return [`This chat: ${renderChatUsage(totals, free)}. This AI runs on this computer.${totals.searchesOnly ? " Its web searches cost this." : ""}`];
  return [`This chat: ${renderChatUsage(totals)}.`, ...(totals.costUsd === null ? ["AMC has no price for this AI, or the AI did not report its tokens."] : totals.costComplete ? [] : ["For some answers AMC knows no price, so the cost can be higher."]),
    "Estimates use the model price list AMC ships with; the AI company’s bill is what counts."];
}

/** /status: everything the exit summary and the per-turn lines leave out. */
export function renderStatusLines(input: { readonly scope: readonly string[]; readonly notes: readonly string[]; readonly shell: string | null;
  readonly summary: NativeChatChildSummary | null;
  readonly resume: string | null; readonly verify: string | null }): string[] {
  const lines = [...input.scope];
  if (input.shell !== null) lines.push(input.shell);
  lines.push(...input.notes);
  if (input.summary !== null) lines.push(...sessionDetailLines(input.summary), ...(input.summary.turnChecks ?? []).filter(needsCheckWarning).slice(-1).map(describeTurnCheck));
  if (input.resume !== null) lines.push(`Continue in this folder: ${input.resume}`);
  if (input.verify !== null) lines.push(`Check the record: ${input.verify}`);
  return lines;
}
