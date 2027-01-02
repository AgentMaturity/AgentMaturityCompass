import { expect, test, vi } from "vitest";
vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());

import { withSummary } from "../../src/llm/thinkingSummary.js";
import { answersOf } from "../../src/settings/chat/answers.js";
import { webRulesFor } from "../../src/llm/web/webRequestRules.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitNames, commitWithoutName } from "../../src/sandbox/commitName.js";
import { helperLimits } from "../../src/settings/chat/helpers.js";
import { chatChoices, programOptions, recordedChoices, type Choices } from "../../src/settings/chatSettings.js";
import { changeSettings, settingsFrom } from "../../src/settings/settingsStore.js";
import { chatRoom, usualLimits, usualThinking } from "../../src/setup/nativeChatDefaults.js";
import { asKnown, readChatKeys } from "../../src/setup/nativeChatKeys.js";
import { withoutOwnWords } from "../../src/shield/redaction/ownWords.js";
import { THIS_COMPUTER } from "../../src/you/personalFile.js";
import { installLayer } from "../helpers/managedLayer.js";
import { at, ownHome } from "./home.js";

ownHome();
const ai = { provider: "anthropic", model: "claude-haiku-5-5", tools: "workspace" };
const record = (values: Choices, tools = ai.tools) => recordedChoices(chatChoices({ ...ai, tools }, settingsFrom(values, {})));

test("a chat stops at the chosen price, token count, repeated call or refusal", () => {
  const kept = record({ "chat.stop-usd": 3, "chat.stop-tokens": 12000, "rules.repeats": 2, "rules.refusals": 1 });
  expect(programOptions(ai.provider, kept).stop).toEqual(["max-cost-usd:3", "max-tokens:12000", "repeated-calls:2", "denials:1"]);
  expect(programOptions(ai.provider, {}).stop).toBeUndefined();
});

test("a limit of the organisation is the most that counts, also beside a larger one that was typed or kept", () => {
  installLayer({ person: { settings: { "chat.stop-usd": 2 } } });
  const stop = (...typed: string[]) => [...usualLimits(at.project, { stop: typed }, ai).stop ?? []].sort();
  expect(stop("max-cost-usd:5", "max-tokens:900")).toEqual(["max-cost-usd:2", "max-tokens:900"]);
  expect(stop("max-cost-usd:1")).toEqual(["max-cost-usd:1"]);
  expect(usualLimits(at.project, {}, ai).stop).toEqual(["max-cost-usd:2"]);
});

test("only Ollama still gets the chosen size when shortening is off", () => {
  const sizes = { "ai.memory-size": { local: "32000", other: "16000" } };
  const local = (when: string) => programOptions("ollama", recordedChoices(chatChoices({ ...ai, provider: "ollama", model: "local" },
    settingsFrom({ ...sizes, "chat.shorten": when }, {}))));
  expect(local("late")).toMatchObject({ contextWindow: 32000, compactThreshold: 0.92, keepRecentSteps: 6 });
  expect(local("never").autoCompact).toBe(false);
  expect(local("never").contextWindow).toBe(32000);
  const chat = { ...ai, provider: "ollama", model: "local" };
  changeSettings(THIS_COMPUTER, sizes);
  expect(usualLimits(at.project, { autoCompact: false }, chat)).toMatchObject({ autoCompact: false, contextWindow: "32000" });
  for (const provider of ["lmstudio", "llamacpp"]) {
    const other = { ...chat, provider };
    const kept = recordedChoices(chatChoices(other, settingsFrom({ ...sizes, "chat.shorten": "never" }, {})));
    expect(programOptions(provider, kept).contextWindow).toBeUndefined();
    expect(usualLimits(at.project, { autoCompact: false }, other).contextWindow).toBeUndefined();
  }
});

test("a model has its own effort and each answer has a length and a waiting time", () => {
  changeSettings(THIS_COMPUTER, { "chat.effort": "low", "ai.effort": ["anthropic/claude-haiku-5-5 high"], "chat.max-tokens": "short", "chat.patience": "15" });
  expect(usualThinking(at.project, {}, ai).flags).toMatchObject({ effort: "high", patience: "15" });
  expect(usualThinking(at.project, {}, { ...ai, model: "claude-opus-5" }).flags.effort).toBe("low");
  expect(chatRoom(at.project, "default", ai, {})).toBe("2048");
});

test("the program limits retries and waits and can keep Claude's cache longer", () => {
  expect(programOptions(ai.provider, record({ "chat.retries": 2, "chat.longest-pause": 30, "chat.cache": "longer" })))
    .toMatchObject({ maxRetries: 2, retryMaxProviderDelayMs: 30000, cacheRetention: "long" });
});

test("the chat record limits the helpers and says what they may do", () => {
  const choices = { "chat.helpers.may": "chat", "chat.helpers.minutes": 2, "chat.helpers.at-once": 1 };
  expect(helperLimits(record(choices))).toBeNull();
  expect(helperLimits(record({ ...choices, "chat.helpers": true }))).toEqual({ may: "chat", minutes: 2, atOnce: 1 });
});

test("a search uses the allowed sites and cannot reach a closed one", () => {
  const rules = (values: Choices) => webRulesFor(at.project, record(values, "web"));
  expect(rules({ "web.searches": 1, "web.only-sites": ["example.org"] })).toEqual({ searches: 1, only: ["example.org"] });
  expect(rules({ "web.never-sites": ["example.org"] })).toEqual({ searches: 3, never: ["example.org"] });
  expect(() => rules({ "web.only-sites": ["example.org"], "web.never-sites": ["example.org"] })).toThrow("nothing can be searched");
});

test("the terminal uses Vim and the new key for search", () => {
  changeSettings(THIS_COMPUTER, { "terminal.vim": true, "terminal.keys": { search: "ctrl+f" } });
  const keys = readChatKeys(at.project);
  expect(keys.vim).toBe(true);
  expect(asKnown({ name: "f", ctrl: true }, keys)).toEqual({ name: "r", ctrl: true });
});

test("Git gets the chat name and tool output hides the chosen words", () => {
  expect(commitNames(at.project)).toEqual({});
  changeSettings(THIS_COMPUTER, { "code.chat-name": "Sam Fox <sam@example.org>", "code.hidden-words": ["Juniper"] });
  expect(commitNames(at.project)).toEqual({ GIT_AUTHOR_NAME: "Sam Fox", GIT_AUTHOR_EMAIL: "sam@example.org", GIT_COMMITTER_NAME: "Sam Fox", GIT_COMMITTER_EMAIL: "sam@example.org" });
  expect(withoutOwnWords("Hello Juniper", at.project)).toBe("Hello [AMC_REDACTED:own_word]");
});

test("a summary in a Studio chat changes the request only while the AI thinks", () => {
  const request = (wish: string) => withSummary(ai.provider, ai.model, { thinking: { type: "adaptive" } }, answersOf(record({ "chat.summary": wish })).summary);
  expect(request("never")).toEqual({ thinking: { type: "adaptive" } });
  expect(request("always")).toEqual({ thinking: { type: "adaptive", display: "summarized" } });
  expect(withSummary(ai.provider, ai.model, { thinking: { type: "disabled" } }, "always")).toEqual({ thinking: { type: "disabled" } });
});

test("the four sampling choices reach the answer with their numbers intact", () => {
  const local = { provider: "ollama", model: "my-model", tools: "none" };
  const kept = settingsFrom({ "chat.temperature": 0.7, "chat.top-p": 0.8, "chat.top-k": 25, "chat.seed": 42 }, {});
  expect(answersOf(recordedChoices(chatChoices(local, kept))).fine).toEqual({ temperature: 0.7, topP: 0.8, topK: 25, seed: 42 });
});

test.each(["git commit -m notes", "git -C docs commit -m notes"])("the step asks for a missing Git identity with %s", command => {
  expect(commitWithoutName(at.project, THIS_COMPUTER, command)).toBe(true);
  changeSettings(THIS_COMPUTER, { "code.chat-name": "Sam Fox <sam@example.org>" });
  expect(commitWithoutName(at.project, THIS_COMPUTER, command)).toBe(false);
});

test("a name in the Git folder takes precedence over the personal setting", () => {
  mkdirSync(join(at.project, ".git"));
  writeFileSync(join(at.project, ".git/config"), "[user]\n name = Ada\n email = ada@example.org\n");
  expect(commitWithoutName(at.project, THIS_COMPUTER, "git commit")).toBe(false);
  changeSettings(THIS_COMPUTER, { "code.chat-name": "Sam Fox <sam@example.org>" });
  expect(commitNames(at.project)).toEqual({});
});

test.each(["git -c user.name=Ada -c user.email=ada@example.org commit", "GIT_AUTHOR_NAME=Ada GIT_AUTHOR_EMAIL=ada@example.org git commit"])(
  "the command names its author with %s", command => expect(commitWithoutName(at.project, THIS_COMPUTER, command)).toBe(false));

test("a catalog window comes first, then a typed size, then the size the company lists", async () => {
  const { rememberOne } = await import("../../src/llm/modelAbilities.js");
  const choose = (provider: string, model: string, typed?: string) => {
    const values = { "ai.memory-size": { other: "48000", ...(typed ? { [model]: typed } : {}) } };
    const choices = chatChoices({ ...ai, provider, model }, settingsFrom(values, {}));
    const own = recordedChoices(choices);
    expect(own["ai.memory-size"] ?? {}).not.toHaveProperty("other");
    return programOptions(provider, own).contextWindow;
  };
  const listed = { levels: null, usual: null, stops: null, longest: 8192, reads: 24000 };
  const known = "claude-sonnet-4-20250514", newModel = "gemini-9-flash";
  rememberOne("anthropic", known, listed);
  rememberOne("gemini", newModel, listed);
  expect(choose("anthropic", known, "32000")).toBeUndefined();
  expect(choose("gemini", newModel, "32000")).toBe(32000);
  expect(choose("gemini", newModel)).toBe(24000);
  expect(choose("gemini", "gemini-unlisted")).toBeUndefined();
  rememberOne("lmstudio", "loaded-small", { ...listed, reads: 4096 });
  expect(choose("lmstudio", "loaded-small")).toBeUndefined();
  // A chat that began before AMC knew the size goes on without it. A new chat and a copy take it.
  const gemini = { ...ai, provider: "gemini", model: newModel }, size = (typed: Parameters<typeof usualLimits>[1]) => usualLimits(at.project, typed, gemini).contextWindow;
  expect([size({}), size({ forkFrom: "an-older-chat" }), size({ session: "an-older-chat" }), size({ session: "an-older-chat", contextWindow: "9000" })]).toEqual(["24000", "24000", undefined, "9000"]);
});

test("local servers report usable memory for the requested model", async () => {
  const { ONE_LOCAL_MODEL, ollamaHolds } = await import("../../src/llm/companyModels.js");
  const info = (size: unknown) => ({ model_info: { "general.architecture": "local", "local.context_length": size } });
  for (const size of [null, -1, 1.2, "8192", [], Number.MAX_SAFE_INTEGER]) {
    expect.soft(ollamaHolds({ ...info(size), remote_model: "other" })).toBeNull();
  }
  // llama.cpp answers with the one model that it holds, whatever name the request has, so its size counts for each name.
  expect(ONE_LOCAL_MODEL.llamacpp!.says({ model_alias: "", default_generation_settings: { n_ctx: 16384 } }, "local")?.reads).toBe(16384);
  expect(ONE_LOCAL_MODEL.lmstudio!.says({ models: [null, { key: "other" }] }, "local")).toBeNull();
});

test("local answers use half the window when the server ends them at its limit and always ask for a positive count", async () => {
  const { chatMaxTokens } = await import("../../src/llm/chatOutputLimit.js");
  const { rememberOne } = await import("../../src/llm/modelAbilities.js");
  const said = { levels: null, stops: null, usual: null, longest: null };
  for (const provider of ["ollama", "llamacpp", "lmstudio", "vllm"]) {
    rememberOne(provider, "small", { ...said, reads: 8192 });
    expect(chatMaxTokens(provider, "small")).toBe(provider === "vllm" ? 2048 : 4096);
    rememberOne(provider, "tiny", { ...said, reads: 1 });
    expect.soft(chatMaxTokens(provider, "tiny")).toBeGreaterThan(0);
  }
});

test("a terminal chat reports little room, takes a typed size and keeps it when resumed", async () => {
  const { rememberOne } = await import("../../src/llm/modelAbilities.js");
  const { inspectNativeFirstUse } = await import("../../src/setup/nativeFirstUseGuide.js");
  const { readChatRoute } = await import("../../src/setup/nativeChatRoute.js");
  const workspace = at.project, provider = "ollama", model = "local", local = { provider, model, tools: "none" };
  mkdirSync(join(workspace, ".amc"));
  writeFileSync(join(workspace, ".amc", "amc.config.yaml"), "");
  const guide = await inspectNativeFirstUse({ workspace, provider, model, credentialsHome: at.home });
  const route = () => readChatRoute({ workspace, guide, options: { workspace, agentId: "default", ...local }, savedTools: undefined,
    explicitApproval: { tools: undefined, risk: undefined }, validation: undefined, servers: undefined, fixedTools: false });
  const size = (reads: number) => rememberOne(provider, model, { levels: null, stops: null, usual: null, longest: null, reads });
  size(4096);
  expect(route().notes.join(" ")).toContain("4,096 tokens");
  expect(route().settings.contextWindow).toBeUndefined();
  size(8192);
  expect(route().notes.join(" ")).not.toContain("holds only");
  expect(route().settings.contextWindow).toBe("8192");
  changeSettings(THIS_COMPUTER, { "ai.memory-size": { local: "16000" } });
  expect(usualLimits(workspace, {}, local).contextWindow).toBe("16000");
  expect(usualLimits(workspace, { contextWindow: "9000" }, local).contextWindow).toBe("9000");
  expect(usualLimits(workspace, { session: "older", contextWindow: "8192" }, local).contextWindow).toBe("8192");
  expect(usualLimits(workspace, { session: "older" }, local).contextWindow).toBeUndefined();
});

test("the memory that a chat began with counts before the size that the server reports now", async () => {
  const { rememberOne } = await import("../../src/llm/modelAbilities.js");
  const { paramsFor } = await import("../../src/cli-agent-options.js");
  const model = "local";
  rememberOne("ollama", model, { levels: null, stops: null, usual: null, longest: null, reads: 24000 });
  expect(paramsFor("ollama", 100, { model }).options).toEqual({ num_predict: 100, num_ctx: 24000 });
  expect(paramsFor("ollama", 100, { model, contextWindow: "16000" }).options).toEqual({ num_predict: 100, num_ctx: 16000 });
  expect(paramsFor("ollama", 100, { model, compaction: { contextWindowTokens: 19000 } }).options).toEqual({ num_predict: 100, num_ctx: 19000 });
});
