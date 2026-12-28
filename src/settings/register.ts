/**
 * Every personal setting of AMC, described once. The settings page, `amc settings`, the search, the API description and
 * docs/SETTINGS.md read it. A setting without a reader in the code fails tests/settings/register.test.ts.
 *
 * What counts for everybody in a workspace is not here. It stands in the signed files of the workspace (keptSettings.ts).
 */
import { ACCOUNT_SETTINGS } from "./register/account.js";
import { CHAT_SETTINGS } from "./register/chat.js";
import { FINE_SETTINGS } from "./register/fine.js";
import { CHATS_SETTINGS } from "./register/chats.js";
import { CODE_SETTINGS } from "./register/code.js";
import { COMMAND_SETTINGS } from "./register/commands.js";
import { HELPER_SETTINGS } from "./register/helpers.js";
import { KEY_SETTINGS } from "./register/keys.js";
import { LIMIT_SETTINGS } from "./register/limits.js";
import { LOOK_SETTINGS } from "./register/look.js";
import { MESSAGE_SETTINGS } from "./register/messages.js";
import { TOLD_SETTINGS } from "./register/told.js";
import { MODELS_SETTINGS } from "./register/models.js";
import { THINK_SETTINGS } from "./register/think.js";
import { WORK_SETTINGS } from "./register/work.js";
import { PAGE_SETTINGS } from "./register/page.js";
import { TERMINAL_SETTINGS } from "./register/terminal.js";
import { NEWS_SETTINGS } from "./register/news.js";
import type { ControlValue, Setting } from "./settingTypes.js";

export const SETTINGS = {
  ...LOOK_SETTINGS, ...ACCOUNT_SETTINGS, ...CHAT_SETTINGS, ...WORK_SETTINGS, ...MESSAGE_SETTINGS, ...LIMIT_SETTINGS, ...THINK_SETTINGS, ...FINE_SETTINGS, ...COMMAND_SETTINGS, ...HELPER_SETTINGS, ...PAGE_SETTINGS, ...CHATS_SETTINGS, ...KEY_SETTINGS, ...TERMINAL_SETTINGS, ...CODE_SETTINGS,
  ...MODELS_SETTINGS, ...TOLD_SETTINGS, ...NEWS_SETTINGS
} as const;
export type SettingId = keyof typeof SETTINGS;
export type ValueOf<K extends SettingId> = ControlValue<(typeof SETTINGS)[K]["control"]>;

export const SETTING_IDS = Object.freeze(Object.keys(SETTINGS) as SettingId[]);
export const isSettingId = (id: string): id is SettingId => Object.hasOwn(SETTINGS, id);
export const settingAt = (id: SettingId): Setting => SETTINGS[id];
