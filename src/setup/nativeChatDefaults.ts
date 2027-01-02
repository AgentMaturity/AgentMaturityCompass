import { existsSync } from "node:fs";
import { join } from "node:path";
import { CAREFUL_STEPS } from "../agent/answerSteps.js";
import { recordedLoopSteps } from "../agent/recordedSteps.js";
import type { CommandLimitOptions } from "../agent/commandLimits.js";
import { checkToolsetReadiness } from "../agent/agentToolset.js";
import { joinStops } from "../agent/runLimits.js";
import { instructionNote } from "../cli-instructions-commands.js";
import { versionNote } from "../computer/newerVersion.js";
import { forOneStart } from "../cli/ask/forOneStart.js";
import { withoutUnfit } from "../cli/fineFlags.js";
import { chatMaxTokens } from "../llm/chatOutputLimit.js";
import { canSummarise } from "../llm/thinkingSummary.js";
import { waitingMcp } from "../mcp/mcpForChat.js";
import { hooksNote } from "../extensions/hooksLeftThere.js";
import { bringPlaces } from "../importers/bringFinder.js";
import { FINE_NAMES, type FineFlags } from "../llm/fineValues.js";
import { fastTimes } from "../llm/providers/fastWays.js";
import { FINE_IDS } from "../settings/chat/fine.js";
import { keepsOwnInstruction } from "../prompt/ownInstruction.js";
import { chatChoices, programOptions, recordedChoices, type ChatAi, type Choices } from "../settings/chatSettings.js";
import { settingAt, type SettingId } from "../settings/register.js";
import { assertOwnWay, settingsFrom, settingsOf, type Settings } from "../settings/settingsStore.js";
import { inWords } from "../settings/settingTypes.js";
import { helpersRefusal } from "../studio/helpersOfChat.js";
import { actionPolicyState, executeOnApprovalClasses } from "../tools/guards/actionPolicyGuard.js";
import { stateRootHome } from "../utils/machineStateRoots.js";
import { CHAT_ABOUT_YOU_ENV, chatAboutYouEnv } from "../you/aboutYouChat.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import { OWN_WAY } from "../you/ownWay.js";
import { chattedBefore, loadChatSettings } from "./nativeChatInput.js";
import type { NativeChatOptions } from "./nativeChatOptions.js";

/** How an AI answers in a chat, beside its level of thinking. */
export interface AnswerFlags extends FineFlags {
  readonly cacheRetention?: string;
  readonly maxRetries?: string;
  readonly retryMaxDelay?: string;
  readonly retryMaxProviderDelay?: string;
  readonly patience?: string;
  /** usual, always or never (src/llm/thinkingSummary.ts). */
  readonly thinkingSummary?: string;
  readonly fast?: boolean;
}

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
    maxTokens: chatRoom(workspace, null, { provider, model }, {}),
    asksBeforeEffects: executeOnApprovalClasses(workspace).size > 0
  };
}

/** The output tokens one answer gets in the terminal when nobody typed a number: the length that the person chose, or more for an AI that thinks hard. */
export function chatRoom(workspace: string, agentId: string | null, ai: Pick<ChatAi, "provider" | "model">, options: Pick<NativeChatOptions, "maxTokens" | "session" | "effort" | "reasoningEffort" | "set">): string {
  const length = keptWith(workspace, options.session === undefined ? forOneStart(options.set) : {}).get("chat.max-tokens");
  return options.maxTokens ?? String(chatMaxTokens(ai.provider, ai.model, { effort: options.effort ?? options.reasoningEffort, length, workspace, agentId: agentId ?? "default" }));
}

/** What the person keeps, with the settings typed for this start (`--set`) over it. A level typed there also comes before the kept level of this one AI. */
function keptWith(workspace: string, asked: Choices): Pick<Settings, "get" | "source"> {
  const kept = settingsOf(terminalPerson(workspace), { workspace }), given = settingsFrom(asked);
  const from = (id: SettingId) => id in asked || (id === "ai.effort" && "chat.effort" in asked) ? given : kept;
  return { get: id => from(id).get(id), source: id => from(id).source(id) };
}

/**
 * How the AI thinks and answers in a new chat, as the person usually wants it (docs/SETTINGS.md), or as the AI needs it. A
 * typed flag wins, and a flag about thinking leaves all of it to the person. A chat that goes on keeps what it started with,
 * so there only the needs of the AI count. A setting typed for this start (`--set`) comes before the kept ones, and before
 * the chat of a copy.
 */
export function usualThinking(workspace: string, typed: Pick<NativeChatOptions, "session" | "forkFrom" | "set" | "effort" | "thinking" | "reasoningEffort" | "thinkingBudget"> & AnswerFlags, chosen: ChatAi):
  { readonly flags: Pick<NativeChatOptions, "effort"> & AnswerFlags; readonly note?: string } {
  const asked = typed.session === undefined ? forOneStart(typed.set) : {}, level = asked["chat.effort"], mine = keptWith(workspace, asked);
  const thinks = typed.effort ?? (typed.thinking === "disabled" ? "off" : typed.thinking);
  const choices = chatChoices({ ...chosen, workspace, ...(thinks === undefined ? {} : { effort: thinks }) }, mine, {}, level !== undefined);
  const counts = (id: SettingId): boolean => typed.session === undefined && (typed.forkFrom === undefined || id in asked);
  /** The value that somebody chose and that this AI takes. */
  const value = (id: SettingId): string | undefined => {
    const one = choices.find(choice => choice.id === id)!;
    return counts(id) && one.from !== "default" && one.value !== null && one.value !== "auto" ? String(one.value) : undefined;
  };
  // A typed limit for AMC's own pauses can be higher than the kept one, so it leaves both to the flags.
  const pause = typed.retryMaxDelay === undefined ? value("chat.longest-pause") : undefined;
  const rest: AnswerFlags = {
    cacheRetention: typed.cacheRetention ?? (value("chat.cache") === "longer" ? "long" : undefined),
    patience: typed.patience ?? value("chat.patience"),
    thinkingSummary: typed.thinkingSummary ?? ("chat.summary" in asked ? value("chat.summary") : undefined),
    maxRetries: typed.maxRetries ?? value("chat.retries"),
    retryMaxProviderDelay: typed.retryMaxProviderDelay ?? (pause === undefined ? undefined : String(Number(pause) * 1000)),
    ...Object.fromEntries(Object.entries(FINE_IDS).map(([id, name]) => [name, typed[name] ?? value(id as keyof typeof FINE_IDS)]))
  };
  if ([typed.effort, typed.thinking, typed.reasoningEffort, typed.thinkingBudget].some(given => given !== undefined)) return { flags: rest };
  const { value: effort, from, note } = choices.find(choice => choice.id === "chat.effort")!;
  if (from !== "ai" && !counts("chat.effort")) return { flags: rest };
  // The note matters where the AI decides, or where the person's own choice does not count.
  const stepsAside = from === "default" && (mine.source("chat.effort") !== "default" || mine.source("ai.effort") !== "default");
  return { flags: { ...rest, ...(effort === "auto" ? {} : { effort: String(effort) }) },
    ...(note !== undefined && (from === "ai" || stepsAside) ? { note: level === undefined ? note : note.replace("Your usual choice", "The choice for this chat") } : {}) };
}

/**
 * When a terminal chat asks for a summary of the thinking: as the person usually wants it. A chat that goes on keeps its own
 * wish, so one that began without it stays without. With another AI it goes on in a copy, and there the person's wish counts.
 */
export function chatSummary(workspace: string, { session, forkFrom }: Pick<NativeChatOptions, "session" | "forkFrom">, { provider, model }: ChatAi): string | undefined {
  if (model === null || !canSummarise(provider, model)) return undefined;
  const before = session ?? forkFrom, kept = before === undefined ? null : loadChatSettings(workspace, before);
  if (before !== undefined && (kept === null || (kept.provider === provider && kept.model === model))) return undefined;
  return keptWith(workspace, {}).get("chat.summary");
}

/**
 * Helpers of a chat with the tools of the folder, "3 5" for three at once and five minutes each: other AIs that read there
 * for its AI (`chat.helpers`). A chat that goes on keeps what it began with, as long as it has the tools for them and the organisation allows them. `note`:
 * the person wants helpers, and there is no room for them. Typed for this start (`--set`), that is refused.
 */
export function chatHelpers(workspace: string, typed: Pick<NativeChatOptions, "session" | "forkFrom" | "set" | "helpers" | "onlyTools">, tools: string): { readonly helpers?: string; readonly note?: string } {
  const before = typed.session ?? typed.forkFrom, asked = typed.session === undefined ? forOneStart(typed.set) : {}, mine = keptWith(workspace, asked);
  if (typed.helpers === "none" || tools !== "workspace") {
    if (asked["chat.helpers"] !== true) return {};
    throw new Error(typed.helpers === "none" ? "Say once whether the AI may use helpers: with --set chat.helpers, or with the other switch." : "Helpers read in your folder. Add --tools workspace.");
  }
  const now = "chat.helpers" in asked, kept = now ? undefined : typed.helpers ?? (before === undefined ? undefined : loadChatSettings(workspace, before)?.helpers);
  if (kept === undefined && ((before !== undefined && !now) || !mine.get("chat.helpers"))) return {};
  const why = mine.source("chat.helpers") === "organisation" && !mine.get("chat.helpers") ? "Your organisation switched them off."
    : typed.onlyTools === undefined ? helpersRefusal(workspace, {}, []) : "This chat has its own list of tools, and helpers bring theirs.";
  if (why === null) return { helpers: kept ?? `${mine.get("chat.helpers.at-once")} ${mine.get("chat.helpers.minutes")}` };
  if (now) throw new Error(why);
  return { note: `This chat has no helpers. ${why}` };
}

/**
 * The typed choices that this other AI can take, for `/model` in a chat, and a sentence for each one that goes. `place`: where
 * the chat runs, when the level of the AI before goes along too. `auto` puts the level back to the AI, also over a kept one.
 */
export function leaveUnfit<T extends AnswerFlags & Pick<NativeChatOptions, "effort" | "set">>(options: T, provider: string, model: string, place: Pick<ChatAi, "tools" | "workspace" | "agentId"> | null): { readonly options: T; readonly notes: readonly string[] } {
  if (options.effort === "auto") return leaveUnfit({ ...options, effort: undefined, set: [...options.set ?? [], "chat.effort=auto"] }, provider, model, place);
  const levels = place === null || options.effort === undefined ? null : chatChoices({ provider, model, ...place }, settingsFrom({})).find(one => one.id === "chat.effort")!;
  if (levels !== null && !(levels.offered ?? []).includes(options.effort!)) {
    const left = leaveUnfit({ ...options, effort: undefined }, provider, model, null);
    return { ...left, notes: [`This AI does not have the level “${inWords(settingAt("chat.effort").control, options.effort!)}”, so AMC leaves that out.`, ...left.notes] };
  }
  const { flags, lost } = withoutUnfit(provider, model, options), slower = options.fast === true && fastTimes(provider, model) === null;
  return { options: { ...options, ...flags, ...(slower ? { fast: undefined } : {}) },
    notes: [...(slower ? ["This AI has no faster way that AMC can use, so it answers at its usual speed and price."] : []), ...(lost === "" ? [] : [`This AI takes no ${lost}, so AMC leaves that out.`])] };
}

const COMMAND_NUMBERS = ["chat.command-time", "chat.command-output"] as const;

/** The numbers for commands: what counts for this start (`--set`), what was typed, then what a chat that goes on began with, or for a new one what the person usually wants. */
export function chatCommandLimits(workspace: string, typed: Pick<NativeChatOptions, "session" | "forkFrom" | "set" | "commandMinutes" | "commandOutputKb">, before: CommandLimitOptions | null = null): CommandLimitOptions {
  const asked = typed.session === undefined ? forOneStart(typed.set) : {};
  let from = before ?? {};
  if (typed.session === undefined && typed.forkFrom === undefined) {
    const mine = settingsOf(terminalPerson(workspace), { workspace });
    const { commandMinutes: minutes, commandOutputKb: kb } = programOptions("", Object.fromEntries(COMMAND_NUMBERS.map(id => [id, mine.get(id)])));
    from = { commandMinutes: minutes?.toString(), commandOutputKb: kb?.toString() };
  }
  return {
    commandMinutes: asked["chat.command-time"]?.toString() ?? typed.commandMinutes ?? from.commandMinutes,
    commandOutputKb: asked["chat.command-output"]?.toString() ?? typed.commandOutputKb ?? from.commandOutputKb
  };
}

/** A copy keeps every stop. Where two name the same limit, pass the smaller number. */
function copyStops(usual: readonly string[] | undefined, before: readonly string[] | undefined): readonly string[] | undefined {
  if (!usual || !before) return usual ?? before;
  const smaller = usual.filter(condition => {
    const [name, value] = condition.split(":"), earlier = before.find(one => one.startsWith(name + ":"));
    return earlier === undefined || Number(value) < Number(earlier.split(":")[1]);
  });
  return joinStops(smaller, before);
}

/**
 * When AMC shortens and when it stops a long chat, as the person usually wants it. A flag about shortening leaves all of that
 * to the person, a typed `--stop` only its own condition, and a chat that goes on keeps what it began with, also when AMC
 * has read the size of its AI since then. A setting typed for this start (`--set`) comes before the kept ones.
 */
export function usualLimits(workspace: string, typed: Pick<NativeChatOptions, "session" | "forkFrom" | "set" | "contextWindow" | "compactThreshold" | "keepRecentSteps" | "autoSummary" | "autoCompact" | "stop">, ai: ChatAi, copied?: readonly string[]):
  Pick<NativeChatOptions, "contextWindow" | "compactThreshold" | "keepRecentSteps" | "autoCompact" | "stop"> {
  const { contextWindow, compactThreshold, keepRecentSteps, autoCompact } = typed;
  const mine = typed.session !== undefined ? settingsFrom({}) : settingsOf(terminalPerson(workspace), { workspace });
  // How hard the AI thinks is no limit: usualThinking takes it along, or says that another AI cannot.
  const { "chat.effort": _level, ...asked } = typed.session === undefined ? forOneStart(typed.set) : {};
  const usual = programOptions(ai.provider, recordedChoices(chatChoices(ai, mine, asked)));
  const kept = typed.session === undefined ? copyStops(usual.stop, copied) : joinStops(usual.stop, loadChatSettings(workspace, typed.session)?.stop?.split(" "));
  const chosen = copied && typed.set ? programOptions(ai.provider, asked).stop : undefined;
  // What an organisation set is the most that counts, also beside a larger one that was typed or kept.
  const most = programOptions(ai.provider, recordedChoices(chatChoices(ai, settingsFrom({})))).stop;
  const stop = joinStops(copyStops(most, typed.stop), joinStops(chosen, kept));
  const holds = contextWindow ?? (ai.provider === "ollama" && autoCompact === false && typed.session === undefined ? usual.contextWindow?.toString() : undefined);
  if (contextWindow !== undefined || compactThreshold !== undefined || keepRecentSteps !== undefined || autoCompact === false || typed.autoSummary === false) return { contextWindow: holds, compactThreshold, keepRecentSteps, autoCompact, stop };
  return { stop, contextWindow: typed.session === undefined ? usual.contextWindow?.toString() : undefined, compactThreshold: usual.compactThreshold?.toString(), keepRecentSteps: usual.keepRecentSteps?.toString(), autoCompact: usual.autoCompact };
}

/** The steps for one answer: what the person typed, else the number a chat that goes on began with, or what the person usually wants. The stand-in AI needs two. */
export function usualSteps(workspace: string, { maxSteps, session, set }: Pick<NativeChatOptions, "maxSteps" | "session" | "set">, provider: string, copied?: string): string {
  const asked = maxSteps ?? (session === undefined ? forOneStart(set)["chat.steps"] : undefined) ?? copied;
  if (asked !== undefined) return String(asked);
  const began = session === undefined ? undefined : loadChatSettings(workspace, session)?.maxSteps;
  if (began !== undefined) return began;
  if (provider === "stub") return "2";
  if (session === undefined) return String(settingsOf(terminalPerson(workspace), { workspace }).get("chat.steps"));
  return String(recordedLoopSteps(workspace, session) ?? CAREFUL_STEPS);
}

/** What the AI of a chat is told besides the person's words. */
export interface ChatTold {
  /** How the AI answers. Null: the agent keeps its own instruction, as one from a signed preset with a persona does. */
  readonly style: string | null;
  /** Whether the AI gets what AMC knows about the person. */
  readonly aboutMe: boolean;
}

/** Until the first answer on this computer: where somebody who comes from another program finds what they have there. */
function bringNote(): readonly string[] {
  if (chattedBefore()) return [];
  const { claude, codex } = bringPlaces(), there = ([["Claude Code", claude], ["Codex", codex], ["pi", join(stateRootHome(), ".pi")]] as const).flatMap(([name, path]) => existsSync(path) ? [name] : []);
  return there.length === 0 ? [] : [`You have things of ${new Intl.ListFormat("en-GB").format(there)} on this computer. To see what AMC can use: amc bring`];
}

export const NOT_ABOUT_ME = "The AI gets nothing that AMC knows about you. The rules of this folder still count.";
/** What a chat says at its start: a newer AMC, what its AI is told, and what the person could still add. */
export function startNotes(workspace: string, tools: string, told: ChatTold, credentialsHome?: string): readonly string[] {
  const first = [...versionNote(workspace), ...(told.aboutMe ? [] : [NOT_ABOUT_ME])];
  if (tools !== "workspace") return first;
  if (!settingsOf(terminalPerson(workspace), { workspace }).get("start.tips")) return [...first, ...instructionNote(workspace)];
  const hooks = hooksNote(workspace); // it names `amc bring` too
  return [...first, ...instructionNote(workspace), ...waitingMcp(workspace, credentialsHome), ...(hooks.length > 0 ? hooks : bringNote())];
}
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

/** "Ask before everything" as the usual start (`start.way`), for a new chat with the tools of the folder: the same as
 *  `--approval-mode untrusted`. What the person typed about asking, and a preset, count instead. */
export function askAllAtStart(options: NativeChatOptions): NativeChatOptions {
  if ([options.session, options.forkFrom, options.approvalMode, options.approveTools, options.preset, options.plan].some(given => given !== undefined)
    || settingsOf(terminalPerson(options.workspace), { workspace: options.workspace }).get("start.way") !== "ask-all") return options;
  return (options.tools ?? chatDefaults(options.workspace, "", null).tools) === "workspace" ? { ...options, approvalMode: "untrusted" } : options;
}
