/** What an earlier chat was begun with, so that `amc chat --session` and /resume go on with it as it is. */
import { selectSupportedNativeTools } from "../agent/nativeToolCapabilities.js";
import { resolveAgentId } from "../fleet/paths.js";
import { askedBeforeAll } from "../harness/harnessRows.js";
import { isLoopbackHttp } from "../llm/loopbackHttp.js";
import { placeOf, usualBase } from "../llm/workspaceAis.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { ChangesRefused, chatHistory } from "../session/sessionRewindChanges.js";
import { helperLimits } from "../settings/chat/helpers.js";
import { programOptions } from "../settings/chatSettings.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../studio/nativeTaskDescriptors.js";
import { isPrivate } from "../studio/nativeTaskPrivate.js";
import { nativeTaskTools } from "../studio/nativeTaskTools.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { companyName, mainAi } from "../you/aboutYouCompanies.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import { leaveUnfit } from "./nativeChatDefaults.js";
import { loadChatSettings, type ChatSettings } from "./nativeChatInput.js";
import type { NativeChatOptions } from "./nativeChatOptions.js";
import { companyNamed } from "./nativeFirstUseGuide.js";
import { namedChats } from "./nativeInteractiveNavigation.js";
import { addressesOf } from "./starterAddresses.js";

export const BROWSER_COPY = "This chat was begun in the browser. It goes on here in a copy. The chat in the browser stays as it is.";
/** What another AI does not get, when only the words of a chat go along. */
export const STEPS_STAY = "The steps with tools stay in the chat until now, and so do pictures and PDFs.";

/** The words of a private chat go when the person ends it on the page, so no command of a person makes a copy that stays. */
export const PRIVATE_COPY = "This chat is private. Its words go when you end it, so AMC copies it only on the page.";

/** `id`: the number of the chat in the record, or the one in the address of its page. */
function browserChat(workspace: string, id: string): NativeTaskDescriptor | undefined {
  try { return [...new NativeTaskDescriptors(workspace).scan()].find(chat => chat.sessionId !== null && (chat.sessionId === id || chat.taskId === id)); }
  catch { return undefined; } // Without the list of the browser's chats the check of the settings still refuses a chat of another program.
}

export const isPrivateChat = (workspace: string, id: string): boolean => isPrivate(browserChat(workspace, id));

const NO_TOOL_LEFT = "None of the tools that this chat may use works here any more. Go on with it in the browser.";

/** What a person let this chat of the browser use, of the tools that the folder has today. A chat that has every tool of a new chat has no list of its own. */
function chosenTools(workspace: string, chat: NativeTaskDescriptor): Pick<ChatSettings, "onlyTools"> {
  const { principalId, agentId, toolNames: had } = chat, list = loadVerifiedToolsConfigSnapshot(workspace);
  if (had === undefined || !list.signatureValid) return {}; // the start of the chat says what is wrong with the list
  const { toolsNow, hadAll } = nativeTaskTools({ workspace, amcHome: undefined, unconfinedShell: false, validationConfig: undefined }), person = { principalId, agentId, demo: false };
  if (list.digestSha256 === chat.toolsDigest ? toolsNow(person).toolNames!.every(name => had.includes(name)) : hadAll(person, chat, had)) return {};
  const today = new Set(selectSupportedNativeTools(list).map(({ name }) => name)), left = had.filter(name => today.has(name));
  if (left.length === 0) throw new Error(NO_TOOL_LEFT);
  return { onlyTools: left.join(",") };
}

function choicesInBrowser(workspace: string, chat: NativeTaskDescriptor): ChatSettings {
  const { provider, model, tools, maxSteps, maxTokens, settings, mcp } = chat;
  const { stop, autoCompact, ...rest } = programOptions(provider, settings ?? {}), helpers = tools === "workspace" ? helperLimits(settings ?? {}) : null;
  return {
    provider, ...(provider === "stub" || model === null ? {} : { model }), tools: tools === "workspace" ? "workspace" : "none", ...chosenTools(workspace, chat), maxSteps: String(maxSteps), maxTokens: String(maxTokens),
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

/**
 * The address on this computer where a chat asked its AI, when it may go on there by itself. As for a new chat, a record alone
 * chooses none: it is the usual one, or one that this person used here (starterAddresses.ts). One that the folder names comes before both.
 */
export function addressBegun(workspace: string, provider: string | undefined, asked: string | undefined): string | undefined {
  try {
    if (provider === undefined || asked === undefined || !isLoopbackHttp(new URL(asked)) || placeOf(workspace, provider)?.own !== false) return undefined;
    return asked === usualBase(provider) || addressesOf(terminalPerson(workspace)).some(used => used.provider === provider && used.baseUrl === asked) ? asked : undefined;
  } catch { return undefined; } // The chat's own start reads the same files and says what is wrong with them.
}

/** Where this chat asked this AI, by its signed record. */
function askedAt(workspace: string, sessionId: string, provider: string): string | undefined {
  try { return chatHistory(workspace, sessionId).filter(row => row.event_type === "request/header").map(row => parseRequestHeaderMeta(row.meta_json)).find(one => one?.providerId === provider)?.physicalRoute?.baseUrl; }
  catch { return undefined; } // As above.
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
  return { settings: chat === undefined ? loadChatSettings(workspace, sessionId) ?? choicesInRecord(workspace, sessionId) : choicesInBrowser(workspace, chat), browser: chat !== undefined, sessionId,
    asks: wasAsked(workspace, sessionId, chat) ? { approvalMode: "untrusted" } : {} };
}

export interface ChatOpening {
  readonly options: NativeChatOptions;
  /** What the earlier chat brings along where the person typed nothing. */
  readonly saved: ChatSettings | null;
  /** `--session` named a chat of the browser, or the person named another AI: the copy is chosen when the AI is known. */
  readonly copy: boolean;
  /** The person named another AI, so the words may go along alone. */
  readonly written?: true;
  /** In a chat from the page another AI gets the words alone even when the tools match. */
  readonly browser?: true;
  /** What the person can do when there is no such copy. */
  readonly instead?: string;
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

/** What was chosen for the AI of one company says nothing about another's. What limits the chat stays. The length of an answer fits one model, so another model gets its usual one, as on the page Chat. */
const limitsOf = ({ tools, onlyTools, stop, helpers, servers, maxSteps, commandMinutes, commandOutputKb }: ChatSettings): ChatSettings =>
  ({ tools, onlyTools, stop, helpers, servers, maxSteps, commandMinutes, commandOutputKb });

const inSentence = (provider: string, model: string | undefined): string => provider === "stub" ? "made-up answers" : model === undefined ? companyName(provider) : `${escapeTerminalControls(model)} (${companyName(provider)})`;

/** "openai" names both ways to that company. The chat keeps the one it began with. */
const sameCompany = (named: string, own: string): boolean => named === own || named === mainAi(own);

/** A chat keeps the AI that it began with. When the person names another one, it goes on in a copy at once, as after /model. */
function withNamedAi(options: NativeChatOptions, begun: ChatSettings, own: string, workspace: string, sessionId: string): ChatOpening {
  const named = options.provider === undefined ? own : companyNamed(options.provider) ?? options.provider, { model } = options;
  const same = sameCompany(named, own), provider = same ? own : named;
  if (same && (model === undefined || model === begun.model)) return { options: { ...options, provider }, saved: begun, copy: false, words: null };
  // Without a model, or with a company that AMC does not know, a list asks for the AI before this sentence. The line above names it then.
  const chosen = provider === "stub" || model !== undefined && companyNamed(provider) !== null ? `, with ${inSentence(provider, model)}` : "";
  const { options: saved, notes } = same ? leaveUnfit({ ...begun, maxTokens: undefined }, provider, model!, { tools: begun.tools ?? "none", workspace, agentId: resolveAgentId(workspace) }) : { options: limitsOf(begun), notes: [] };
  return { options: { ...options, provider, session: undefined, forkFrom: sessionId, asBegun: true }, saved, copy: true, written: true,
    instead: `With its own AI it goes on as it is: amc chat --session ${sessionId}`,
    words: [`${nameOf(workspace, sessionId).replace(/^chat/, "Chat")} goes on here in a copy${chosen}. The chat until now stays as it is, with ${inSentence(own, begun.model)}.`, ...notes].join(" ") };
}

/** The choices for a chat that the person named at the start. Read only after the folder is trusted. */
export function openingOf(typed: NativeChatOptions, workspace: string): ChatOpening {
  const id = typed.session ?? typed.forkFrom;
  if (id === undefined) return { options: typed, saved: null, copy: false, words: null };
  const { settings, browser, sessionId, asks } = chatBegun(workspace, id), options = typedAsking(typed) ? typed : { ...typed, ...asks };
  // A chat without tools has nothing to choose from.
  const kept = (saved: ChatSettings | null): ChatSettings | null => saved !== null && typed.tools === "none" ? { ...saved, onlyTools: undefined } : saved;
  if (browser) {
    const own = settings?.provider, named = options.provider === undefined ? own : companyNamed(options.provider) ?? options.provider;
    const same = named === undefined || (own !== undefined && sameCompany(named, own));
    const sameModel = same && (options.model === undefined || options.model === settings?.model);
    const saved = settings === null || sameModel ? settings : same ? { ...settings, maxTokens: undefined } : limitsOf(settings);
    const asBegun = options.session !== undefined || options.asBegun === true;
    const limits = asBegun ? {} : { stop: undefined, maxSteps: undefined, commandMinutes: undefined, commandOutputKb: undefined };
    return { options: { ...options, ...(same && named !== own ? { provider: own } : {}), session: undefined, forkFrom: sessionId, ...(asBegun ? { asBegun: true } : {}) },
      saved: kept(saved === null ? null : { ...saved, ...limits }), browser: true, copy: options.session !== undefined || !sameModel, ...(sameModel ? {} : { written: true }), words: BROWSER_COPY };
  }
  const opening = settings?.provider === undefined ? { options, saved: settings, copy: false, words: null } : withNamedAi(options, settings, settings.provider, workspace, sessionId);
  // `--fork-from` begins like a new chat with the words of the old one. Another AI can get them alone.
  if (options.session === undefined && options.asBegun !== true) return { ...opening, options, saved: null, words: null };
  const words = opening.copy || options.session === undefined || settings === null ? opening.words : `Continuing ${nameOf(workspace, sessionId)} with its original settings.`;
  // Another AI of the same program answers at the same address. The usual one needs no word.
  const own = settings?.provider, at = own === undefined || options.baseUrl !== undefined || opening.options.provider !== own ? undefined : addressBegun(workspace, own, askedAt(workspace, sessionId, own));
  return { ...opening, ...(at !== undefined && at !== usualBase(own!) && { options: { ...opening.options, baseUrl: at } }), saved: kept(opening.saved), words };
}
