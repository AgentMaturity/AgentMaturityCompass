import { beforeEach, describe, expect, test, vi } from "vitest";
import { AI_COMPANIES } from "../../../src/llm/aiCompanies.js";
import { COMPANIES, PROGRAMS, useAddresses, houseName, companyOf, forNew, goesTo, noPdf, pdfAsWords, readsPdf, sees, whyOlder, keepNext, known, modelOf, nameOf, onThisComputer, pickName, recall, remember, stays, useNames } from "../../../src/console/assets/chat/ais.js";
import { aiFor, inMenu, stateFor, usable, whyNot } from "../../../src/console/assets/chat/flow.js";
import { answeredBy, endWarning, factsLine, pricesNote } from "../../../src/console/assets/chat/aiFacts.js";
import { MODEL_SERVERS } from "./keyStandIn.js";

const ai = (provider: string, more = {}) => ({ provider, model: "m-1", name: "", leaves: null, pictures: null, ...more });

beforeEach(() => {
  useNames([]);
  for (const name of ["localStorage", "sessionStorage"]) {
    const kept = new Map<string, string>();
    vi.stubGlobal(name, { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
  }
});

describe("the names of the AIs", () => {
  test("the page and the server use the same names for the same companies", () => {
    expect(Object.fromEntries(Object.entries(COMPANIES).map(([id, [name]]) => [id, name]))).toEqual(Object.fromEntries(AI_COMPANIES.map(({ id, name }) => [id, name])));
    for (const [id, [, called]] of Object.entries(COMPANIES)) if (called) expect(AI_COMPANIES.find((one) => one.id === id)!.ais).toBe(called);
    expect(PROGRAMS).toEqual(MODEL_SERVERS);
  });

  test("a second door of a company is the same company, and an unknown one keeps its own word", () => {
    expect([nameOf(ai("openai-responses")), companyOf(ai("gemini-audio")), companyOf(ai("new-one"))]).toEqual(["GPT", "Google", "new-one"]);
  });

  test("a ChatGPT plan is called ChatGPT and its words go to OpenAI, and the small AI of the Mac app stays here", () => {
    const plan = ai("chatgpt", { name: "GPT-5.5" }), small = ai("ondevice", { name: "Small AI on this Mac" });
    expect([nameOf(plan), modelOf(plan), companyOf(plan), stays(plan), onThisComputer(plan)]).toEqual(["ChatGPT", "GPT-5.5", "OpenAI", false, false]);
    expect([nameOf(small), modelOf(small), stays(small), onThisComputer(small)]).toEqual(["Small AI", "Small AI on this Mac", true, true]);
    expect(goesTo(plan)).toBe("Your words go to OpenAI. The record stays on this computer.");
    expect(goesTo(small)).toBe("Your words stay on this computer.");
  });

  test("an AI on this computer and one of many makers is called by its model", () => {
    expect([nameOf(ai("ollama", { model: "qwen3:4b" })), nameOf(ai("groq", { name: "Llama 4" })), modelOf(ai("anthropic", { name: "Claude Opus 5.6" })), nameOf(ai("stub"))])
      .toEqual(["qwen3:4b", "Llama 4", "Claude Opus 5.6", "Made-up answers"]);
  });
});

describe("the menu and the own names", () => {
  const providers = ["anthropic", "openai", "ollama"].map(id => ({ id, local: id === "ollama", credential: { configured: id !== "openai" } }));
  const can = (...ais: object[]) => ({ providers, start: { ais } });
  const models = (list: { model: string }[]) => list.map(({ model }) => model);

  test("the menu puts the chosen AIs in order and fills the remaining places with recent ones", () => {
    for (let n = 1; n <= 8; n += 1) remember(ai("ollama", { model: `m-${n}` }));
    expect(models(inMenu(can()))).toEqual(["m-8", "m-7", "m-6", "m-5", "m-4", "m-3"]);
    const own = can(ai("anthropic", { model: "large" }), ai("openai"), ai("anthropic", { model: "small" }));
    expect(models(inMenu(own))).toEqual(["large", "small", "m-8", "m-7", "m-6", "m-5"]); // OpenAI has no key
    expect(models(inMenu(can(ai("anthropic", { model: "large" })), ai("anthropic", { model: "large" })))).toEqual(["m-8", "m-7", "m-6", "m-5", "m-4", "m-3"]);
  });

  test("an own name belongs to one AI, and the real name stays known", () => {
    useNames([{ provider: "anthropic", model: "small", called: "Quick one" }, { provider: "anthropic", model: "large" }]);
    const small = ai("anthropic", { model: "small" });
    expect([nameOf(small), pickName(small), modelOf(small)]).toEqual(["Quick one", "Quick one", "small"]);
    expect(nameOf(ai("anthropic", { model: "large" }))).toBe("Claude");
    expect(JSON.stringify(remember(small))).not.toContain("Quick");
  });
});

describe("where the words go", () => {
  test("it says that they stay only when that is known", () => {
    expect([ai("ollama", { leaves: false }), ai("ollama", { leaves: true }), ai("ollama"), ai("anthropic"), ai("stub")].map(stays)).toEqual([true, false, false, false, true]);
    expect(goesTo(ai("ollama", { leaves: false }))).toBe("Your words stay on this computer.");
    expect(goesTo(ai("ollama", { leaves: true }))).toContain("in the cloud of Ollama. Your words go there.");
    expect(goesTo(ai("lmstudio"))).toBe("Your words go to LM Studio on this computer.");
    expect(goesTo(ai("anthropic"))).toBe("Your words go to Anthropic. The record stays on this computer.");
  });
});

describe("the choice that this browser remembers", () => {
  test("the last chosen AI is the first, and each stands there once", () => {
    remember(ai("ollama", { leaves: false }));
    remember(ai("anthropic"));
    remember(ai("ollama", { leaves: false }));
    expect(recall().map(({ provider }: { provider: string }) => provider)).toEqual(["ollama", "anthropic"]);
    expect(known({ provider: "ollama", model: "m-1" }).leaves).toBe(false);
    expect(known({ provider: "ollama", model: "other" })).toMatchObject({ model: "other", leaves: null });
  });

  test("nothing but the five known facts is kept", () => {
    remember({ ...ai("anthropic"), key: "secret" } as never);
    expect(JSON.stringify(recall())).not.toContain("secret");
  });

  test("a damaged memory is no memory", () => {
    localStorage.setItem("amc-chat-ais", '[{"provider":7},"x",{"provider":"openai","model":"gpt-5.5"}]');
    expect(recall()).toEqual([{ provider: "openai", model: "gpt-5.5" }]);
    localStorage.setItem("amc-chat-ais", "{");
    expect(recall()).toEqual([]);
  });
});

describe("the AI that a new chat begins with", () => {
  const claude = { provider: "anthropic", model: "claude-x" }, gpt = { provider: "openai", model: "gpt-x" };
  const can = (more = {}, keys = ["anthropic", "openai"]) => ({ demo: false, start: { ais: [claude, gpt] },
    providers: [{ id: "stub", local: true, credential: null }, ...["anthropic", "openai"].map(id => ({ id, local: false, credential: { configured: keys.includes(id) } }))], ...more });

  test("the first one of the person's order answers, in a browser that knows another one and in a new browser", () => {
    expect(aiFor(can(), undefined)).toMatchObject(claude);
    expect(usable(can()).map((one: { provider: string }) => one.provider)).toEqual(["anthropic", "openai"]);
    remember(ai("openai", { model: "gpt-x" }));
    expect(aiFor(can(), undefined)).toMatchObject(claude);
    expect(whyNot(can(), claude)).toBe("");
    expect(aiFor(can({ start: undefined }), undefined)).toMatchObject(gpt);
  });

  test("an AI chosen on another page answers in the next new chat, once", () => {
    const begins = () => stateFor({ can: can(), chats: [] }, null).ai;
    keepNext(ai("openai", { model: "gpt-x" }));
    expect(begins()).toMatchObject(gpt);
    expect(begins()).toMatchObject(claude);
  });

  test("an AI without a key and one that the rules refuse are passed over, and the page says why", () => {
    const keyless = can({}, ["openai"]);
    expect(aiFor(keyless, undefined)).toMatchObject(gpt);
    expect(whyNot(keyless, gpt)).toBe("Claude is your usual AI. AMC has no key for it now, so GPT answers.");
    const ruled = can();
    Object.assign(ruled.providers[1]!, { refused: "rules" });
    expect(aiFor(ruled, undefined)).toMatchObject(gpt);
    expect(whyNot(ruled, gpt)).toBe("Claude is your usual AI. The rules here do not allow it, so GPT answers.");
    expect(whyNot(can({}, []), null)).toBe("Claude is your usual AI. AMC has no key for it now, so choose another one.");
  });

  test("a file that AMC cannot read is no order", () => {
    remember(ai("openai", { model: "gpt-x" }));
    const damaged = can({ start: { ais: [], damaged: true } });
    expect(aiFor(damaged, undefined)).toMatchObject(gpt);
    expect(whyNot(damaged, gpt)).toBe("AMC cannot read what you saved about yourself, so GPT answers.");
  });

  test("a new chat uses the finished Setup of this agent unless a person chose another AI", async () => {
    const { setupAi } = await import("../../../src/console/assets/chat/flow.js");
    const state = { agent: "reports", agents: [{ agentId: "reports", setupAi: gpt }], can: can(), chats: [] };
    expect(setupAi(state)).toMatchObject(gpt);
    expect(setupAi({ ...state, agent: "other" })).toBeUndefined();
    expect(setupAi({ ...state, can: can({ demo: true }) })).toBeUndefined();
    keepNext(claude);
    expect(stateFor(state, null).ai).toMatchObject(claude);
    expect(stateFor(state, null).ai).toMatchObject(gpt);
    const missing = can({}, ["anthropic"]);
    expect(aiFor(missing, undefined, gpt)).toMatchObject(claude);
    expect(whyNot(missing, claude, gpt, "Reports")).toContain("the AI of Reports. AMC has no key");
  });

  test.each([
    [undefined, gpt, ""], [gpt, null, ""], [gpt, claude, ""], [claude, claude, ""],
    [gpt, gpt, "GPT answers here"], [{ ...claude, model: "second" }, { ...claude, model: "second" }, "second"],
  ] as const)("explains the Setup choice %j when %j answers", async (setup, current, words) => {
    const { whySetup } = await import("../../../src/console/assets/chat/flow.js");
    const line = whySetup(can(), current, setup, "Reports");
    if (words) {
      expect(line).toContain(words);
      expect(line).toContain("Setup of Reports");
    } else expect(line).toBe("");
  });

  test("the Setup explanation distinguishes a usual local AI from a remote one", async () => {
    const { whySetup } = await import("../../../src/console/assets/chat/flow.js");
    const local = { provider: "ollama", model: "desk", leaves: false };
    remember(ai("ollama", local));
    const choices = can({ start: { ais: [local] }, providers: [{ id: "ollama", local: true }, ...can().providers] });
    expect(whySetup(choices, gpt, gpt, "Reports")).toContain("your words would stay here");
  });

  test.each([
    [true, ["fs.read"], "new", "begins with the new ones"],
    [true, ["bash"], null, "Choose the folder again"],
    [false, ["fs.read"], null, "Choose the folder again"]
  ] as const)("restores only available tools after the folder rules change (%s, %j)", async (ready, chatTools, folder, notice) => {
    const { keepChoices, dropChoices, keptChoices } = await import("../../../src/console/assets/chat/kept.js");
    vi.stubGlobal("location", { pathname: "/chat", search: "" });
    const user = vi.spyOn(await import("../../../src/console/assets/api.js"), "getCurrentUser").mockReturnValue({ userId: "owner", createdTs: 1 } as never);
    try {
      const settings = { folderCopy: "garden", toolNames: ["fs.read", "ls"] };
      keepChoices({ ...stateFor({ can: can(), chats: [] }, null), can: can(), ai: claude, folder: "old", settings, web: false }, claude);
      const view = stateFor({ can: can({ scope: { ready, chatTools, digest: "new" } }), chats: [] }, null);
      expect(view.folder).toBe(folder);
      expect(view.settings).toEqual(folder ? { folderCopy: "garden", toolNames: ["fs.read"] } : {});
      expect(view.notice).toContain(notice);
      dropChoices();
      expect(keptChoices()).toEqual({});
    } finally { user.mockRestore(); vi.unstubAllGlobals(); }
  });
});

describe("the small words under the name of an AI in a list", () => {
  const words = (more: object) => String(factsLine(ai("anthropic", more))).replace(/<br>/g, "");
  const cost = { reads: 4, writes: 20, longAnswer: 2.8, more: null, asOf: "2026-12-14", source: "https://example.org/prices" };

  test("Simple says the price of a long answer, pictures and the end; the numbers wait for Pro", () => {
    expect(words({ cost, reads: 1_000_000, pictures: true, ends: "2999-03-01" })).toBe('About 3 cents for a long answer, reads pictures, ends on 1 March 2999<span class="pro">'
      + "Reads 1,000,000 tokens at once. $4 in, $20 out for a million tokens.</span>");
    expect(String(pricesNote([{ cost: null }, { cost }]))).toContain("AMC checked the prices on 14 December 2026 at example.org.");
    expect(pricesNote([{ cost: null }, { cost: "old" }])).toBeFalsy();
    expect(words({ cost: { ...cost, longAnswer: 0.07 }, ends: "2020-03-01" })).toMatch(/^Less than 1 cent for a long answer, ended on 1 March 2020</);
    expect(words({ cost: null, ends: true })).toMatch(/^You pay for each answer, its company will switch it off</);
  });

  test("a price that AMC does not know or that is too old is no price, and an AI on this computer needs none", () => {
    expect(words({ cost: null, ends: null })).toBe('You pay for each answer<span class="pro">AMC does not know the price.</span>');
    expect(words({ cost: "old", ends: null })).toBe('You pay for each answer<span class="pro">AMC checked this price more than 90 days ago, so it shows none.</span>');
    expect(String(factsLine(ai("ollama", { cost: null, ends: null })))).toBe("");
    expect(String(factsLine(ai("anthropic")))).toBe("");
  });
});

test("the page says whose word the name of the model is, and when a model ends", () => {
  const asked = { provider: "openrouter", model: "a/b" };
  expect(answeredBy({ ...asked, answered: "a/b-0101" })).toBe("Asked: a/b. Answered: a/b-0101. This is the name that OpenRouter gave.");
  expect(answeredBy({ ...asked, answered: null })).toBe("Asked: a/b. OpenRouter did not say which one answered.");
  expect([answeredBy({ ...asked, answered: undefined }), answeredBy({ provider: "stub", model: "stub", answered: null })]).toEqual(["", ""]);
  const openai = { provider: "openai", model: "gpt-x" };
  expect(endWarning({ ...openai, ends: "2999-03-01" })).toBe("OpenAI switches gpt-x off on 1 March 2999. Choose another AI in time.");
  expect(endWarning({ ...openai, ends: "2020-03-01" })).toBe("OpenAI switched gpt-x off on 1 March 2020. Choose another AI.");
  expect(endWarning({ ...openai, ends: true })).toBe("OpenAI will switch gpt-x off. Choose another AI in time.");
  expect(endWarning({ ...openai, ends: null })).toBe("");
});

test("a local program keeps its name and a company names its workspace address", () => {
  useAddresses([{ id: "ollama", address: "127.0.0.1:51234" }, { id: "openai", address: "ai.example.org" }]);
  try {
    expect(houseName(ai("ollama"))).toBe("Ollama");
    expect(houseName(ai("openai-responses"))).toBe("OpenAI at ai.example.org");
  } finally { useAddresses([]); }
});

import { forgetAi } from "../../../src/console/assets/chat/ais.js";
import { lastBegun } from "../../../src/console/assets/chat/flow.js";
import { leavesNow } from "../../../src/console/assets/chat/menus.js";

test("an AI chosen for one answer follows the usual one until forgotten", () => {
  const first = ai("anthropic"), next = ai("ollama");
  remember(first, false);
  expect(recall()).toEqual([first]);
  remember(first, false);
  expect(recall()).toEqual([first]);
  remember(next, false);
  expect(recall()).toEqual([first, next]);
  forgetAi(next);
  expect(recall()).toEqual([first]);
});

test("a new chat takes its AI from the last chat this person began with this agent", () => {
  const own = { agentId: "desk", provider: "ollama" };
  expect(lastBegun({ agent: "desk", chats: [{ agentId: "notes" }, { ...own, forkedFrom: "one" }, { ...own, queue: { plan: true } },
    { ...own, trial: true }, own, { agentId: "desk", provider: "openai" }] })).toBe(own);
});

test.each(Object.keys(PROGRAMS).flatMap(provider => [true, false, null].map(leaves => ({ provider, leaves }))))(
  "switching to $provider with leaves $leaves explains when a local conversation may leave", ({ provider, leaves }) => {
    const notice = leavesNow({ turns: [{ provider: "stub" }] }, ai(provider, { leaves }));
    expect(notice).toBe(leaves === true || (provider === "ollama" && leaves === null) ? "So far this chat never left this computer." : "");
  });

test("Ask another AI offers the models of a local program even with one model", async () => {
  const { choices, take } = await import("../../../src/console/assets/chat/menus.js");
  const current = ai("lmstudio");
  remember(current);
  const can = { providers: [{ id: "lmstudio", local: true, models: [{ id: current.model }] }] };
  const options = { without: current, pick: take };
  const menu = String(choices({ ai: current, can }, options));
  expect(menu).toContain("All AIs of LM Studio");
  expect(menu).not.toContain('data-act="take"');
});

test.each(["localhost.office.example", "127.office.example", "localhost", "127.0.0.2", "[::1]"])("the page distinguishes the computer running AMC at %s", async hostname => {
  vi.resetModules();
  vi.stubGlobal("location", { hostname });
  try {
    const page = await import("../../../src/console/assets/chat/ais.js");
    const where = hostname.endsWith(".example") ? "the computer that runs AMC" : "this computer";
    expect(page.goesTo(ai("stub"))).toBe("No AI reads your words. They stay on " + where + ".");
    expect(page.goesTo(ai("anthropic"))).toContain("The record stays on " + where + ".");
  } finally { vi.unstubAllGlobals(); vi.resetModules(); }
});

test("the chosen AI determines whether a PDF goes out as a file or as words", () => {
  const input = { imageMimeTypes: ["application/pdf", "image/png"] };
  const can = { pdfWords: true, providers: [
    { id: "openai-responses", input, credential: { configured: true } },
    { id: "anthropic", input, credential: { configured: true }, refused: "closed" },
    { id: "ollama", input: { imageMimeTypes: [] } }
  ] };
  const cloud = ai("openai-responses"), local = ai("ollama");
  expect(sees(can, cloud)).toEqual(["image/png"]);
  expect(readsPdf(can, cloud)).toBe(true);
  expect(pdfAsWords(can, cloud)).toBe(false);
  expect(pdfAsWords(can, local)).toBe(true);
  expect(pdfAsWords(can, { ...local, helperId: "one" })).toBe(false);
  expect(noPdf(can, local)).toContain("These of yours do: OpenAI Responses.");
});

test("a new chat respects the spending route and a continuing chat keeps its provider", () => {
  const choice = ai("openai", { model: "gpt-5.4" });
  const can = { providers: [{ id: "openai-responses" }, { id: "openai" }] };
  expect(forNew(can, choice, null).provider).toBe("openai-responses");
  expect(forNew(can, choice, choice)).toBe(choice);
  const limited = { providers: [{ id: "openai", olderOnly: ["gpt-5.4"] }, { id: "openai-responses" }] };
  expect(whyOlder(limited, choice)).toContain("spending limit");
  expect(forNew(limited, choice, null)).toBe(choice);
});

test("the local AI picker gives the terminal's advice once for each model that holds too little", async () => {
  const { mkdtempSync, realpathSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path"), { tmpdir } = await import("node:os");
  const { littleRoom, rememberOne, ROOM_FOR_A_CHAT } = await import("../../../src/llm/modelAbilities.js");
  const { draw } = await import("../../../src/console/assets/look/parts/waysView.js");
  const { choices } = await import("../../../src/console/assets/chat/menus.js");
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-room-")));
  vi.stubEnv("AMC_HOME", home);
  try {
    for (const [provider, name] of Object.entries(PROGRAMS)) {
      const model = { id: "local", name: "Local", reads: 4096, cost: null };
      rememberOne(provider, model.id, { levels: null, usual: null, longest: null, stops: null, reads: model.reads });
      const expected = littleRoom(provider, model.id)!;
      expect(expected).toContain("4,096 tokens");
      const program = { id: provider, name, models: [model] }, can = { providers: [{ id: provider, local: true }] };
      const sheet = { can, mine: true, step: "", found: [program], title: "Which AI should answer?" };
      const selected = remember({ provider, model: model.id, reads: model.reads });
      for (const line of [draw(sheet), draw({ ...sheet, step: "local", programs: [program], pick: provider, model: model.id }),
        factsLine({ ...model, provider }), choices({ can, ai: selected })]) {
        expect(String(line).replaceAll("&#39;", "'").split(expected)).toHaveLength(2);
        expect(String(line)).not.toContain("Reads 4,096");
      }
      for (const reads of [null, ROOM_FOR_A_CHAT, ROOM_FOR_A_CHAT + 1]) {
        expect(String(factsLine({ ...model, provider, reads }))).not.toContain("holds only");
      }
    }
    expect(String(factsLine({ provider: "openai", reads: 4096, cost: null }))).not.toContain("holds only");
  } finally { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); }
});

test("a fresh list from a local program updates the quick picker's warning without changing the order", async () => {
  const { modelsOf, keys } = await import("../../../src/console/assets/chat/server.js");
  const { choices } = await import("../../../src/console/assets/chat/menus.js");
  const provider = "lmstudio", model = "oak";
  const local = { provider, model, name: "Oak", leaves: false, pictures: true };
  const selected = remember({ ...local, reads: 4096 });
  const otherProgram = remember({ provider: "ollama", model, reads: 16384 });
  const otherModel = remember({ provider, model: "pine", reads: 32768 });
  const can = { providers: [{ id: provider, local: true }, { id: "ollama", local: true }] };
  const picker = () => String(choices({ can, ai: selected }));
  const request = vi.spyOn(await import("../../../src/console/assets/api.js"), "apiNativeRequest");
  const write = vi.spyOn(localStorage, "setItem");
  try {
    expect(picker()).toContain("holds only 4,096");
    request.mockResolvedValue({ models: [{ id: model, reads: 16384 }] });
    await modelsOf(provider);
    expect(picker()).not.toContain("holds only");
    expect(recall()).toEqual([otherModel, otherProgram, { ...local, reads: 16384 }]);
    await modelsOf(provider);
    expect(write).toHaveBeenCalledTimes(1);

    request.mockResolvedValueOnce({ programs: [{ provider, models: [{ id: model, reads: 2048 }] }, { provider: "ollama", models: null }] });
    await keys("programs");
    expect(picker()).toContain("holds only 2,048");
    request.mockRejectedValueOnce(new Error("unavailable"));
    await expect(modelsOf(provider)).rejects.toThrow("unavailable");
    expect(picker()).toContain("holds only 2,048");
    expect(write).toHaveBeenCalledTimes(2);

    request.mockResolvedValueOnce({ models: [{ id: model, reads: null }] });
    await modelsOf(provider);
    expect(picker()).not.toContain("holds only");
    expect(recall()).toEqual([otherModel, otherProgram, local]);
  } finally { request.mockRestore(); write.mockRestore(); }
});

test("sending a first question keeps the latest local limit even when the choice stayed the same", async () => {
  const { ask } = await import("../../../src/console/assets/chat/ask.js");
  const { modelsOf } = await import("../../../src/console/assets/chat/server.js");
  const request = vi.spyOn(await import("../../../src/console/assets/api.js"), "apiNativeRequest");
  vi.stubGlobal("document", { getElementById: () => null });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  try {
    const provider = "lmstudio", model = "oak";
    const selected = remember({ provider, model, reads: 4096, name: "Oak", pictures: true, leaves: false });
    const can = { providers: [{ id: provider, local: true }], limits: { maxPromptBytes: 16384 } };
    for (const reads of [16384, 2048, null]) {
      request.mockResolvedValueOnce({ models: [{ id: model, reads }] });
      await modelsOf(provider);
      const fresh = recall();
      const state = { can, ai: selected, open: "new", files: [], servers: [] };
      const set = (patch: object) => Object.assign(state, patch);
      request.mockResolvedValueOnce(null);
      await ask({ state, set, draw: set, say: vi.fn(), toast: vi.fn() }, "First");
      expect(request).toHaveBeenLastCalledWith("/api/v1/native-tasks", expect.objectContaining({ body: expect.objectContaining({ provider, model }) }));
      expect(recall()).toEqual(fresh);
    }
  } finally { request.mockRestore(); vi.unstubAllGlobals(); }
});

test("the local program's suggested model keeps its limit when the person chose no model", async () => {
  const { withModel } = await import("../../../src/console/assets/chat/ask.js");
  const request = vi.spyOn(await import("../../../src/console/assets/api.js"), "apiNativeRequest");
  try {
    const provider = "lmstudio", model = "oak";
    request.mockResolvedValueOnce({ models: [{ id: "pine", reads: 16384 }, { id: model, reads: 2048 }], suggested: model });
    const chosen = await withModel({ provider, model: null }, { providers: [{ id: provider, local: true }] });
    expect(chosen).toMatchObject({ provider, model, reads: 2048 });
    expect(recall()).toEqual([chosen]);
  } finally { request.mockRestore(); }
});
