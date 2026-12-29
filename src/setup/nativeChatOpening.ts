/** What an earlier chat was begun with, so that `amc chat --session` and /resume go on with it as it is. */
import { resolveAgentId } from "../fleet/paths.js";
import { askedBeforeAll } from "../harness/harnessRows.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { ChangesRefused, chatHistory } from "../session/sessionRewindChanges.js";
import { helperLimits } from "../settings/chat/helpers.js";
import { programOptions } from "../settings/chatSettings.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../studio/nativeTaskDescriptors.js";
import { isPrivate } from "../studio/nativeTaskPrivate.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { loadChatSettings, type ChatSettings } from "./nativeChatInput.js";
import type { NativeChatOptions } from "./nativeChatOptions.js";
import { companyNamed } from "./nativeFirstUseGuide.js";
import { namedChats } from "./nativeInteractiveNavigation.js";

export const BROWSER_COPY = "This chat was begun in the browser. It goes on here in a copy. The chat in the browser stays as it is.";

/** The words of a private chat go when the person ends it on the page, so no command of a person makes a copy that stays. */
export const PRIVATE_COPY = "This chat is private. Its words go when you end it, so AMC copies it only on the page.";

/** `id`: the number of the chat in the record, or the one in the address of its page. */
function browserChat(workspace: string, id: string): NativeTaskDescriptor | undefined {
  try { return [...new NativeTaskDescriptors(workspace).scan()].find(chat => chat.sessionId !== null && (chat.sessionId === id || chat.taskId === id)); }
  catch { return undefined; } // Without the list of the browser's chats the check of the settings still refuses a chat of another program.
}

export const isPrivateChat = (workspace: string, id: string): boolean => isPrivate(browserChat(workspace, id));

function choicesInBrowser({ provider, model, tools, toolNames, maxSteps, maxTokens, settings, mcp }: NativeTaskDescriptor): ChatSettings {
  const { stop, autoCompact, ...rest } = programOptions(provider, settings ?? {}), helpers = tools === "workspace" ? helperLimits(settings ?? {}) : null;
  return {
    provider, ...(provider === "stub" || model === null ? {} : { model }), tools: tools === "workspace" ? "workspace" : "none", maxSteps: String(maxSteps), maxTokens: String(maxTokens),
    ...(tools === "workspace" && toolNames ? { onlyTools: toolNames.join(",") } : {}),
    ...Object.fromEntries(Object.entries(rest).flatMap(([key, value]) => value === undefined ? [] : [[key, String(value)]])),
    ...(helpers === null ? {} : { helpers: `${helpers.atOnce} ${helpers.minutes}` }), ...(autoCompact === false ? { autoCompact } : {}), ...(stop === undefined ? {} : { stop: stop.join(" ") }),
    ...(mcp === undefined ? {} : { servers: mcp.map(({ id, sha256 }) => ({ name: id, sha256 })) })
  };
}

/** The AI that was asked last, and that it had no tools. The signed record names nothing else in a readable form. */
function choicesInRecord(workspace: string, sessionId: string): ChatSettings | null {
  try {
    const header = chatHistory(workspace, sessionId).filter(row => row.event_type === "request/header").at(-1);
    const asked = header === undefined ? null : parseRequestHeaderMeta(header.meta_json);
    return asked === null ? null : { provider: asked.providerId, ...(asked.providerId === "stub" ? {} : { model: asked.model, ...(asked.toolSchemaEventId === null ? { tools: "none" } : {}) }) };
  } catch (error) {
    if (error instanceof ChangesRefused && error.code === "UNKNOWN") throw error;
    return null; // The chat's own start reads the same record and says what is wrong with it.
  }
}

/** Whether the person was asked before every step at the end of this chat. The signed row of its last answer says so, and for a chat of the browser its own record. */
function wasAsked(workspace: string, sessionId: string, chat: NativeTaskDescriptor | undefined): boolean {
  if (chat !== undefined) return chat.way === "ask-all" || chat.wayBefore !== undefined || chat.approvalMode === "untrusted";
  try { return askedBeforeAll(chatHistory(workspace, sessionId)); }
  catch { return false; } // The chat's own start reads the same record and says what is wrong with it.
}

/** `browser`: another program wrote it, so it goes on in a copy only. `asks`: what the person had chosen about being asked, where
 *  that is stricter than usual. Throws when it may not go on here at all. */
export function chatBegun(workspace: string, id: string): { readonly settings: ChatSettings | null; readonly browser: boolean; readonly sessionId: string; readonly asks: { readonly approvalMode?: "untrusted" } } {
  const chat = browserChat(workspace, id), sessionId = chat?.sessionId ?? id;
  if (isPrivate(chat)) throw new Error(PRIVATE_COPY);
  return { settings: chat === undefined ? loadChatSettings(workspace, sessionId) ?? choicesInRecord(workspace, sessionId) : choicesInBrowser(chat), browser: chat !== undefined, sessionId,
    asks: wasAsked(workspace, sessionId, chat) ? { approvalMode: "untrusted" } : {} };
}

export interface ChatOpening {
  readonly options: NativeChatOptions;
  /** What the earlier chat brings along where the person typed nothing. */
  readonly saved: ChatSettings | null;
  /** `--session` named a chat of the browser: its copy is chosen when the AI is known. */
  readonly copy: boolean;
  readonly words: string | null;
}

/** What the person typed about asking counts, and so does a set-up. */
const typedAsking = ({ approvalMode, approveTools, preset, tools }: NativeChatOptions): boolean => [approvalMode, approveTools, preset].some(given => given !== undefined) || tools === "none";

/** The name in quotes, else the number, which nobody has to know. */
export function nameOf(workspace: string, sessionId: string): string {
  try {
    const name = namedChats(workspace, resolveAgentId(workspace)).find(({ chat }) => chat.sessionId === sessionId)?.name;
    return name ? `“${escapeTerminalControls(name)}”` : `chat ${sessionId}`;
  } catch { return `chat ${sessionId}`; }
}

/** The choices for a chat that the person named at the start. Read only after the folder is trusted. */
export function openingOf(typed: NativeChatOptions, workspace: string): ChatOpening {
  const id = typed.session ?? typed.forkFrom;
  if (id === undefined) return { options: typed, saved: null, copy: false, words: null };
  const { settings, browser, sessionId, asks } = chatBegun(workspace, id), options = typedAsking(typed) ? typed : { ...typed, ...asks };
  // What was chosen for the AI of one company says nothing about another's. What limits the chat stays. The length of an answer fits one model, so another model gets its usual one, as on the page Chat.
  const same = options.provider === undefined || (companyNamed(options.provider) ?? options.provider) === settings?.provider;
  const sameModel = same && (options.model === undefined || options.model === settings?.model);
  const compatible = settings === null || sameModel ? settings : same ? { ...settings, maxTokens: undefined } : {
    tools: settings.tools, onlyTools: settings.onlyTools, stop: settings.stop, helpers: settings.helpers, servers: settings.servers,
    maxSteps: settings.maxSteps, commandMinutes: settings.commandMinutes, commandOutputKb: settings.commandOutputKb
  };
  const kept = compatible && typed.tools === "none" ? { ...compatible, onlyTools: undefined } : compatible;
  if (!browser) return options.session === undefined ? { options, saved: options.asBegun === true ? kept : null, copy: false, words: null }
    : { options, saved: settings, copy: false, words: settings === null ? null : `Continuing ${nameOf(workspace, sessionId)} with its original settings.` };
  return { options: { ...options, session: undefined, forkFrom: sessionId }, saved: kept, copy: options.session !== undefined, words: BROWSER_COPY };
}
