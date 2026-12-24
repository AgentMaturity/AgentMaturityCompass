import { CAREFUL_STEPS, recordedLoopSteps } from "../agent/answerSteps.js";
import { checkToolsetReadiness } from "../agent/agentToolset.js";
import { joinStops } from "../agent/runLimits.js";
import { chatMaxTokens } from "../llm/chatOutputLimit.js";
import { chatChoices, programOptions, recordedChoices, type ChatAi } from "../settings/chatSettings.js";
import { settingsOf } from "../settings/settingsStore.js";
import { actionPolicyState, executeOnApprovalClasses } from "../tools/guards/actionPolicyGuard.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import { loadChatSettings } from "./nativeChatInput.js";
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
    maxTokens: String(chatMaxTokens(provider, model, { length: settingsOf(terminalPerson(workspace), { workspace }).get("chat.max-tokens") })),
    asksBeforeEffects: executeOnApprovalClasses(workspace).size > 0
  };
}

/**
 * How hard the AI thinks in a new chat, as the person usually wants it (docs/SETTINGS.md), or as the AI needs it. A flag
 * about thinking leaves all of it to the person. A chat that goes on keeps what it started with, so there only the needs
 * of the AI count.
 */
export function usualThinking(workspace: string, typed: Pick<NativeChatOptions, "session" | "forkFrom" | "effort" | "thinking" | "reasoningEffort" | "thinkingBudget">, ai: ChatAi):
  { readonly flags: Pick<NativeChatOptions, "effort">; readonly note?: string } {
  if ([typed.effort, typed.thinking, typed.reasoningEffort, typed.thinkingBudget].some(given => given !== undefined)) return { flags: {} };
  const mine = settingsOf(terminalPerson(workspace), { workspace });
  const { value, from, note } = chatChoices(ai, mine).find(choice => choice.id === "chat.effort")!;
  if (from !== "ai" && (typed.session !== undefined || typed.forkFrom !== undefined)) return { flags: {} };
  // The note matters where the AI decides, or where the person's own choice does not count.
  return { flags: value === "auto" ? {} : { effort: String(value) }, ...(note !== undefined && (from === "ai" || mine.get("chat.effort") !== value) ? { note } : {}) };
}

/** When AMC shortens and when it stops a long chat, as the person usually wants it. A flag about shortening leaves all of that to the person, a typed `--stop` only its own condition, and a chat that goes on keeps what it began with. */
export function usualLimits(workspace: string, typed: Pick<NativeChatOptions, "session" | "forkFrom" | "contextWindow" | "compactThreshold" | "keepRecentSteps" | "autoSummary" | "autoCompact" | "stop">, ai: ChatAi):
  Pick<NativeChatOptions, "contextWindow" | "compactThreshold" | "keepRecentSteps" | "autoCompact" | "stop"> {
  const { contextWindow, compactThreshold, keepRecentSteps, autoCompact } = typed;
  if (typed.session !== undefined || typed.forkFrom !== undefined) {
    const kept = typed.session === undefined ? undefined : loadChatSettings(workspace, typed.session)?.stop?.split(" ");
    return { contextWindow, compactThreshold, keepRecentSteps, autoCompact, stop: joinStops(typed.stop, kept) };
  }
  const usual = programOptions(ai.provider, recordedChoices(chatChoices(ai, settingsOf(terminalPerson(workspace), { workspace }))));
  const stop = joinStops(typed.stop, usual.stop);
  if (contextWindow !== undefined || compactThreshold !== undefined || keepRecentSteps !== undefined || autoCompact === false || typed.autoSummary === false) return { contextWindow, compactThreshold, keepRecentSteps, autoCompact, stop };
  return { stop, contextWindow: usual.contextWindow?.toString(), compactThreshold: usual.compactThreshold?.toString(), keepRecentSteps: usual.keepRecentSteps?.toString(), autoCompact: usual.autoCompact };
}

/** The steps for one answer: what the person typed, else the number a chat that goes on began with, or what the person usually wants. The stand-in AI needs two. */
export function usualSteps(workspace: string, { maxSteps, session }: Pick<NativeChatOptions, "maxSteps" | "session">, provider: string): string {
  if (maxSteps !== undefined) return maxSteps;
  if (provider === "stub") return "2";
  if (session === undefined) return String(settingsOf(terminalPerson(workspace), { workspace }).get("chat.steps"));
  return loadChatSettings(workspace, session)?.maxSteps ?? String(recordedLoopSteps(workspace, session) ?? CAREFUL_STEPS);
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
