/** The settings of one chat: whose choice counts, what an AI cannot do, what goes into the record, and what its program gets. */
import { describe, expect, test, vi } from "vitest";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());

import { deepseekChatEncoderV2 } from "../../src/llm/request/deepseekChatEncoder.js";
import type { EncodablePart, EncodableRequest } from "../../src/llm/request/requestSpec.js";
import { reasoningParamsFor } from "../../src/llm/reasoningParams.js";
import { chatChoices, programOptions, recordedChoices, type ChatAi, type ChatChoice, type Choices } from "../../src/settings/chatSettings.js";
import { helperLimits } from "../../src/settings/chat/helpers.js";
import { settingsFrom, SettingsError } from "../../src/settings/settingsStore.js";
import { installLayer } from "../helpers/managedLayer.js";
import { ownHome } from "./home.js";

ownHome();
const ai = (provider: string, model: string | null, tools = "none"): ChatAi => ({ provider, model, tools });
const CLAUDE = ai("anthropic", "claude-opus-5"), ALWAYS = ai("anthropic", "claude-opus-5-5"), OLLAMA = ai("ollama", "a-model"), OPENAI = ai("openai", "a-model"), STUB = ai("stub", null),
  DEEPSEEK = ai("deepseek", "deepseek-chat"), DEEPSEEK_FOLDER = ai("deepseek", "deepseek-chat", "workspace"), GEMINI = ai("gemini", "gemini-3-pro-preview");
const usual = (effort?: string) => settingsFrom(effort === undefined ? {} : { "chat.effort": effort }, {});
const effort = (to: ChatAi, kept = usual(), asked?: Choices, tried?: boolean): ChatChoice => chatChoices(to, kept, asked, tried).find(({ id }) => id === "chat.effort")!;
const refusal = (run: () => unknown): [string, number, string] => {
  try { run(); } catch (error) { if (error instanceof SettingsError) return [error.code, error.statusCode, error.message]; throw error; }
  throw new Error("expected a refusal");
};
const ALL = ["off", "low", "medium", "high", "xhigh", "max"];
const UNKNOWN = "AMC does not know which levels this model has. Choose one for this chat to try it.", NOT_EVERY = "This AI does not have every level.",
  NOT_YET = "AMC cannot set this for this AI yet. The AI decides by itself.";

describe("whose choice counts", () => {
  test("the one for this chat, then the person's usual one, then what AMC came with", () => {
    expect(effort(CLAUDE)).toEqual({ id: "chat.effort", value: "auto", from: "default", offered: ALL, known: ALL, usual: "high" });
    expect(effort(CLAUDE, usual("high"))).toEqual({ id: "chat.effort", value: "high", from: "you", offered: ALL, known: ALL, usual: "high" });
    expect(effort(CLAUDE, usual("high"), { "chat.effort": "low" })).toMatchObject({ value: "low", from: "chat" });
    expect(effort(CLAUDE, usual("high"), { "chat.effort": "auto" })).toMatchObject({ value: "auto", from: "chat" });
  });

  test("the organisation's one over all of them, and nobody asks for another", () => {
    installLayer({ person: { settings: { "chat.effort": "low" } } });
    expect(effort(CLAUDE, settingsFrom({ "chat.effort": "high" }))).toMatchObject({ value: "low", from: "organisation" });
    expect(refusal(() => effort(CLAUDE, settingsFrom({}), { "chat.effort": "high" })))
      .toEqual(["SET_BY_ORGANISATION", 403, 'Your organisation set "How hard the AI thinks" for this computer.']);
  });

  test("a name or a value that AMC does not know is refused", () => {
    expect(refusal(() => effort(CLAUDE, usual(), { "chat.gone": 1 }))).toEqual(["SETTING_UNKNOWN", 404, "AMC has no setting chat.gone."]);
    expect(refusal(() => effort(CLAUDE, usual(), { "look.theme": "dark" }))).toEqual(["SETTING_UNKNOWN", 404, "AMC has no chat setting look.theme."]);
    expect(refusal(() => effort(CLAUDE, usual(), { "chat.effort": "hardest" })))
      .toEqual(["VALUE_REFUSED", 400, 'AMC cannot use this value for "How hard the AI thinks". It can be auto, off, low, medium, high, xhigh, max.']);
  });
});

describe("what an AI cannot do", () => {
  test.each<[string, ChatAi, string, string]>([
    ["DeepSeek without a folder has no medium", DEEPSEEK, "medium", `This AI cannot use "Medium" for "How hard the AI thinks". ${NOT_EVERY}`],
    ["DeepSeek has no medium", DEEPSEEK_FOLDER, "medium", `This AI cannot use "Medium" for "How hard the AI thinks". ${NOT_EVERY}`],
    ["a Claude model that always thinks", ALWAYS, "off", `This AI cannot use "No thinking" for "How hard the AI thinks". ${NOT_EVERY}`],
    ["the stub takes no level", STUB, "low", `This AI cannot use "A little" for "How hard the AI thinks". ${NOT_YET}`]
  ])("a choice for this chat is refused: %s", (_name, to, asked, words) => {
    expect(refusal(() => effort(to, usual(), { "chat.effort": asked }))).toEqual(["AI_LACKS_VALUE", 409, words]);
  });

  test("the person's usual choice steps aside, and AMC says why", () => {
    expect(effort(OPENAI, usual("high"))).toEqual({ id: "chat.effort", value: "auto", from: "default", offered: ["low", "medium", "high"], known: [], note: `Your usual choice "Hard" does not count here. ${UNKNOWN}` });
    expect(effort(DEEPSEEK_FOLDER, usual("medium"))).toMatchObject({ value: "auto", from: "default", note: `Your usual choice "Medium" does not count here. ${NOT_EVERY}` });
    expect(effort(GEMINI, usual("medium"))).toMatchObject({ value: "auto", from: "default", offered: ["off", "low", "medium", "high"], known: ["low", "high"], note: `Your usual choice "Medium" does not count here. ${UNKNOWN}` });
    expect(effort(GEMINI, usual("high"))).toMatchObject({ value: "high", from: "you" });
  });

  test("the organisation's choice steps aside in the same way", () => {
    expect(effort(STUB, settingsFrom({}, { "chat.effort": "low" }))).toMatchObject({ value: "auto", from: "default", note: `Your organisation's choice "A little" does not count here. ${NOT_YET}` });
    expect(effort(OPENAI, settingsFrom({}, { "chat.effort": "low" }))).toMatchObject({ value: "auto", from: "default", note: `Your organisation's choice "A little" does not count here. ${UNKNOWN}` });
  });

  test("a level for a model that AMC does not know counts only when somebody chose it for the chat, or tried it before", () => {
    expect(effort(OLLAMA, usual("high"))).toMatchObject({ value: "auto", from: "default", offered: ["off", "low", "medium", "high", "max"], known: [], note: `Your usual choice "Hard" does not count here. ${UNKNOWN}` });
    expect(effort(OLLAMA, usual("high"), { "chat.effort": "high" })).toMatchObject({ value: "high", from: "chat" });
    expect(effort(OLLAMA, usual("high"), {}, true)).toMatchObject({ value: "high", from: "you" });
    expect(effort(DEEPSEEK_FOLDER, usual("medium"), {}, true)).toMatchObject({ value: "auto", from: "default" }); // trying does not give an AI a level it lacks
  });

  test("a person who chose nothing also reads what is missing, and nothing where every level is there", () => {
    expect([CLAUDE, ALWAYS, OLLAMA, OPENAI, STUB, DEEPSEEK, DEEPSEEK_FOLDER, GEMINI].map(to => effort(to).note)).toEqual([undefined, NOT_EVERY, UNKNOWN, UNKNOWN, NOT_YET, NOT_EVERY, NOT_EVERY, UNKNOWN]);
  });

  test("DeepSeek takes the same levels with and without a folder", () => {
    const levels = ["off", "low", "high", "max"];
    for (const to of [DEEPSEEK, DEEPSEEK_FOLDER]) {
      const limits = { id: "chat.effort", offered: levels, known: levels };
      expect(effort(to)).toEqual({ ...limits, value: "auto", from: "default", note: NOT_EVERY });
      for (const value of levels) expect(effort(to, usual(value))).toEqual({ ...limits, value, from: "you", note: NOT_EVERY });
      expect(effort(to, settingsFrom({}, { "chat.effort": "max" }))).toEqual({ ...limits, value: "max", from: "organisation", note: NOT_EVERY });
      for (const value of ["off", "auto"]) expect(effort(to, usual("high"), { "chat.effort": value })).toEqual({ ...limits, value, from: "chat" });
    }
  });
});

test("the record holds each choice that somebody or the AI made, and nothing for what AMC came with", () => {
  const recorded = (to: ChatAi, kept = usual(), asked?: Choices) => recordedChoices(chatChoices(to, kept, asked));
  expect(recorded(CLAUDE)).toEqual({});
  expect(recorded(CLAUDE, usual("high"))).toEqual({ "chat.effort": "high" });
  expect(recorded(CLAUDE, usual("high"), { "chat.effort": "auto" })).toEqual({ "chat.effort": "auto" }); // a later chat must not take the usual one again
  expect(recorded(CLAUDE, settingsFrom({}, { "chat.effort": "low" }))).toEqual({ "chat.effort": "low" });
  expect(recorded(DEEPSEEK)).toEqual({});
  expect(recorded(DEEPSEEK, usual("off"))).toEqual({ "chat.effort": "off" });
  expect(recorded(OPENAI, usual(), { "chat.effort": "low" })).toEqual({ "chat.effort": "low" });
  expect(recorded(OPENAI, usual("high"))).toEqual({});
  expect(recordedChoices([{ id: "chat.effort", value: null, from: "you" }])).toEqual({});
});

test("the program of the chat gets the recorded choices, also after the organisation decided otherwise", () => {
  installLayer({ person: { settings: { "chat.effort": "low" } } });
  const retries = { maxRetries: 5, retryMaxProviderDelayMs: 60_000 };
  expect(programOptions("anthropic", { "chat.effort": "high" })).toEqual({ ...retries, reasoningEffort: "high" });
  expect(programOptions("gemini", { "chat.effort": "high" })).toEqual({ ...retries, reasoningEffort: "HIGH" });
  expect(programOptions("deepseek", { "chat.effort": "off" })).toEqual({ ...retries, thinking: "disabled" });
  const nothings: readonly Choices[] = [{}, { "chat.effort": "auto" }, { "chat.effort": "gone" }, { "chat.gone": 1 }];
  for (const nothing of nothings) expect(programOptions("anthropic", nothing)).toEqual(retries);
});

describe("the second message to DeepSeek without a folder", () => {
  /** The request for the second message, as AMC sends it with this record. */
  const second = (recorded: Choices, answer: EncodablePart[]): EncodableRequest => ({ model: "deepseek-chat", system: null, tools: null,
    params: { max_tokens: 4096, ...reasoningParamsFor("deepseek", programOptions("deepseek", recorded), { maxTokens: 4096, tools: "none" }) },
    messages: [{ role: "user", parts: [{ kind: "text", text: "Hello" }] }, { role: "assistant", parts: answer }, { role: "user", parts: [{ kind: "text", text: "Go on" }] }] });
  const said: EncodablePart = { kind: "text", text: "Hello." };
  const body = (request: EncodableRequest) => JSON.parse(deepseekChatEncoderV2.encode(request).toString("utf8")) as { thinking: object; messages: unknown[] };

  test("goes out, because the chat asked for no thinking from its first message on", () => {
    const recorded = recordedChoices(chatChoices(DEEPSEEK, usual("high"), { "chat.effort": "off" }));
    expect(body(second(recorded, [said]))).toMatchObject({ thinking: { type: "disabled" }, messages: [{ role: "user" }, { role: "assistant", content: "Hello." }, { role: "user" }] });
  });

  test("would be refused if the first answer had thinking in it, as it has without that record", () => {
    expect(body(second({}, [said])).thinking).toEqual({ type: "enabled" });
    expect(() => body(second({}, [{ kind: "thinking", text: "A greeting.", producer: "deepseek" }, said]))).toThrow("DeepSeek ignores reasoning history without tools");
  });
});

describe("helpers", () => {
  const folder = { ...CLAUDE, tools: "workspace", answerMinutes: 10 }, on = settingsFrom({ "chat.helpers": true }, {});
  const rows = (to: ChatAi, kept = usual(), asked?: Choices) => chatChoices(to, kept, asked).filter(({ id }) => id.startsWith("chat.helpers"));

  test("a chat with a folder has the choice, and its record holds only what differs", () => {
    expect(rows(folder)).toMatchObject([
      { id: "chat.helpers", value: false, from: "default" }, { id: "chat.helpers.may", value: "read" },
      { id: "chat.helpers.effort", value: "chat", from: "default", offered: ["chat", ...ALL], known: ["chat", ...ALL] },
      { id: "chat.helpers.at-once", value: 3 }, { id: "chat.helpers.minutes", value: 5 }
    ]);
    expect(recordedChoices(rows(folder))).toEqual({});
    expect(recordedChoices(rows(folder, on, { "chat.helpers.at-once": 8 }))).toEqual({ "chat.helpers": true, "chat.helpers.at-once": 8 });
    expect(helperLimits({ "chat.helpers": true, "chat.helpers.at-once": 8 })).toEqual({ atOnce: 8, minutes: 5, may: "read" });
    const chosen = recordedChoices(rows(folder, on, { "chat.helpers.effort": "low" }));
    expect(chosen).toEqual({ "chat.helpers": true, "chat.helpers.effort": "low" });
    expect(helperLimits(chosen)).toEqual({ atOnce: 3, minutes: 5, may: "read", effort: "low" });
    expect(helperLimits({ "chat.helpers.at-once": 8 })).toBeNull();
  });

  test("elsewhere the switch stands still and says why, the usual choice steps aside, and asking for it is refused", () => {
    const why = "Helpers read the files of a folder. Start a chat with a folder first.";
    expect(rows(CLAUDE, on)[0]).toMatchObject({ value: false, from: "ai", note: why });
    expect(recordedChoices(rows(CLAUDE, on))).toEqual({});
    expect(refusal(() => rows(CLAUDE, usual(), { "chat.helpers": true }))).toEqual(["AI_LACKS_VALUE", 409, why]);
    expect(refusal(() => rows({ ...folder, noHelpers: "The reason of the folder." }, usual(), { "chat.helpers": true }))).toEqual(["AI_LACKS_VALUE", 409, "The reason of the folder."]);
  });

  test.each([
    [CLAUDE, ALL, ALL], [OPENAI, ["low", "medium", "high"], []],
    [DEEPSEEK, ["off", "low", "high", "max"], ["off", "low", "high", "max"]],
    [GEMINI, ["off", "low", "medium", "high"], ["low", "high"]],
    [OLLAMA, ["off", "low", "medium", "high", "max"], []], [STUB, [], []]
  ] as const)("helpers can follow the chat or use the levels of %j", (provider, offered, known) => {
    const here = { ...provider, tools: "workspace" };
    expect(rows(here, on).find(row => row.id === "chat.helpers.effort")).toMatchObject({
      value: "chat", offered: ["chat", ...offered], known: ["chat", ...known]
    });
    const choose = () => recordedChoices(rows(here, on, { "chat.helpers.effort": "high" }));
    if (!offered.length) expect(refusal(choose).slice(0, 2)).toEqual(["AI_LACKS_VALUE", 409]);
    else expect(helperLimits(choose())).toMatchObject({ effort: "high" });
  });

  test("a helper has less time than the answer", () => {
    const why = "One answer may take 10 minutes here, so a helper gets at most 9.";
    expect(rows(folder, usual(), { "chat.helpers.minutes": 9 }).find(({ id }) => id === "chat.helpers.minutes")).toMatchObject({ value: 9, from: "chat" });
    expect(refusal(() => rows(folder, usual(), { "chat.helpers.minutes": 10 }))).toEqual(["AI_LACKS_VALUE", 409, why]);
    expect(rows(folder, settingsFrom({ "chat.helpers.minutes": 30 }, {})).find(({ id }) => id === "chat.helpers.minutes")).toMatchObject({ value: 5, note: `Your usual choice "30 minutes" does not count here. ${why}` });
    expect(rows({ ...folder, answerMinutes: 3 }).find(({ id }) => id === "chat.helpers.minutes")).toMatchObject({ value: 2, from: "ai" });
  });
});
