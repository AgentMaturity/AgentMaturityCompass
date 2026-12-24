/** What the settings page, `amc settings` and the API show: every setting with its words, its value and where the value comes from. */
import { isPersonOnlyProvider } from "../llm/studioProviders.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { mainAi } from "../you/aboutYouCompanies.js";
import { readAboutYou } from "../you/aboutYouStore.js";
import type { PersonalFileOptions } from "../you/personalFile.js";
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
  /** The values that make sense for this person now. */
  readonly offered?: readonly SettingValue[];
  /** Why there is nothing to choose yet. */
  readonly note?: string;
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

/** Only an AI in the person's order can take over, so the page offers no other company. */
function mayTakeOver(person: string | null, options: PersonalFileOptions): Pick<SettingView, "offered" | "note"> {
  if (person === null) return { offered: [], note: "This needs an account, because AMC keeps your order of AIs there." };
  const kept = readAboutYou(person, options), order = kept === "damaged" ? [] : kept.order;
  const offered = [...new Set(order.map(({ provider }) => mainAi(provider)))];
  return order.length > 1 ? { offered } : { offered, note: "First put two AIs in your order on Connections." };
}

export function settingsView(person: string | null, options: PersonalFileOptions = {}): SettingsView {
  const mine = settingsOf(person, options), start = startsWith(person);
  const settings = SETTING_IDS.filter(id => !settingAt(id).once).map(id => {
    const setting = settingAt(id);
    return { id, ...setting, value: mine.get(id), from: mine.source(id), takesEffect: TAKES_EFFECT[setting.takesEffect],
      ...(id in start && mine.source(id) !== "organisation" ? { start: start[id] } : {}), ...(id === "ai.fallback" ? mayTakeOver(person, options) : {}) };
  });
  const groups = (Object.keys(SETTING_GROUPS) as SettingGroup[]).map(id => ({ id, ...SETTING_GROUPS[id] }));
  return { groups, settings, keeps: person !== null && mine.problem === null, problem: mine.problem, before: person === null || mine.problem !== null ? null : lastChange(person, options), sets: settingsSets(person, options) };
}

/** What a new chat with this AI can choose, and what it starts with when nobody chooses. */
export function chatView(person: string | null, ai: ChatAi): { readonly settings: readonly (Omit<Setting, "takesEffect"> & ChatChoice & { readonly takesEffect: string })[] } {
  // Where no chat ever has a folder, a switch for helpers would only stand in the way.
  const never = person === null || ai.tools === "web" || isPersonOnlyProvider(ai.provider);
  return { settings: chatChoices(ai, settingsOf(person)).filter(({ id }) => !settingAt(id).once && (!never || settingAt(id).group !== "helpers") && (ai.tools === "web" || !id.startsWith("web."))).map(choice => {
    const setting = settingAt(choice.id);
    return { ...setting, ...choice, takesEffect: TAKES_EFFECT[setting.takesEffect] };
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
