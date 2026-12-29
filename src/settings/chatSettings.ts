/**
 * The settings of one chat. A new chat takes what its person chose for it, then what the person keeps, then AMC's
 * defaults. The signed record of the chat holds every choice from its first message on, so the chat works the same way
 * until it ends.
 *
 * Not every AI takes every value. A kept choice that an AI lacks steps aside, with a sentence for the person. A choice
 * for this one chat is refused then, never replaced by another value.
 */
import { ANSWERS } from "./chat/answers.js";
import { FINE } from "./chat/fine.js";
import { COMMANDS } from "./chat/commands.js";
import { HELPERS } from "./chat/helpers.js";
import type { ChatAi, ChatOptions, Choices, ProgramOptions } from "./chat/option.js";
import { LONG_CHATS } from "./chat/limits.js";
import { STYLE } from "./chat/style.js";
import { THINKING } from "./chat/thinking.js";
import { WEB_SEARCH } from "./chat/web.js";
import { isSettingId, settingAt, SETTING_IDS, type SettingId } from "./register.js";
import { assertValue, knownSetting, settingsFrom, SettingsError, type Settings, type SettingSource } from "./settingsStore.js";
import { inWords, type SettingValue } from "./settingTypes.js";

export type { ChatAi, Choices } from "./chat/option.js";

/** What each setting of a chat does. Every subject has its file in src/settings/chat. */
const OPTIONS: ChatOptions = { ...THINKING, ...ANSWERS, ...COMMANDS, ...HELPERS, ...FINE, ...LONG_CHATS, ...STYLE, ...WEB_SEARCH };

/** One setting of one chat. */
export interface ChatChoice {
  readonly id: SettingId;
  readonly value: SettingValue | null;
  /** `chat`: chosen for this chat. `ai`: this AI works no other way here. */
  readonly from: SettingSource | "chat" | "ai";
  /** The values this AI takes, for a setting that depends on the AI. */
  readonly offered?: readonly SettingValue[];
  /** The ones among them that a usual choice may use without asking. */
  readonly known?: readonly SettingValue[];
  /** The value the AI takes when nobody chooses one, where its company names it. */
  readonly usual?: SettingValue;
  /** The highest value allowed here. A chat that holds more goes on with this one. */
  readonly highest?: SettingValue;
  /** The person keeps this value for this one AI. */
  readonly forAi?: true;
  /** This AI never has this setting. */
  readonly never?: true;
  /** Why a value is missing, or why the usual choice does not count here. */
  readonly note?: string;
}

const CHAT_IDS = SETTING_IDS.filter(id => settingAt(id).chat === true);

function choiceFor(id: SettingId, ai: ChatAi, kept: Pick<Settings, "get" | "source">, asked: SettingValue | undefined, tried: boolean): ChatChoice {
  const { control, title } = settingAt(id), option = OPTIONS[id], takes = option?.takes?.(ai);
  // The organisation's usual value stands above a value for one AI, and that one above the person's usual value. What the
  // organisation only gave to begin with never stands above what the person chose.
  const own = option?.ownIn === undefined || kept.source(id) === "organisation" || kept.source(option.ownIn) === "default" && kept.source(id) === "you" ? undefined : option.own?.(ai, kept);
  const has = (value: SettingValue | null, among: readonly SettingValue[] | undefined): boolean => among === undefined || value === control.default || value !== null && among.includes(value);
  if (asked !== undefined) {
    assertValue(id, asked);
    if (!has(asked, takes?.values)) throw new SettingsError("AI_LACKS_VALUE", 409, control.kind !== "choice" ? takes!.why : `This AI cannot use "${inWords(control, asked)}" for "${title}". ${takes!.why}`);
  }
  const mine: SettingValue | null = own ?? kept.get(id), from = own === undefined ? kept.source(id) : kept.source(option!.ownIn!);
  if (asked !== undefined && own !== undefined && from === "organisation" && asked !== own) throw new SettingsError("SET_BY_ORGANISATION", 403, `Your organisation set "${title}" for this AI.`);
  const limits = takes === undefined ? {} : { offered: takes.values, known: takes.known, ...(takes.usual === undefined ? {} : { usual: takes.usual }), ...(takes.highest === undefined ? {} : { highest: takes.highest }), ...(takes.never === undefined ? {} : { never: takes.never }) };
  if (takes?.needs !== undefined) return { id, value: takes.needs, from: "ai", ...limits, note: takes.why };
  const narrow = OPTIONS[id]?.narrow as ((ai: ChatAi, value: SettingValue) => SettingValue | null) | undefined;
  if (narrow !== undefined) {
    const part = narrow(ai, asked ?? kept.get(id)!);
    return part === null ? { id, value: control.default, from: "default" } : { id, value: part, from: asked === undefined ? kept.source(id) : "chat" };
  }
  if (asked !== undefined) return { id, value: asked, from: "chat", ...limits };
  // Who names one AI has chosen for it, so the level may also be one that AMC only offers to try.
  if (!has(mine, tried || own !== undefined ? takes?.values : takes?.known)) {
    return { id, value: control.default, from: "default", ...limits, note: `${from === "default" || from === "organisation" ? "Your organisation's" : "Your usual"} choice "${inWords(control, mine)}" does not count here. ${takes!.why}` };
  }
  return { id, value: mine, from, ...limits, ...(own === undefined ? {} : { forAi: true }), ...(takes !== undefined && (control.kind !== "choice" || takes.known.length < Object.keys(control.values).length - 1) ? { note: takes.why } : {}) };
}

/**
 * Every chat setting for this AI. `kept` is what the person keeps, or what the chat before a follow-up chat holds.
 * `tried`: this very model has already answered with those.
 */
export function chatChoices(ai: ChatAi, kept: Pick<Settings, "get" | "source">, asked: Choices = {}, tried = false): readonly ChatChoice[] {
  for (const name of Object.keys(asked)) if (settingAt(isSettingId(name) ? name : knownSetting(name)).chat !== true) throw new SettingsError("SETTING_UNKNOWN", 404, `AMC has no chat setting ${name}.`);
  const effort = ai.effort ?? String(choiceFor("chat.effort", ai, kept, asked["chat.effort"], tried).value);
  return CHAT_IDS.map(id => choiceFor(id, { ...ai, effort }, kept, asked[id], tried));
}

/** What goes into the signed record: each choice that somebody, the organisation or the AI made, and nothing for what AMC came with. */
export function recordedChoices(choices: readonly ChatChoice[]): Choices {
  return Object.fromEntries(choices.flatMap(({ id, value, from }) => value === null || ((from === "default" || from === "ai") && JSON.stringify(value) === JSON.stringify(settingAt(id).control.default)) ? [] : [[id, value]]));
}

/** The recorded choices as options of the program that runs the chat. The organisation's values are in the record already. */
export function programOptions(provider: string, recorded: Choices): ProgramOptions {
  const chosen = settingsFrom(recorded, {});
  const optionsOf = <K extends SettingId>(id: K): ProgramOptions => OPTIONS[id]?.program(provider, chosen.get(id)) ?? {};
  const parts = CHAT_IDS.map(id => optionsOf(id)), stop = parts.flatMap(part => part.stop ?? []);
  const { contextWindow, ...options } = Object.assign({}, ...parts, stop.length === 0 ? {} : { stop }) as ProgramOptions;
  // Without shortening only Ollama needs the size, and the program refuses both together for every other AI.
  return contextWindow === undefined || (options.autoCompact === false && provider !== "ollama") ? options : { ...options, contextWindow };
}
