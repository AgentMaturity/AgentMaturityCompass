import { beforeEach, expect, test, vi } from "vitest";
import { chooseAi, readyAi, rowPicker, type StarterAsk } from "../src/setup/starterAi.js";
import { aiList } from "../src/setup/chat-commands/aiList.js";
import { chatSetupDeps, usualAis } from "../src/setup/nativeChatSetupIo.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
const io = vi.hoisted(() => ({
  prompt: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
  secret: vi.fn(),
  keep: vi.fn(),
  list: vi.fn(),
  last: vi.fn(),
  usual: vi.fn(),
  proxy: vi.fn(),
  key: vi.fn(),
  refused: vi.fn()
}));
vi.mock("inquirer", async importOriginal => {
  const real = await importOriginal<typeof import("inquirer")>();
  return { ...real, default: { ...real.default, prompt: io.prompt } };
});
vi.mock("../src/cli-credentials-commands.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/cli-credentials-commands.js")>(), openStore: io.open, readSecretFromStdinOrPrompt: io.secret }));
vi.mock("../src/credentials/credentialRef.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/credentials/credentialRef.js")>(), credentialRef: (s: string) => s }));
vi.mock("../src/llm/companyKeys.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/llm/companyKeys.js")>(), keepNamedKey: io.keep }));
vi.mock("../src/llm/companyRequest.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/llm/companyRequest.js")>(), placedKey: io.key }));
vi.mock("../src/llm/aiCompanies.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/llm/aiCompanies.js")>(), AI_COMPANIES: [{ id: "cloud", name: "Cloud", ais: "Cloud", keyPage: "https://models.example.org/keys" }] }));
vi.mock("../src/llm/workspaceAis.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/llm/workspaceAis.js")>(), placeOf: () => ({ keyName: "CLOUD_KEY", baseUrl: "http://127.0.0.1:11434" }) }));
vi.mock("../src/llm/myAis.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/llm/myAis.js")>(), myAis: io.list }));
vi.mock("../src/llm/studioProviders.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/llm/studioProviders.js")>(), STUDIO_LOCAL_PROVIDERS: ["ollama"], STUDIO_TRIAL_PROVIDERS: ["ollama", "cloud"] }));
vi.mock("../src/llm/nativeRouteDefaults.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/llm/nativeRouteDefaults.js")>(), nativeRouteDefaults: () => undefined }));
vi.mock("../src/setup/nativeFirstUseGuide.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/setup/nativeFirstUseGuide.js")>(), inspectNativeFirstUse: vi.fn() }));
vi.mock("../src/setup/nativeChatSetup.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/setup/nativeChatSetup.js")>(), workspaceModelFamilies: vi.fn() }));
vi.mock("../src/setup/terminalChoices.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/setup/terminalChoices.js")>(), plainLines: () => true }));
vi.mock("../src/setup/nativeInteractiveNavigation.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/setup/nativeInteractiveNavigation.js")>(), listChats: io.last }));
vi.mock("../src/studio/chatStart.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/studio/chatStart.js")>(), chatStartOf: io.usual }));
vi.mock("../src/studio/chatNext.js", async importOriginal => ({ ...await importOriginal<typeof import("../src/studio/chatNext.js")>(),
  forNewChat: () => (ai: unknown) => ai,
  refusedChatRoutes: io.refused,
  openaiWays: () => () => "direct"
}));
vi.mock("../src/studio/firmProxy.js", async original => ({ ...await original<object>(), goesAroundProxy: io.proxy }));
vi.mock("../src/fleet/paths.js", async original => ({ ...await original<object>(), resolveAgentId: () => "agent" }));
vi.mock("../src/you/aboutYouCompanies.js", async original => ({ ...await original<object>(), aiName: (s: string) => s }));
vi.mock("../src/you/aboutYouPerson.js", async original => ({ ...await original<object>(), terminalPerson: () => "5945aa93-234a-4e18-bbf0-233718721f81" }));
const workspace = process.env.AMC_HOME!,
  local = { provider: "ollama", model: "local" };
const models = {
  provider: "ollama",
  name: "Ollama",
  models: [
    { id: "paid", leaves: true },
    { id: "local", leaves: false }
  ],
  problem: null
};
beforeEach(() => {
  vi.clearAllMocks();
  io.open.mockReturnValue({ paths: { file: "private" }, close: io.close, resolve: () => null });
  io.list.mockResolvedValue([models]);
  io.last.mockReturnValue([]);
  io.usual.mockReturnValue(null);
  io.key.mockReturnValue(null);
  io.proxy.mockReturnValue(false);
  io.refused.mockResolvedValue(new Set());
});
function chooser(...answers: string[]): StarterAsk {
  const log = vi.fn();
  return {
    workspace,
    agentId: "agent",
    log,
    credentials: { resolve: () => null },
    keepKey: vi.fn(async () => true),
    refused: io.refused,
    ask: async () => answers.shift() ?? null,
    pick: rowPicker({ plain: true, log, ask: async () => answers.shift() ?? null })
  };
}

test("the first screen suggests a unique local model and never silently picks a paid one", async () => {
  expect((await readyAi(workspace))?.ai).toEqual(local);
  io.list.mockRejectedValueOnce(new Error("offline"));
  expect(await readyAi(workspace)).toBeNull();
  io.usual.mockReturnValue({ ais: [local] });
  expect(await readyAi(workspace)).toEqual({ name: "your usual AI" });
  io.refused.mockResolvedValue(new Set(["ollama"]));
  expect(await usualAis(workspace)).toEqual([{ ...local, name: "ollama", refused: true }]);
});

test("model selection honors the last available AI and removes forbidden routes before offering choices", async () => {
  io.last.mockReturnValue([{ chat: { sessionId: "empty" }, ai: null }, { chat: { sessionId: "previous" }, ai: local }]);
  expect(await chooseAi(chooser())).toEqual(local);
  io.refused.mockResolvedValue(new Set(["ollama", "cloud"]));
  const ask = chooser("99", "1");
  expect(await chooseAi(ask)).toEqual({ provider: "stub" });
  expect(ask.log).toHaveBeenCalledWith("This number is not in the list.");
  expect(await chooseAi(chooser("2"))).toBe("type");
  expect(await chooseAi(chooser())).toBeNull();
});

test("the picker groups long lists and offers manual names when discovery cannot help", async () => {
  expect(await chooseAi(chooser("2"), "ollama")).toEqual(local);
  expect(await chooseAi(chooser(), "unknown")).toBe("type");
  expect(await chooseAi(chooser(), "cloud")).toBe("type");
  io.list.mockResolvedValueOnce([{ ...models, models: Array.from({ length: 7 }, (_, i) => ({ id: String(i) })) }]);
  expect(await chooseAi(chooser("1", "7"))).toEqual({ provider: "ollama", model: "6" });
  io.key.mockReturnValue("configured");
  io.list.mockResolvedValue([{ ...models, problem: "no list" }]);
  const ask = chooser("3");
  expect(await chooseAi(ask)).toEqual({ provider: "cloud" });
  expect(ask.log).toHaveBeenCalledWith("no list");
});

test("setup closes both stores and reopens after a key is entered", async () => {
  const log = vi.fn(),
    deps = chatSetupDeps({ log: line => log(line) });
  io.list.mockResolvedValueOnce([]).mockResolvedValue([{ ...models, models: [{ id: "small" }] }]);
  io.secret.mockResolvedValue(" sample ");
  io.keep.mockResolvedValue({ reason: "accepted" });
  io.prompt.mockResolvedValue({ answer: "1" });
  expect(await deps.choose!({ workspace })).toEqual({ provider: "cloud", model: "small" });
  expect(io.keep).toHaveBeenCalledWith(expect.anything(), workspace, "CLOUD_KEY", "sample");
  expect(log.mock.calls.map(([line]) => line).filter(line => line === "accepted")).toEqual(["accepted"]);
  expect(io.close).toHaveBeenCalledTimes(3);
  io.proxy.mockReturnValue(true);
  expect(await deps.choose!({ workspace })).toBe("type");
  expect(await deps.choose!({ workspace, credential: "CUSTOM" })).toBe("type");
  io.prompt.mockRejectedValueOnce(new Error("cancelled"));
  expect(await deps.ask("name")).toBeNull();
  expect(await deps.openaiWay!({ workspace }, "test")).toBe("direct");
});

test("the search picker matches case-insensitively and hides terminal controls", async () => {
  const pick = rowPicker({ plain: false, log: vi.fn(), ask: vi.fn() });
  const rows = Array.from({ length: 13 }, (_, i) => ({ name: i === 12 ? "Model\x1b" : "other", value: i }));
  io.prompt.mockImplementationOnce(([item]: [{ source: (s: string) => unknown[] }]) => {
    expect(item.source("MODEL")).toEqual([{ name: "Model\\u001b", value: 12 }]);
    return { taken: 12 };
  });
  expect(await pick("select", rows)).toBe(12);
});

test("the chat lists usual then recent models once and uses a separate command behind a proxy", async () => {
  const amc = vi.fn(),
    view = {
      workspace,
      agentId: "agent",
      model: "local",
      provider: "ollama",
      own: { credentialsHome: "home", credentialsFile: "file" },
      amc
    } as unknown as ChatCommandView;
  io.usual.mockReturnValue({ ais: [local] });
  io.last.mockReturnValue([
    { chat: { sessionId: "here" }, ai: local },
    { chat: { sessionId: "empty" }, ai: null },
    { chat: { sessionId: "elsewhere" }, ai: { provider: "absent", model: "gone" } }
  ]);
  expect((await aiList(view)).ais).toEqual([local, { provider: "ollama", model: "paid" }]);
  expect(io.close).toHaveBeenCalledOnce();
  io.proxy.mockReturnValue(true);
  amc
    .mockResolvedValueOnce({
      code: 0,
      stdout: JSON.stringify([
        { ...models, problem: "offline" },
        { ...models, models: [], problem: "silent", silent: true }
      ])
    })
    .mockResolvedValue({ code: 1 });
  expect((await aiList(view)).problems).toEqual(["offline"]);
  expect(amc).toHaveBeenCalledWith(["models", "list", "--json", "--credentials-home", "home", "--credentials-file", "file"]);
  expect(await aiList(view)).toEqual({ ais: [], problems: [] });
});

test.each([
  ["localhost:11434/v1", "http://127.0.0.1:11434"],
  ["127.0.0.1:11434", "http://127.0.0.1:11434"],
  ["http://localhost:51234", "http://127.0.0.1:51234"]
])("the AI picker keeps the local address %s", async (typed, baseUrl) => {
  expect(await chooseAi(chooser("2"), "ollama", typed)).toEqual({ ...local, baseUrl });
  expect(io.list).toHaveBeenCalledWith(expect.objectContaining({ only: "ollama", at: baseUrl }));
});

test("a typed company address leaves model entry to the person", async () => {
  expect(await chooseAi(chooser(), undefined, "https://models.example.org")).toBe("type");
  expect(io.list).not.toHaveBeenCalled();
});

test("an AI at the previous local address comes first for the person to choose", async () => {
  const address = "http://127.0.0.1:51234";
  io.last.mockReturnValue([{ chat: { sessionId: "previous" }, ai: local, address }]);
  expect(await chooseAi(chooser("1"))).toEqual({ ...local, baseUrl: address });
});

test("a silent previous address is named beside the available choices", async () => {
  io.last.mockReturnValue([{ chat: { sessionId: "previous" }, ai: local, address: "http://127.0.0.1:51234" }]);
  io.list.mockResolvedValueOnce([]);
  const ask = chooser("2");
  expect(await chooseAi(ask)).toEqual(local);
  expect(ask.log).toHaveBeenCalledWith(expect.stringContaining("Start ollama at 127.0.0.1:51234"));
});

test("after the company refuses the key, Enter stops before the model list", async () => {
  const { CompanyKeyRefused } = await import("../src/llm/companyKeys.js");
  const lines: string[] = [], deps = chatSetupDeps({ log: line => lines.push(line) });
  io.secret.mockResolvedValueOnce("sample").mockResolvedValueOnce("");
  io.keep.mockRejectedValueOnce(new CompanyKeyRefused(422, "A4_KEY_REFUSED", "Cloud did not accept this key."));
  expect(await deps.choose!({ workspace, provider: "cloud" })).toBeNull();
  expect(lines).toContain("Cloud did not accept this key.");
  expect(lines.join(" ")).not.toContain("sample");
  expect(io.secret).toHaveBeenCalledTimes(2);
  expect(io.keep).toHaveBeenCalledOnce();
  expect(io.list).not.toHaveBeenCalled();
  expect(io.close).toHaveBeenCalledTimes(2);
});

test("a model name uses the newest named chat and leaves an unnamed one out", async () => {
  io.last.mockReturnValue([
    { chat: { sessionId: "private" }, name: null, ai: { provider: "cloud", model: "local" } },
    { chat: { sessionId: "listed" }, name: "Garden", ai: local },
    { chat: { sessionId: "earlier" }, name: "Books", ai: { provider: "cloud", model: "local" } }
  ]);
  const deps = chatSetupDeps({ log: vi.fn() });
  expect(await deps.whose!({ workspace }, "local")).toBe("ollama");
  expect(io.list).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ only: "ollama" }));
  io.proxy.mockReturnValue(true);
  expect(await deps.whose!({ workspace }, "local")).toBeNull();
  expect(io.list).toHaveBeenCalledOnce();
});
