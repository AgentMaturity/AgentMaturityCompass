/**
 * `--set name=value` of `amc ask` and `amc chat`: a chat setting for this one start. The names and the values are those of
 * the settings page (docs/SETTINGS_LIST.md). What the organisation decided stays, and the person's own settings do not change.
 */
import { isDeepStrictEqual } from "node:util";
import { typed } from "../../cli-settings-commands.js";
import { findClosest } from "../../repl/replParser.js";
import { chatChoices, type ChatAi, type Choices } from "../../settings/chatSettings.js";
import { keptSetting } from "../../settings/keptSettings.js";
import { isSettingId, settingAt, SETTING_IDS } from "../../settings/register.js";
import { assertValue, settingsFrom } from "../../settings/settingsStore.js";
import { SETTING_GROUPS } from "../../settings/settingTypes.js";
import { AskRefusal } from "./askWords.js";

/** What only a chat on the page can do. Taken here, it would say yes and do nothing. */
const ONLY_ON_THE_PAGE: Readonly<Record<string, string>> = {
  "chat.private": "A private chat starts on the page Chat, with New private chat. In the terminal every chat is an ordinary one.",
  "chat.summary": "AMC asks for a summary of the thinking only in a chat on the page Chat."
};

/** The typed settings, each one checked: a name of a chat setting, a value that it takes, and nothing that the organisation set. */
export function forOneStart(set: readonly string[] = []): Choices {
  return Object.fromEntries(set.map(word => {
    const at = word.indexOf("="), name = word.slice(0, at === -1 ? undefined : at).trim();
    if (at < 1) throw new AskRefusal("Type a name, = and a value behind --set, for example: --set chat.effort=high");
    if (!isSettingId(name)) {
      if (keptSetting(name) !== undefined) throw new AskRefusal(`${name} counts for everybody in this folder, not for one chat. An owner changes it with: amc settings set ${name}`);
      const close = findClosest(name, SETTING_IDS.filter(id => settingAt(id).chat === true && settingAt(id).once !== true))[0];
      throw new AskRefusal(`AMC has no setting with the name ${name}. ${close === undefined ? "See all names with: amc settings list" : `Did you mean ${close}?`}`);
    }
    if (Object.hasOwn(ONLY_ON_THE_PAGE, name)) throw new AskRefusal(ONLY_ON_THE_PAGE[name]!);
    const setting = settingAt(name), value = typed(setting, setting.control.kind === "list" || setting.control.kind === "map" ? word.slice(at + 1).split(",") : [word.slice(at + 1).trim()]);
    if (setting.once === true) throw new AskRefusal(`${name} is a choice for a new chat on the page of AMC. A chat in the terminal cannot take it.`);
    if (setting.chat !== true) throw new AskRefusal(`${name} belongs to "${SETTING_GROUPS[setting.group].title}". It has no meaning for one chat.`);
    assertValue(name, value);
    // Only a chat on the page reads helper limits from its signed record.
    if (setting.group === "helpers") throw new AskRefusal(`Choose ${name} on the Chat page. A terminal chat cannot use this setting.`);
    return [name, value];
  }));
}

/** Refuses what this start cannot do, before the first question goes out. */
export function assertForOneStart(set: readonly string[] | undefined, start: { readonly session?: string; readonly thinking: boolean }, ai: ChatAi): void {
  const asked = forOneStart(set);
  if (Object.keys(asked).length === 0) return;
  if (start.session !== undefined) throw new AskRefusal("A chat that you open again works as it began. Leave out --set, or start a new chat.");
  if (start.thinking && asked["chat.effort"] !== undefined) throw new AskRefusal("Say once how hard the AI thinks: with --set chat.effort, or with the other switch.");
  // An AI that works in one way only answers with that way, and says why.
  for (const { id, value, note } of chatChoices(ai, settingsFrom({}), asked)) {
    if (asked[id] === undefined) continue;
    if (settingAt(id).group === "helpers" || id.startsWith("web.")) throw new AskRefusal(`AMC takes ${id} only on the page Chat.`);
    if (!isDeepStrictEqual(value, asked[id])) throw new AskRefusal(`This AI cannot take ${id} from you here.${note === undefined ? "" : ` ${note}`}`);
  }
}

/** Options as the switches of `agent-loop run`: reasoningEffort is --reasoning-effort, autoCompact false is --no-auto-compact, and a list repeats its switch. */
export const asSwitches = (options: object): string[] =>
  Object.entries(options).flatMap(([name, value]) => {
    const flag = name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
    return value === undefined || value === true ? [] : value === false ? [`--no-${flag}`] : [value].flat().flatMap(one => [`--${flag}`, String(one)]);
  });
