import * as setupPlans from "../src/a4/planTools.js";
import { IMAGE_PNG_BASE64 } from "./fixtures/nativeAcpImageRuntime.js";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "commander";
import { afterEach, beforeEach, test, expect, vi } from "vitest";
import { askHost, openKey, runAsk } from "../src/cli/ask/askRun.js";
import { inspectNativeFirstUse, missingCredentialGuidance } from "../src/setup/nativeFirstUseGuide.js";
import type { AgentLoopCliIo } from "../src/cli-agent-options.js";
import { imageInput } from "./fixtures/nativeAcpImageRuntime.js";
const io = vi.hoisted(() => ({
  vault: vi.fn(),
  unlock: vi.fn(),
  prompt: vi.fn(),
  operator: vi.fn(),
  shape: vi.fn(),
  input: vi.fn(),
  loop: vi.fn(),
  find: vi.fn(),
  tell: vi.fn(),
  keyForAgent: vi.fn(),
  place: vi.fn(),
  keys: vi.fn()
}));
vi.mock("inquirer", async original => {
  const real = await original<typeof import("inquirer")>();
  return { ...real, default: { ...real.default, createPromptModule: () => io.prompt } };
});
vi.mock("../src/fleet/paths.js", async original => ({ ...await original<object>(), resolveAgentId: () => "shop" }));
vi.mock("../src/setup/nativeChatDefaults.js", async original => ({ ...await original<object>(),
  chatCommandLimits: () => ({}),
  chatDefaults: () => ({ tools: "workspace" }),
  chatRoom: () => "500",
  usualLimits: () => ({ contextWindow: "21000" }),
  usualSteps: () => 4,
  usualThinking: () => ({ flags: {} })
}));
vi.mock("../src/setup/nativeChatInput.js", async original => ({ ...await original<object>(),
  attachMentionedFiles: (_: string, text: string) => ({ prompt: text, notes: [], refused: [], pictures: [] })
}));
vi.mock("../src/setup/nativeChatVault.js", async original => ({ ...await original<object>(),
  defaultChatVaultDeps: () => ({}),
  chatVaultPassphrase: (folder: string, deps: { ask: (folder: string, opens: (s: string) => boolean) => Promise<string> }) =>
    deps.ask(folder, (s) => s === "fixture")
}));
vi.mock("../src/prompt/answerStyles.js", async original => ({ ...await original<object>(), styleWords: () => null }));
vi.mock("../src/prompt/ownInstruction.js", async original => ({ ...await original<object>(), keepsOwnInstruction: () => false }));
vi.mock("../src/you/ownWay.js", async original => ({ ...await original<object>(), OWN_WAY: "own" }));
vi.mock("../src/setup/homeFolder.js", async original => ({ ...await original<object>(), homeFolder: () => null }));
vi.mock("../src/studio/nativeTaskNames.js", async original => ({ ...await original<object>(), WHOLE_CHAT: "\nInstructions: " }));
vi.mock("../src/studio/personMonth.js", async original => ({ ...await original<object>(), monthStop: () => null, withMonth: () => [] }));
vi.mock("../src/you/aboutYouPerson.js", async original => ({ ...await original<object>(), terminalPerson: () => "pat" }));
vi.mock("../src/vault/keptFolder.js", async original => ({ ...await original<object>(),
  KEPT_FOLDER_WORDS: { unanchored: "unconfirmed" },
  openKeptFolder: () => ({ opened: false, reason: "unanchored" })
}));
vi.mock("../src/vault/nobodyHere.js", async original => ({ ...await original<object>(), rememberNobodyHere: vi.fn() }));
vi.mock("../src/vault/operatorContext.js", async original => ({ ...await original<object>(), interactiveOperator: io.operator, agentMarker: () => null }));
vi.mock("../src/vault/passphraseFile.js", async original => ({ ...await original<object>(), unlockWithPassphraseFile: vi.fn() }));
vi.mock("../src/vault/vault.js", async original => ({ ...await original<object>(), vaultExists: () => true, vaultStatus: io.vault, unlockVault: io.unlock }));
vi.mock("../src/llm/companyRequest.js", async original => ({ ...await original<object>(), learnLocalModel: vi.fn() }));
vi.mock("../src/cli-agent-commands.js", async original => ({ ...await original<object>(),
  registerAgentCommands: (p: Command, stream: AgentLoopCliIo) =>
    p
      .command("agent-loop")
      .command("run [args...]")
      .allowUnknownOption()
      .action((args: string[]) => io.loop(stream, args))
}));
vi.mock("../src/cli/agentLoopOutputOptions.js", async original => ({ ...await original<object>(),
  readHeadlessPrompt: io.input,
  readProcessStdin: vi.fn(),
  RUN_EXIT_CODES: { ok: 0, failed: 1 },
  fencedText: (s: string) => "[" + s + "]"
}));
vi.mock("../src/cli/ask/askAi.js", async original => ({ ...await original<object>(), assertWayOut: vi.fn(), findAi: io.find, aiAsTyped: () => "ollama/model" }));
vi.mock("../src/llm/aiCompanies.js", async original => ({ ...await original<object>(), splitAi: () => ({ provider: "ollama", model: "model" }) }));
vi.mock("../src/cli/ask/askShape.js", async original => ({ ...await original<object>(), askForShape: io.shape }));
vi.mock("../src/cli/ask/askSetup.js", async original => ({ ...await original<object>(), setupDeps: () => ({}) }));
vi.mock("../src/session/sessionResume.js", async original => ({ ...await original<object>(), SessionResumeRefused: class extends Error {} }));
vi.mock("../src/settings/settingsStore.js", async original => ({ ...await original<object>(), SettingsError: class extends Error {} }));
vi.mock("../src/cli/ask/forOneStart.js", async original => ({ ...await original<object>(), forOneStart: () => ({}), assertForOneStart: vi.fn(), asSwitches: () => [] }));
vi.mock("../src/cli/ask/shapeFile.js", async original => ({ ...await original<object>(), readShape: () => ({}) }));
vi.mock("../src/cli/ask/tellReady.js", async original => ({ ...await original<object>(),
  tellReady: () => io.tell,
  tellOrQuestion: (tell: string, words: string[]) => ({ tell, words })
}));
vi.mock("../src/agent/stubProvider.js", async original => ({ ...await original<object>(), STUB_PROVIDER_ID: "stub", STUB_PROVIDER_MODEL: "stub" }));
vi.mock("../src/llm/aiFailures.js", async original => ({ ...await original<object>(), aiWords: () => "busy" }));
vi.mock("../src/llm/providers/ollamaContract.js", async original => ({ ...await original<object>(), OLLAMA_DEFAULT_BASE_URL: "http://localhost" }));
vi.mock("../src/llm/providers/openaiCompatibleRoutes.js", async original => ({ ...await original<object>(), OPENAI_COMPATIBLE_ROUTES: [], openaiCompatibleRouteFor: () => null }));
vi.mock("../src/llm/workspaceAis.js", async original => ({ ...await original<object>(),
  ownPlace: io.place,
  agentKeys: io.keys,
  keyForAgent: io.keyForAgent,
  hostOf: () => "firm.example",
  keyAtOwnAddress: () => "different address"
}));

let root: string;
const host = { write: vi.fn(), exit: vi.fn(), readStdin: vi.fn(), setUp: vi.fn(), error: vi.fn() };
const code = process.exitCode;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(process.env.AMC_HOME!, "ask-")));
  writeFileSync(join(root, "diagram.png"), Buffer.from(IMAGE_PNG_BASE64, "base64"));
  mkdirSync(join(root, ".amc"));
  vi.resetAllMocks();
  vi.spyOn(process, "cwd").mockReturnValue(root);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined);
  io.operator.mockReturnValue({ ok: false });
  io.vault.mockReturnValue({ unlocked: true });
  io.find.mockResolvedValue({ provider: "ollama", model: "model" });
  io.input.mockResolvedValue("why");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = code;
});
test("another agent key is rejected even when its name matches a key at a different address", async () => {
  io.place.mockReturnValue({ baseUrl: "https://firm.example", keyName: "FIRM_KEY" });
  io.keys.mockReturnValue([{ keyName: "AGENT_KEY", baseUrl: "https://other.example" }]);
  const guide = await inspectNativeFirstUse({ workspace: root, provider: "openai", credential: "AGENT_KEY", model: "small" });
  expect(guide).toMatchObject({ status: "blocked", code: "OTHER_ADDRESS" });
  expect(io.keys).toHaveBeenCalledWith(root);
});
test("a question with conflicting output modes reports the refusal without reading input", async () => {
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await runAsk(["why"], { json: true, events: true }, askHost(host.setUp));
  expect(JSON.parse(String(output.mock.calls[0]![0]))).toMatchObject({
    answer: null,
    exitCode: 1,
    refusal: expect.stringContaining("--events")
  });
  expect(error).toHaveBeenCalledWith(expect.stringContaining("--json"));
  expect(io.input).not.toHaveBeenCalled();
  expect(process.exitCode).toBe(1);
});
test("a password prompt validates without sending input to the answer stream", async () => {
  io.vault.mockReturnValue({ unlocked: false });
  io.prompt.mockImplementation(async ([question]: [{ validate: (s: string) => boolean | string }]) => {
    expect(question.validate("other")).toContain("does not open");
    expect(question.validate("fixture")).toBe(true);
    return { passphrase: "fixture" };
  });
  await openKey(root, true, vi.fn());
  expect(io.unlock).toHaveBeenCalledWith(root, "fixture");
});
test("a script cannot approve a tool or silently open an unanchored folder", async () => {
  await runAsk(["why"], { tools: "ask" }, host);
  expect(host.error).toHaveBeenCalledWith(expect.stringContaining("Nobody"));
  io.vault.mockReturnValue({ unlocked: false });
  await runAsk(["why"], {}, host);
  expect(host.error).toHaveBeenCalledWith(expect.stringContaining("unconfirmed"));
  expect(io.find).not.toHaveBeenCalled();
});
test("a slash in piped text stays data and a shape produces one JSON value", async () => {
  writeFileSync(join(root, "diagram.png"), imageInput().bytes);

  writeFileSync(join(root, "diagram.png"), Buffer.from(IMAGE_PNG_BASE64, "base64"));
  io.input.mockResolvedValue("/example");
  io.shape.mockResolvedValue({ value: { ok: true }, problem: null, result: { exitCode: 0, record: null } });
  await runAsk(["-"], { tell: true, shape: "object", image: ["diagram.png"], instructions: "brief" }, host);
  expect(io.shape).toHaveBeenCalledWith(
    expect.objectContaining({ flags: { contextWindow: "21000" }, images: [join(root, "diagram.png")], question: "Text from the pipe:\n[/example]\nInstructions: brief" })
  );
  expect(host.write).toHaveBeenCalledExactlyOnceWith('{"ok":true}\n');
  expect(io.tell).toHaveBeenCalledOnce();
});
test("the loop receives the question through stdin and keeps setup notes out of a refusal", async () => {
  let input: string | null | undefined;
  io.loop.mockImplementation(async (stream: AgentLoopCliIo) => {
    input = await stream.readStdin?.({ explicit: true });
    stream.error("workspace trusted");
    stream.error("rule refused");
    stream.log(JSON.stringify({ type: "error", message: "refused" }));
    stream.fail();
    stream.exit?.(1);
  });
  await runAsk(["why"], { tools: "read" }, host);
  expect(input).toBe("why");
  expect(host.error).toHaveBeenCalledExactlyOnceWith("rule refused");
  expect(host.exit).toHaveBeenCalledWith(1);
});
test.each([
  [{ shape: "object", tools: "read" }, "--tools"],
  [{ shape: "object", continue: true }, "--continue"],
  [{ shape: "object", events: true }, "--events"],
  [{ shape: "object", stop: ["done"] }, "--stop"],
  [{ continue: true, from: "old" }, "--from"],
  [{ ai: "ollama/model", model: "other" }, "--ai"]
] as const)("conflicting options %o are explained before the question is read", async (options, flag) => {
  await runAsk(["why"], options, host);
  expect(host.error).toHaveBeenCalledWith(expect.stringContaining(flag));
  expect(host.exit).toHaveBeenCalledWith(1);
  expect(io.input).not.toHaveBeenCalled();
  expect(io.loop).not.toHaveBeenCalled();
});
test("a failed pipe reports the read error and sends no question", async () => {
  io.input.mockImplementationOnce((stream: AgentLoopCliIo) => {
    stream.error("pipe closed");
    stream.fail();
    return null;
  });
  await runAsk(["-"], {}, host);
  expect(host.error).toHaveBeenCalledExactlyOnceWith("pipe closed");
  expect(io.find).not.toHaveBeenCalled();
});

test("a workspace address takes precedence over an override and its key cannot be used at another site", async () => {
  io.place.mockReturnValue({ baseUrl: "https://firm.example", keyName: "FIRM_KEY" });
  const guide = await inspectNativeFirstUse({ workspace: root, provider: "openai", baseUrl: "https://other.example" });
  expect(guide).toMatchObject({ status: "blocked", code: "OTHER_ADDRESS", message: expect.stringContaining("firm.example") });
  expect(io.keyForAgent).not.toHaveBeenCalled();
});

test("the first-use guide explains a refused agent key without suggesting a new credential", async () => {
  io.place.mockReturnValue({ baseUrl: "https://firm.example", keyName: "FIRM_KEY" });
  io.keys.mockReturnValue([{ keyName: "AGENT_KEY", baseUrl: "https://firm.example" }]);
  io.keyForAgent.mockImplementation(() => {
    throw new Error("This key belongs to another agent.");
  });
  const guidance = await missingCredentialGuidance({ workspace: root, provider: "openai", credential: "AGENT_KEY" });
  expect(guidance).toBe("This key belongs to another agent.");
  expect(io.keyForAgent).toHaveBeenCalledWith(
    root,
    "shop",
    expect.objectContaining({ credentialRef: "AGENT_KEY", baseUrl: "https://firm.example" })
  );
});

test("amc ask --image names a picture kept away by a hook before any request", async () => {
  const runtime = await import("../src/extensions/nativeHookRuntime.js");
  const guard = vi.fn(() => "Keep this file away.");
  vi.spyOn(runtime, "workspaceNativeHooks").mockReturnValue({
    active: true, handles: event => event === "PreToolUse", reports: () => [], observe: async () => [], prepare: async () => {}, guard
  });
  const image = join(root, "chart.png");
  writeFileSync(image, imageInput().bytes);
  await runAsk(["describe"], { image: [image], shape: "object" }, host);
  expect(guard).toHaveBeenCalledWith(expect.objectContaining({ name: "fs.read", arguments: { path: "chart.png" } }));
  expect(host.error).toHaveBeenCalledWith(expect.stringContaining("Not attached: chart.png. Your hook keeps this file away from the AI."));
  expect(io.shape).not.toHaveBeenCalled();
  expect(host.write).not.toHaveBeenCalled();
});

test("a script gets one refusal for a missing picture, with no folder name", async () => {
  await runAsk(["describe"], { image: ["diagram.png"], json: true }, host);
  expect(host.write).toHaveBeenCalledOnce();
  const line = String(host.write.mock.calls[0]![0]);
  expect(JSON.parse(line)).toMatchObject({ answer: null, record: null, exitCode: 1, refusal: 'There is no picture "diagram.png". Nothing was sent.' });
  expect(line).not.toContain(root);
  expect(io.loop).not.toHaveBeenCalled();
});

test("a question with a picture stays here when the chosen AI takes text alone", async () => {
  io.find.mockResolvedValue({ provider: "stub", model: "stub" });
  writeFileSync(join(root, "diagram.png"), imageInput().bytes);
  await runAsk(["describe"], { image: ["diagram.png"], events: true }, host);
  expect(host.write).toHaveBeenCalledOnce();
  expect(JSON.parse(String(host.write.mock.calls[0]![0]))).toMatchObject({
    type: "error", exitCode: 1, sessionId: null, message: "This AI cannot look at pictures through AMC. Choose another one with --ai."
  });
  expect(io.loop).not.toHaveBeenCalled();
});

test.each([{ tools: [], expected: ["--tools", "none"] },
  { tools: ["fs.read"], expected: ["--tools", "workspace", "--approval-mode", "plan"] }])("amc ask takes its default from the agent's Setup $tools", async ({ tools, expected }) => {
  const plan = vi.spyOn(setupPlans, "planTools").mockReturnValue(tools);
  io.loop.mockImplementationOnce((stream: AgentLoopCliIo) => stream.log(JSON.stringify({ type: "result", exitCode: 0 })));
  await runAsk(["why"], {}, host);
  expect(host.exit).toHaveBeenCalledWith(0);
  expect(plan).toHaveBeenCalledWith(root, "shop");
  expect(io.loop).toHaveBeenCalledTimes(1);
  const args: string[] = io.loop.mock.calls[0]![1];
  const offset = args.indexOf("--tools");
  expect(args.slice(offset, offset + expected.length)).toEqual(expected);
  expect(args.filter(arg => arg === "--tools")).toHaveLength(1);
});
