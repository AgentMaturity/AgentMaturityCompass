import { checkToolsetReadiness } from "../agent/agentToolset.js";
import { instructionNote } from "../cli-instructions-commands.js";
import { forOneStart, startOptions, type StartOptions } from "../cli/ask/forOneStart.js";
import { chatMaxTokens } from "../llm/chatOutputLimit.js";
import { keepsOwnInstruction } from "../prompt/ownInstruction.js";
import { chatChoices, type ChatAi } from "../settings/chatSettings.js";
import { assertOwnWay, settingsFrom, settingsOf } from "../settings/settingsStore.js";
import { actionPolicyState, executeOnApprovalClasses } from "../tools/guards/actionPolicyGuard.js";
import { CHAT_ABOUT_YOU_ENV, chatAboutYouEnv } from "../you/aboutYouChat.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import { OWN_WAY } from "../you/ownWay.js";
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

/** What the AI of a chat is told besides the person's words. */
export interface ChatTold {
  /** How the AI answers. Null: the agent keeps its own instruction, as one from a signed preset with a persona does. */
  readonly style: string | null;
  /** Whether the AI gets what AMC knows about the person. */
  readonly aboutMe: boolean;
}

export const NOT_ABOUT_ME = "The AI gets nothing that AMC knows about you. The rules of this folder still count.";
/** What a chat says at its start about what its AI is told. */
export const startNotes = (workspace: string, tools: string, told: ChatTold): readonly string[] =>
  [...(told.aboutMe ? [] : [NOT_ABOUT_ME]), ...(tools === "workspace" ? instructionNote(workspace) : [])];
/** What the program that asks the AI has to know of it. */
export const aboutYouEnvOf = (told: ChatTold): ReturnType<typeof chatAboutYouEnv> => chatAboutYouEnv(told.aboutMe, told.style === OWN_WAY);

/** A chat that goes on is told what it was told before, a new one what the person usually wants. When AMC has no
 * settings of the chat before, the person's usual word about their own lines counts. `set`: typed for this start. */
export function toldInChat(workspace: string, agentId: string, goesOn: string | null, presetPersona: boolean, set?: readonly string[]): ChatTold {
  const before = goesOn === null ? null : loadChatSettings(workspace, goesOn), person = terminalPerson(workspace), usual = settingsOf(person, { workspace });
  const { "chat.style": style, "chat.about-me": aboutMe } = forOneStart(set);
  assertOwnWay(person, style === undefined ? {} : { "chat.style": style }, { workspace });
  return {
    style: presetPersona || keepsOwnInstruction(workspace, { agentId }) ? null : style !== undefined ? String(style) : goesOn === null ? usual.get("chat.style") : before?.style ?? "normal",
    aboutMe: process.env[CHAT_ABOUT_YOU_ENV] === undefined && (aboutMe !== undefined ? aboutMe === true : before === null ? usual.get("chat.about-me") : before.aboutMe !== "off")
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
