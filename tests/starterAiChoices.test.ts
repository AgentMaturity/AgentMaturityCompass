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
vi.mock("inquirer", () => ({ default: { prompt: io.prompt } }));
vi.mock("../src/cli-credentials-commands.js", async original => ({ ...await original<object>(), openStore: io.open, readSecretFromStdinOrPrompt: io.secret }));
vi.mock("../src/credentials/credentialRef.js", async original => ({ ...await original<object>(), credentialRef: (s: string) => s }));
vi.mock("../src/llm/companyKeys.js", async original => ({ ...await original<object>(), keepNamedKey: io.keep }));
vi.mock("../src/llm/companyRequest.js", async original => ({ ...await original<object>(), placedKey: io.key }));
vi.mock("../src/llm/aiCompanies.js", async original => ({ ...await original<object>(), AI_COMPANIES: [{ id: "cloud", name: "Cloud", ais: "Cloud", keyPage: "https://cloud.example.test/keys" }] }));
vi.mock("../src/llm/workspaceAis.js", async original => ({ ...await original<object>(), placeOf: () => ({ keyName: "CLOUD_KEY" }) }));
vi.mock("../src/llm/myAis.js", async original => ({ ...await original<object>(), myAis: io.list }));
vi.mock("../src/llm/studioProviders.js", async original => ({ ...await original<object>(), STUDIO_LOCAL_PROVIDERS: ["ollama"], STUDIO_TRIAL_PROVIDERS: ["ollama", "cloud"] }));
vi.mock("../src/llm/nativeRouteDefaults.js", async original => ({ ...await original<object>(), nativeRouteDefaults: () => undefined }));
vi.mock("../src/setup/nativeFirstUseGuide.js", async original => ({ ...await original<object>(), inspectNativeFirstUse: vi.fn() }));
vi.mock("../src/setup/nativeChatSetup.js", async original => ({ ...await original<object>(), workspaceModelFamilies: vi.fn() }));
vi.mock("../src/setup/terminalChoices.js", async original => ({ ...await original<object>(), plainLines: () => true }));
vi.mock("../src/setup/nativeInteractiveNavigation.js", async original => ({ ...await original<object>(), listChats: io.last }));
vi.mock("../src/studio/chatStart.js", async original => ({ ...await original<object>(), chatStartOf: io.usual }));
vi.mock("../src/studio/chatNext.js", async original => ({ ...await original<object>(),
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
  io.last.mockReturnValue([{ ai: null }, { ai: local }]);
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
  expect(log).toHaveBeenCalledWith("accepted");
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
  io.last.mockReturnValue([{ ai: local }, { ai: null }, { ai: { provider: "absent", model: "gone" } }]);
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
