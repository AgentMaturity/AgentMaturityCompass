/** What the settings page, `amc settings` and the API show: every setting with its words, its value and where the value comes from. */
import { whyNotFast } from "../llm/fastRules.js";
import { fastTimes } from "../llm/providers/fastWays.js";
import { isPersonOnlyProvider } from "../llm/studioProviders.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { mainAi } from "../you/aboutYouCompanies.js";
import { readAboutYou } from "../you/aboutYouStore.js";
import { OWN_WAY, ownWay, ownWayStaysOut } from "../you/ownWay.js";
import { THIS_COMPUTER, type PersonalFileOptions } from "../you/personalFile.js";
import { chatChoices, type ChatAi, type ChatChoice } from "./chatSettings.js";
import { settingAt, SETTING_IDS, type SettingId } from "./register.js";
import { settingsSets, type SettingsSet } from "./profiles.js";
import type { Before } from "./lastChanges.js";
import { lastChange, settingsOf, startsWith, type SettingSource } from "./settingsStore.js";
import { SETTING_GROUPS, TAKES_EFFECT, type Setting, type SettingGroup, type SettingValue } from "./settingTypes.js";

export interface SettingView extends Omit<Setting, "takesEffect"> {
  readonly id: SettingId;
  readonly value: SettingValue | null;
  readonly from: SettingSource;
  /** What the organisation chose to begin with. It stands in the place of the default, and the person may change it. */
  readonly start?: SettingValue;
  readonly takesEffect: string;
  readonly own?: OwnChoice;
  /** The values that make sense for this person now, or that a rule leaves. */
  readonly offered?: readonly SettingValue[];
  /** Why there is nothing to choose yet, or the sentence about that rule. */
  readonly note?: string;
}
/** What stands beside a choice whose words the person writes. */
interface OwnChoice {
  readonly written: boolean;
  /** Why the words stay out of the chats when the person chooses it. */
  readonly note: string | null;
}
export interface SettingsView {
  /** All of them. The page leaves out a group that has nothing in it for this person. */
  readonly groups: readonly { readonly id: SettingGroup; readonly title: string; readonly about: string }[];
  readonly settings: readonly SettingView[];
  /** Whether AMC keeps changes for this person. Without an account the browser keeps them. */
  readonly keeps: boolean;
  /** What is wrong with the person's file. */
  readonly problem: string | null;
  /** What the last change replaced. Sent back as a change it takes that one back. Null: nothing to take back. */
  readonly before: Before | null;
  /** Ready sets of settings, then the ones that this person kept. */
  readonly sets: readonly SettingsSet[];
}

export const NOBODY = "Without an account AMC keeps no settings here. This browser can keep them.";

/**
 * "My own" among the ways of answering: under the name and with the words that the person gave it, and only while there is
 * something to choose. Neither the name nor the words are ever part of the setting.
 */
function withOwnWay<T extends { readonly id: string; readonly control: Setting["control"]; readonly value: SettingValue | null }>(row: T, person: string | null, options: PersonalFileOptions, note: string | null): T & { readonly own?: OwnChoice } {
  if (row.id !== "chat.style" || row.control.kind !== "choice") return row;
  const way = ownWay(person, options), { [OWN_WAY]: title, ...ready } = row.control.values, { reads } = settingAt("chat.style");
  const values = way === null && row.value !== OWN_WAY ? ready : { ...ready, [OWN_WAY]: way === null ? title! : `${title}: ${way.name}` };
  return { ...row, control: { ...row.control, values }, ...(way === null ? {} : { reads: { ...reads, [OWN_WAY]: way.text } }), own: { written: way !== null, note } };
}

/** Only an AI in the person's order can take over, so the page offers no other company. */
function mayTakeOver(person: string | null, options: PersonalFileOptions): Pick<SettingView, "offered" | "note"> {
  if (person === null) return { offered: [], note: "This needs an account, because AMC keeps your order of AIs there." };
  const kept = readAboutYou(person, options), order = kept === "damaged" ? [] : kept.order;
  const offered = [...new Set(order.map(({ provider }) => mainAi(provider)))];
  return order.length > 1 ? { offered } : { offered, note: "First put two AIs in your order on Connections." };
}

/** `words`: whose own way of answering stands among the choices. */
export function settingsView(person: string | null, options: PersonalFileOptions = {}, words = person): SettingsView {
  const mine = settingsOf(person, options), start = startsWith(person);
  const settings = SETTING_IDS.filter(id => !settingAt(id).once).map(id => {
    const setting = settingAt(id);
    return withOwnWay({ id, ...setting, value: mine.get(id), from: mine.source(id), takesEffect: TAKES_EFFECT[setting.takesEffect],
      ...(id in start && mine.source(id) !== "organisation" ? { start: start[id] } : {}), ...(id === "ai.fallback" ? mayTakeOver(person, options) : {}),
      ...(id === "code.hidden-words" && person === null ? { note: "This needs an account. Without one, AMC hides no words in your chats." } : {}),
      ...(id === "messages.outside" && person === null ? { offered: [], note: "This needs an account. Without one, AMC sends no news about your chats." } : {}),
      ...(id === "messages.outside" && person === THIS_COMPUTER ? { note: "This changes nothing here, because no account in this folder has the name of your computer account. Sign in to AMC in the browser and choose it there in Settings." } : {}),
      ...(id === "messages.outside" && person !== null && mine.source(id) === "organisation" ? { note: "AMC sends only news that you chose yourself. Your organisation fixed this setting, so AMC sends none." } : {}) }, words, options, ownWayStaysOut(words, options));
  });
  const groups = (Object.keys(SETTING_GROUPS) as SettingGroup[]).map(id => ({ id, ...SETTING_GROUPS[id] }));
  return { groups, settings, keeps: person !== null && mine.problem === null, problem: mine.problem, before: person === null || mine.problem !== null ? null : lastChange(person, options), sets: settingsSets(person, options) };
}

/** The faster way of an AI. It is no setting, because a setting can be kept for all new chats, and this one costs more each time. */
interface FastWay {
  /** How many times the usual price. */
  readonly times: number;
  /** Why it cannot be chosen here. */
  readonly why?: string;
}
function fastWay({ provider, model, tools, workspace, agentId }: ChatAi): { readonly fast?: FastWay } {
  const times = model === null ? null : fastTimes(provider, model);
  if (model === null || times === null) return {};
  const why = tools === "web" ? "A chat with the web keeps the usual speed." : whyNotFast(provider, model, workspace, agentId);
  return { fast: { times, ...(why === null ? {} : { why }) } };
}

/** What a new chat with this AI can choose, and what it starts with when nobody chooses. */
export function chatView(person: string | null, ai: ChatAi, workspace: string, words = person): { readonly settings: readonly (Omit<Setting, "takesEffect"> & ChatChoice & { readonly takesEffect: string; readonly own?: OwnChoice })[] } {
  // Where no chat ever has a folder, a switch for helpers would only stand in the way.
  const noFolder = person === null || ai.tools === "web" || isPersonOnlyProvider(ai.provider);
  return { ...fastWay(ai), settings: chatChoices(ai, settingsOf(person)).filter(({ id, never }) => never !== true && !settingAt(id).once && (!noFolder || settingAt(id).group !== "helpers") && (ai.tools === "web" || !id.startsWith("web."))).map(choice => {
    const setting = settingAt(choice.id);
    return withOwnWay({ ...setting, ...choice, takesEffect: TAKES_EFFECT[setting.takesEffect] }, words, {}, ownWayStaysOut(words, { workspace, ai: ai.provider }));
  }) };
}

/** The settings that pages need before they draw, without the ones that AMC came with. Null: the person never changed one, so the browser's own choices stay. */
export function pageSettings(person: string, options: PersonalFileOptions = {}): Readonly<Record<string, SettingValue | null>> | null {
  const mine = settingsOf(person, options), start = startsWith(person);
  const values = Object.fromEntries(SETTING_IDS.filter(id => settingAt(id).page === true && (mine.source(id) !== "default" || id in start)).map(id => [id, mine.get(id)]));
  return mine.kept || Object.keys(values).length > 0 ? values : null;
}

/** The settings beside the answer to "who is signed in". Nothing for a session without an account: then the browser keeps every choice itself. */
export function sessionSettings(principalId: string | null): { readonly settings?: ReturnType<typeof pageSettings> } {
  const person = principalId === null ? null : browserPerson(principalId);
  return person === null ? {} : { settings: pageSettings(person) };
}
