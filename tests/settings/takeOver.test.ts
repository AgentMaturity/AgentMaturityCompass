/** "When my AI does not answer, go on with": which AI may answer without a question. */
import { describe, expect, test, vi } from "vitest";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());

import { shown, typed } from "../../src/cli-settings-commands.js";
import { settingAt } from "../../src/settings/register.js";
import { changeSettings } from "../../src/settings/settingsStore.js";
import { settingsView } from "../../src/settings/settingsView.js";
import { mayTakeOver } from "../../src/studio/chatNext.js";
import { STUDIO_NATIVE_PROVIDERS } from "../../src/llm/studioProviders.js";
import { aiName, mainAi } from "../../src/you/aboutYouCompanies.js";
import { changeAboutYou } from "../../src/you/aboutYouStore.js";
import { ownHome, PERSON } from "./home.js";

ownHome();
const ID = "ai.fallback", CLAUDE = { provider: "anthropic", model: "a" } as const, HERE = { provider: "ollama", model: "b" } as const;
const next = (provider: "openai-responses" | "gemini" | "lmstudio") => ({ provider, model: "m", name: "", sentence: "", online: provider !== "lmstudio" });
const row = (person: string | null = PERSON) => settingsView(person).settings.find(({ id }) => id === ID)!;

describe("an AI may answer without a question", () => {
  test("only when the person ticked its company", () => {
    expect(mayTakeOver(CLAUDE, "NO_CONTACT", PERSON, next("openai-responses"), 2)).toBe(false);
    changeSettings(PERSON, { [ID]: ["openai"] });
    expect(mayTakeOver(CLAUDE, "NO_CONTACT", PERSON, next("openai-responses"), 2)).toBe(true); // both ways to OpenAI are one company
    expect(mayTakeOver(CLAUDE, "NO_CONTACT", PERSON, next("gemini"), 2)).toBe(false);
  });

  test("only when no answer came, and not after a key or a sign-in was refused", () => {
    changeSettings(PERSON, { [ID]: ["openai"] });
    const may = (code: string) => mayTakeOver(CLAUDE, code, PERSON, next("openai-responses"), 1);
    expect(["NO_CONTACT", "AI_BUSY", "QUOTA", "PLAN_USED_UP"].filter(may)).toHaveLength(4);
    expect(["KEY_REFUSED", "SIGN_IN_AGAIN", "PLAN_NOT_ALLOWED", "DAY_LIMIT", "AI_REFUSED"].filter(may)).toEqual([]);
  });

  test("never as the first way out of this computer, and once for each message", () => {
    changeSettings(PERSON, { [ID]: ["openai", "lmstudio"] });
    expect(mayTakeOver(HERE, "NO_CONTACT", PERSON, next("openai-responses"), 1)).toBe(false);
    expect(mayTakeOver({ provider: "ondevice", model: "small" }, "NO_CONTACT", PERSON, next("openai-responses"), 1)).toBe(false);
    expect(mayTakeOver(HERE, "NO_CONTACT", PERSON, next("lmstudio"), 1)).toBe(true);
    const before = { ...HERE, tookOver: { provider: "vllm" as const, message: 3 } };
    expect([3, 4].map(message => mayTakeOver(before, "NO_CONTACT", PERSON, next("lmstudio"), message))).toEqual([false, true]);
  });
});

describe("the setting", () => {
  test("knows every AI of a chat by its first name", () => {
    const { control } = settingAt(ID);
    const values = control.kind === "list" ? control.values! : {};
    const ais = [...STUDIO_NATIVE_PROVIDERS, "chatgpt", "ondevice"].filter(ai => ai !== "stub").map(mainAi);
    expect(Object.keys(values).sort()).toEqual([...new Set(ais)].sort());
    for (const ai of ["anthropic", "openai", "xai", "lmstudio"]) expect(values[ai]).toBe(aiName(ai));
  });

  test("takes only these names, and says them", () => {
    expect(() => changeSettings(PERSON, { [ID]: ["openai", "nobody"] })).toThrow(/It can have any of anthropic, openai, chatgpt/);
    expect(() => changeSettings(PERSON, { [ID]: ["openai", "openai"] })).toThrow();
    expect(typed(settingAt(ID), ["openai", "gemini"])).toEqual(["openai", "gemini"]);
    expect(shown(settingAt(ID), ["openai", "xai"])).toBe("OpenAI, Grok");
  });

  test("offers the companies in the order of the person, and says what is missing", () => {
    expect(row(null)).toMatchObject({ offered: [], note: expect.stringMatching(/needs an account/) });
    expect(row()).toMatchObject({ offered: [], note: "First put two AIs in your order on Connections." });
    changeAboutYou(PERSON, kept => ({ ...kept, order: [CLAUDE, { provider: "openai", model: "x" }, { provider: "openai-responses", model: "y" }, HERE] }));
    expect(row().offered).toEqual(["anthropic", "openai", "ollama"]);
    expect(row().note).toBeUndefined();
  });
});
