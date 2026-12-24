import { fineFlags } from "../cli/fineFlags.js";
import { FINE_NAMES, type FineFlags } from "../llm/fineValues.js";
import { fineValues } from "../settings/chat/fine.js";
import { checkToolsetReadiness } from "../agent/agentToolset.js";
import { chatMaxTokens } from "../llm/chatOutputLimit.js";
import { chatChoices, type ChatAi } from "../settings/chatSettings.js";
import { settingsOf } from "../settings/settingsStore.js";
import { actionPolicyState, executeOnApprovalClasses } from "../tools/guards/actionPolicyGuard.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import type { NativeChatOptions } from "./nativeInteractiveSession.js";

/**
 * Chat defaults: the workspace tools when this workspace is ready for them (signed allowlist, firewall, a verifying
 * Action Policy), else the echo demo (stub) or none; the output limit Studio's chats share (`chatMaxTokens`); and whether
 * the signed Action Policy runs effects on approval.
 */
export function chatDefaults(workspace: string, provider: string, model: string | null):
  { readonly tools: string; readonly maxTokens: string; readonly asksBeforeEffects: boolean } {
  // Workspace tools by default only under a signed Action Policy: "not configured" passes readiness but governs nothing.
  let ready = false;
  try { ready = actionPolicyState(workspace) === "signed" && checkToolsetReadiness(workspace).ready; } catch { ready = false; }
  return {
    tools: ready ? "workspace" : provider === "stub" ? "echo" : "none",
    maxTokens: String(chatMaxTokens(provider, model)),
    asksBeforeEffects: executeOnApprovalClasses(workspace).size > 0
  };
}

/** The output tokens one answer gets in the terminal when nobody typed a number: more for an AI that thinks hard. */
export function chatRoom(workspace: string, agentId: string | null, ai: Pick<ChatAi, "provider" | "model">, options: Pick<NativeChatOptions, "maxTokens" | "effort" | "reasoningEffort">): string {
  return options.maxTokens ?? String(chatMaxTokens(ai.provider, ai.model, { effort: options.effort ?? options.reasoningEffort, workspace, agentId: agentId ?? "default" }));
}

/** How long this AI keeps the beginning of a new chat ready, as the person usually wants it. undefined takes back what the AI before had. */
function usualCache(workspace: string, typed: Pick<NativeChatOptions, "session" | "forkFrom" | "cacheRetention">, ai: ChatAi): string | undefined {
  if (typed.cacheRetention !== undefined || typed.session !== undefined || typed.forkFrom !== undefined) return typed.cacheRetention;
  const mine = settingsOf(terminalPerson(workspace), { workspace });
  return chatChoices({ ...ai, workspace }, mine).find(choice => choice.id === "chat.cache")!.value === "longer" ? "long" : undefined;
}

/** The fine values that the person usually wants and that this AI uses. A typed flag wins. */
function usualFine(workspace: string, typed: Pick<NativeChatOptions, "session" | "forkFrom" | "effort" | "thinking" | keyof FineFlags>, ai: ChatAi): FineFlags {
  if (typed.session !== undefined || typed.forkFrom !== undefined) return fineFlags(typed);
  const effort = typed.effort ?? (typed.thinking === "disabled" ? "off" : typed.thinking);
  const choices = chatChoices({ ...ai, workspace, ...(effort === undefined ? {} : { effort }) }, settingsOf(terminalPerson(workspace), { workspace }));
  const mine = fineValues(id => choices.find(choice => choice.id === id)?.value ?? null);
  return Object.fromEntries(FINE_NAMES.map(name => [name, typed[name] ?? mine[name]?.toString()]));
}

/**
 * How hard the AI thinks in a new chat, as the person usually wants it (docs/SETTINGS.md), or as the AI needs it. A flag
 * about thinking leaves all of it to the person. A chat that goes on keeps what it started with, so there only the needs
 * of the AI count.
 */
export function usualThinking(workspace: string, typed: Pick<NativeChatOptions, "session" | "forkFrom" | "effort" | "thinking" | "reasoningEffort" | "thinkingBudget" | "cacheRetention" | keyof FineFlags>, ai: ChatAi):
  { readonly flags: Pick<NativeChatOptions, "effort" | "cacheRetention" | keyof FineFlags>; readonly note?: string } {
  const rest = { cacheRetention: usualCache(workspace, typed, ai), ...usualFine(workspace, typed, ai) };
  if ([typed.effort, typed.thinking, typed.reasoningEffort, typed.thinkingBudget].some(given => given !== undefined)) return { flags: rest };
  const mine = settingsOf(terminalPerson(workspace), { workspace });
  const { value, from, note } = chatChoices({ ...ai, workspace }, mine).find(choice => choice.id === "chat.effort")!;
  if (from !== "ai" && (typed.session !== undefined || typed.forkFrom !== undefined)) return { flags: rest };
  // The note matters where the AI decides, or where the person's own choice does not count.
  return { flags: { ...rest, ...(value === "auto" ? {} : { effort: String(value) }) }, ...(note !== undefined && (from === "ai" || (from === "default" && (mine.source("chat.effort") !== "default" || mine.source("ai.effort") !== "default"))) ? { note } : {}) };
}

/** The usual choices of the person beside the level. A typed flag wins, and a chat that goes on keeps what it started with. */
export function usualAnswers(workspace: string, typed: Pick<NativeChatOptions, "session" | "forkFrom" | "patience" | "maxRetries" | "retryMaxDelay" | "retryMaxProviderDelay">):
  Pick<NativeChatOptions, "patience" | "maxRetries" | "retryMaxProviderDelay"> {
  if (typed.session !== undefined || typed.forkFrom !== undefined) return {};
  const mine = settingsOf(terminalPerson(workspace), { workspace }), patience = mine.get("chat.patience");
  const chosen = (id: "chat.retries" | "chat.longest-pause"): boolean => mine.source(id) !== "default";
  return {
    ...(typed.patience !== undefined || patience === "auto" ? {} : { patience }),
    ...(typed.maxRetries !== undefined || !chosen("chat.retries") ? {} : { maxRetries: String(mine.get("chat.retries")) }),
    // A typed limit for AMC's own pauses can be higher than the kept one, so it leaves both to the flags.
    ...(typed.retryMaxDelay !== undefined || typed.retryMaxProviderDelay !== undefined || !chosen("chat.longest-pause") ? {} : { retryMaxProviderDelay: String(mine.get("chat.longest-pause") * 1000) })
  };
}

/**
 * Tools on by default always come with an approval gate (`default`), and so does `--tools workspace` where the signed
 * policy runs edits on a person's approval. A person's own --approval-mode or --approve-tools (or a preset's) is kept.
 */
export function chatApprovalMode(options: Pick<NativeChatOptions, "tools" | "approvalMode" | "approveTools">,
  defaults: { readonly tools: string; readonly asksBeforeEffects: boolean }): string | undefined {
  if (options.approvalMode !== undefined || options.approveTools !== undefined) return options.approvalMode;
  const tools = options.tools ?? defaults.tools;
  return (options.tools === undefined && tools === "workspace") || (tools === "workspace" && defaults.asksBeforeEffects) ? "default" : undefined;
}
