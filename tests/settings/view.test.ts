/** What the settings page, `amc settings` and the API show about a person's settings. */
import { describe, expect, test, vi } from "vitest";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());

import { SETTING_IDS } from "../../src/settings/register.js";
import { SETTING_GROUPS } from "../../src/settings/settingTypes.js";
import { changeSettings, resetSettings } from "../../src/settings/settingsStore.js";
import { chatView, pageSettings, settingsView } from "../../src/settings/settingsView.js";
import { installLayer } from "../helpers/managedLayer.js";
import { at, leave, ownHome, PERSON } from "./home.js";

ownHome();
const row = (id: string, person: string | null = PERSON) => settingsView(person).settings.find(setting => setting.id === id);

describe("the settings of a person", () => {
  test("every setting is there with its words, its value and where the value comes from, beside every group", () => {
    const view = settingsView(PERSON);
    expect(view).toMatchObject({ keeps: true, problem: null });
    expect(view.settings.map(({ id }) => id)).toEqual(SETTING_IDS.filter(id => id !== "chat.private")); // a person takes that one anew for each chat
    expect(view.groups.slice(0, 3)).toEqual([{ id: "look", title: "Look and reading", about: "How AMC looks to you." }, { id: "account", title: "Your account", about: "How long you stay signed in, and when AMC locks." }, { id: "chat", title: "Chat", about: "How your chats work." }]);
    expect(view.groups.map(({ id }) => id)).toEqual(Object.keys(SETTING_GROUPS));
    expect(row("look.glass")).toMatchObject({ group: "look", title: "See-through panels", value: true, from: "default", takesEffect: "At once", page: true, control: { kind: "switch", default: true } });
    expect(row("chat.effort")).toMatchObject({ value: "auto", from: "default", takesEffect: "In new chats", chat: true });
  });

  test("shows what the person chose, and what the organisation set", () => {
    changeSettings(PERSON, { "look.theme": "dark", "chat.effort": "high" });
    installLayer({ person: { settings: { "chat.effort": "low" } } });
    expect([row("look.theme"), row("chat.effort"), row("look.depth")].map(setting => [setting?.value, setting?.from])).toEqual([["dark", "you"], ["low", "organisation"], ["simple", "default"]]);
    expect(row("look.theme", null)).toMatchObject({ value: "auto", from: "default" });
  });

  test("keeps nothing without an account, and nothing while the file cannot be read", () => {
    expect(settingsView(null)).toMatchObject({ keeps: false, problem: null });
    leave("not json");
    expect(settingsView(PERSON)).toMatchObject({ keeps: false, problem: expect.stringMatching(/^AMC cannot read the file with your settings/) });
  });
});

describe("what comes with the sign-in", () => {
  test("nothing at all for a person who never changed a setting, so the browser's own choices stay", () => {
    expect(pageSettings(PERSON)).toBeNull();
  });

  test("then only what differs from what AMC came with, and only what pages read", () => {
    changeSettings(PERSON, { "look.theme": "dark", "chat.effort": "high" });
    expect(pageSettings(PERSON)).toEqual({ "look.theme": "dark" });
    changeSettings(PERSON, { "look.theme": null });
    expect(pageSettings(PERSON)).toEqual({}); // this person decided, so an old choice of the browser goes
    resetSettings(PERSON);
    expect(pageSettings(PERSON)).toEqual({});
  });

  test("the organisation's value also reaches a person who never changed one", () => {
    installLayer({ person: { settings: { "chat.effort": "low" } } });
    expect(pageSettings(PERSON)).toBeNull();
    installLayer({ person: { settings: { "look.motion": false } } });
    expect(pageSettings(PERSON)).toEqual({ "look.motion": false });
  });

  test("another home is another person's", () => {
    changeSettings(PERSON, { "look.theme": "dark" }, { amcHome: at.project });
    expect([pageSettings(PERSON), pageSettings(PERSON, { amcHome: at.project })]).toEqual([null, { "look.theme": "dark" }]);
  });
});

test("a new chat shows each chat setting with what this AI takes of it", () => {
  changeSettings(PERSON, { "chat.effort": "high" });
  const effort = (provider: string, model: string | null, tools = "none", person: string | null = PERSON) => chatView(person, { provider, model, tools }, at.project).settings.find(({ id }) => id === "chat.effort");
  expect(chatView(PERSON, { provider: "stub", model: null, tools: "none" }, at.project).settings.every(({ chat }) => chat)).toBe(true);
  expect(effort("anthropic", "claude-opus-5")).toMatchObject({ title: "How hard the AI thinks", value: "high", from: "you", offered: ["off", "low", "medium", "high", "xhigh", "max"], takesEffect: "In new chats" });
  expect(effort("anthropic", "claude-opus-5", "none", null)).toMatchObject({ value: "auto", from: "default" });
  expect(effort("deepseek", "deepseek-chat")).toMatchObject({ value: "high", from: "you", offered: ["off", "low", "high", "max"] });
});

test("the switch for helpers is there for a person with an AI that can have a folder, and nowhere else", () => {
  const helpers = (provider: string, tools: string, person: string | null = PERSON) => chatView(person, { provider, model: null, tools }, at.project).settings.filter(({ group }) => group === "helpers").map(({ id }) => id);
  const all = ["chat.helpers", "chat.helpers.may", "chat.helpers.effort", "chat.helpers.at-once", "chat.helpers.minutes"];
  expect([helpers("anthropic", "none"), helpers("anthropic", "workspace")]).toEqual([["chat.helpers"], all]);
  expect([helpers("anthropic", "web"), helpers("codex", "none"), helpers("chatgpt", "none"), helpers("ondevice", "none"), helpers("anthropic", "workspace", null)]).toEqual([[], [], [], [], []]);
});

test("only the person can choose to send news outside AMC", () => {
  expect(row("messages.outside", null)).toMatchObject({ offered: [], note: "This needs an account. Without one, AMC sends no news about your chats." });
  changeSettings(PERSON, { "messages.outside": ["answers"] });
  expect(row("messages.outside")).toMatchObject({ value: ["answers"], from: "you" });
  installLayer({ person: { settings: { "messages.outside": ["questions"] } } });
  expect(row("messages.outside")).toMatchObject({ from: "organisation", note: "AMC sends only news that you chose yourself. Your organisation fixed this setting, so AMC sends none." });
});
