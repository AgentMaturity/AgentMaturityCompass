/**
 * Every personal setting of AMC, described once. The settings page, `amc settings`, the search, the API description and
 * docs/SETTINGS.md read it. A setting without a reader in the code fails tests/settings/register.test.ts.
 *
 * Settings of a workspace are not here: they stay in their signed files, and the page links to the place that changes them.
 */
import { CHAT_SETTINGS } from "./register/chat.js";
import { LOOK_SETTINGS } from "./register/look.js";
import type { ControlValue, Setting } from "./settingTypes.js";

export const SETTINGS = { ...LOOK_SETTINGS, ...CHAT_SETTINGS } as const;
export type SettingId = keyof typeof SETTINGS;
export type ValueOf<K extends SettingId> = ControlValue<(typeof SETTINGS)[K]["control"]>;

export const SETTING_IDS = Object.freeze(Object.keys(SETTINGS) as SettingId[]);
export const isSettingId = (id: string): id is SettingId => Object.hasOwn(SETTINGS, id);
export const settingAt = (id: SettingId): Setting => SETTINGS[id];
