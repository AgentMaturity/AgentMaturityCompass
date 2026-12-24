import { checkToolsetReadiness } from "../agent/agentToolset.js";
import { forOneStart, startOptions, type StartOptions } from "../cli/ask/forOneStart.js";
import { chatMaxTokens } from "../llm/chatOutputLimit.js";
import { chatChoices, type ChatAi } from "../settings/chatSettings.js";
import { settingsFrom, settingsOf } from "../settings/settingsStore.js";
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

/**
 * How hard the AI thinks in a new chat, as the person usually wants it (docs/SETTINGS.md), or as the AI needs it. A flag
 * about thinking leaves all of it to the person. A chat that goes on keeps what it started with, so there only the needs
 * of the AI count. A setting typed for this start (`--set`) comes before the kept ones, and before the chat of a copy.
 */
export function usualThinking(workspace: string, typed: Pick<NativeChatOptions, "session" | "forkFrom" | "set" | "effort" | "thinking" | "reasoningEffort" | "thinkingBudget">, ai: ChatAi):
  { readonly flags: Pick<NativeChatOptions, "effort"> & StartOptions; readonly note?: string } {
  const asked = typed.session === undefined ? forOneStart(typed.set) : {}, level = asked["chat.effort"], more = startOptions(asked, ai);
  if ([typed.effort, typed.thinking, typed.reasoningEffort, typed.thinkingBudget].some(given => given !== undefined)) return { flags: more };
  const mine = level === undefined ? settingsOf(terminalPerson(workspace), { workspace }) : settingsFrom({ "chat.effort": level });
  const { value, from, note } = chatChoices(ai, mine, {}, level !== undefined).find(choice => choice.id === "chat.effort")!;
  if (from !== "ai" && (typed.session !== undefined || typed.forkFrom !== undefined && level === undefined)) return { flags: more };
  // The note matters where the AI decides, or where the person's own choice does not count.
  return { flags: value === "auto" ? more : { ...more, effort: String(value) }, ...(note !== undefined && (from === "ai" || mine.get("chat.effort") !== value) ? { note: level === undefined ? note : note.replace("Your usual choice", "The choice for this chat") } : {}) };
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

/** "Ask before everything" as the usual start (`start.way`), for a new chat with the tools of the folder: the same as
 *  `--approval-mode untrusted`. What the person typed about asking, and a preset, count instead. */
export function askAllAtStart(options: NativeChatOptions): NativeChatOptions {
  if ([options.session, options.forkFrom, options.approvalMode, options.approveTools, options.preset, options.plan].some(given => given !== undefined)
    || settingsOf(terminalPerson(options.workspace), { workspace: options.workspace }).get("start.way") !== "ask-all") return options;
  return (options.tools ?? chatDefaults(options.workspace, "", null).tools) === "workspace" ? { ...options, approvalMode: "untrusted" } : options;
}
