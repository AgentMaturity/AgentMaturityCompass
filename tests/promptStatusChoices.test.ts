import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { beforeEach, test, expect, vi } from "vitest";
import { registerPromptCommands } from "../src/cli-prompt-commands.js";
import {
  promptShowForApi,
  validateBridgeResponseWithPromptPolicy,
  promptStatusForApi,
  promptStatusForApiAsync,
  promptVerifyForApi,
  promptSchedulerTick,
  promptSchedulerSetEnabledForApi,
  promptSchedulerStatusForApi
} from "../src/prompt/promptPackApi.js";
const io = vi.hoisted(() => ({
  policy: vi.fn(),
  signature: vi.fn(),
  state: vi.fn(),
  save: vi.fn(),
  inspect: vi.fn(),
  verify: vi.fn(),
  agents: vi.fn(),
  refresh: vi.fn(),
  log: vi.fn(),
  error: vi.fn(),
  fail: vi.fn()
}));
vi.mock("../src/prompt/promptBridge.js", () => ({}));
vi.mock("../src/prompt/promptPackAsync.js", () => ({}));
vi.mock("../src/prompt/promptSchedulerAsync.js", () => ({}));
vi.mock("../src/prompt/promptLessonTransfer.js", () => ({}));
vi.mock("../src/fleet/registry.js", () => ({ listAgents: io.agents }));
vi.mock("../src/fleet/paths.js", () => ({}));
vi.mock("../src/utils/piiScan.js", () => ({ redactSnippet: () => "<REDACTED>" }));
vi.mock("../src/transparency/logChain.js", () => ({}));
vi.mock("../src/transparency/configWitness.js", () => ({}));
vi.mock("../src/prompt/promptPackVerifier.js", () => ({ verifyWorkspacePromptPack: io.verify }));
vi.mock("../src/prompt/promptPackArtifact.js", () => ({ inspectPromptPackArtifact: io.inspect }));
vi.mock("../src/prompt/promptDiff.js", () => ({}));
vi.mock("../src/prompt/promptPolicyStore.js", () => ({
  loadPromptPolicy: io.policy,
  loadPromptSchedulerState: io.state,
  savePromptSchedulerState: io.save,
  verifyPromptPolicySignature: io.signature,
  promptLatestPackPath: (dir: string, name: string) => join(dir, name),
  verifyPromptSchedulerStateSignature: () => ({ valid: true })
}));
vi.mock("../src/prompt/promptPolicyAsync.js", () => ({ promptPolicyForApiAsync: () => ({ policy: io.policy() }) }));
vi.mock("../src/prompt/promptPackStore.js", () => ({
  listPromptAgentsWithPacks: () => ["shop"],
  verifyPromptLintSignature: () => ({ valid: false, signatureExists: true, reason: "changed" })
}));
vi.mock("../src/prompt/promptPackSchema.js", () => ({ promptLintSchema: { parse: (value: unknown) => value } }));
vi.mock("../src/truthguard/truthguardApi.js", () => ({
  validateTruthguardForWorkspace: () => ({ result: { v: 1, status: "PASS", violations: [], reasons: [], missingEvidenceRefs: [] } })
}));

vi.mock("../src/prompt/agentPromptProfile.js", () => ({
  agentPromptProfile: () => ({ contextPlugins: [] }),
  buildAgentPromptRegistry: () => ({
    assemble: () => ({ sections: [{ name: "base", text: "café" }], contexts: [{ name: "files", text: "notes" }], variables: {} })
  })
}));
vi.mock("../src/prompt/context/contextHost.js", () => ({
  ContextPluginHost: class {
    register() {}
    refresh = io.refresh;
  }
}));
vi.mock("../src/prompt/context/instructionPrecedence.js", () => ({
  INSTRUCTION_PRECEDENCE_STATEMENT: "Project instructions win.",
  STRONGEST_INSTRUCTION_FILE: "AGENTS.md",
  instructionCandidates: () => [{ displayPath: "AMC.md" }]
}));
vi.mock("../src/prompt/context/instructionFiles.js", () => ({
  loadInstructionFiles: () => ({
    included: [
      {
        candidate: { displayPath: "AMC.md", scope: "project", precedence: 2 },
        bytes: 18,
        sha256: "file",
        imports: [{ displayPath: "notes.md", importedBy: "AMC.md", bytes: 4, sha256: "note", text: "private" }]
      }
    ],
    omitted: []
  })
}));
vi.mock("../src/prompt/context/instructionsContext.js", () => ({ sentOnce: () => ({ duplicates: [] }) }));
let workspace: string;
beforeEach(() => {
  vi.clearAllMocks();
  workspace = mkdtempSync(join(process.env.AMC_HOME!, "prompt-"));
  io.agents.mockReturnValue([{ id: "shop" }, { id: "shop" }]);
  io.policy.mockReturnValue({ promptPolicy: { templates: { byAgentType: { other: "general" } } } });
  io.signature.mockReturnValue({ valid: true });
  io.verify.mockReturnValue({ ok: false, errors: ["changed"] });
  io.state.mockReturnValue({ enabled: true, nextRefreshTs: Date.now() + 86_400_000 });
});
test("status separates missing packs, failed signatures and lint findings for each agent", async () => {
  writeFileSync(join(workspace, "shop"), "pack");
  io.inspect.mockReturnValue({
    pack: { packId: "id", templateId: "t", generatedTs: 1, bindings: { cgxPackSha256: "cgx" } },
    lint: { status: "PASS", findings: [{}] }
  });
  const status = await promptStatusForApiAsync(workspace);
  expect(status).toEqual(promptStatusForApi(workspace));
  expect(status).toMatchObject([
    { agentId: "default", hasPack: false, templateId: "general", signature: "MISSING" },
    { agentId: "shop", hasPack: true, signature: "FAIL", lint: "PASS", findings: 1 }
  ]);
  expect(promptVerifyForApi(workspace)).toEqual({
    ok: false,
    errors: ["pack(shop) invalid: changed", "lint(shop) signature invalid: changed"]
  });
});
test("scheduler waits for readiness, policy verification and the due time", () => {
  const tick = (workspaceReady = true) => promptSchedulerTick({ workspace, workspaceReady });
  expect(promptSchedulerStatusForApi(workspace)).toMatchObject({ state: { enabled: true }, signature: { valid: true } });
  expect(tick()).toEqual({ ran: false, reason: "not_due" });
  expect(io.save).not.toHaveBeenCalled();
  expect(tick(false).reason).toBe("workspace_not_ready");
  io.signature.mockReturnValueOnce({ valid: false, reason: "changed" });
  expect(tick().reason).toBe("policy_untrusted");
  expect(io.save).toHaveBeenCalledWith(
    workspace,
    expect.objectContaining({ lastOutcome: { status: "ERROR", reason: "prompt policy invalid: changed" } })
  );
  promptSchedulerSetEnabledForApi({ workspace, enabled: false });
  expect(io.save).toHaveBeenLastCalledWith(workspace, expect.objectContaining({ enabled: false, nextRefreshTs: expect.any(Number) }));
  io.state.mockReturnValueOnce({ enabled: false });
  expect(tick().reason).toBe("disabled");
});
async function run(...args: string[]) {
  const program = new Command().exitOverride();
  registerPromptCommands(program, io);
  await program.parseAsync(["system-prompt", ...args, "--workspace", workspace], { from: "user" });
}
test("the instruction report identifies imported files without printing their contents", async () => {
  await run("instructions", "--json");
  const text = io.log.mock.calls[0]![0] as string;
  expect(JSON.parse(text)).toMatchObject({
    searched: ["AMC.md"],
    included: [{ displayPath: "AMC.md", imports: [{ displayPath: "notes.md", importedBy: "AMC.md", bytes: 4 }] }]
  });
  expect(text).not.toContain("private");
  await run("instructions");
  const report = io.log.mock.calls[1]![0] as string;
  expect(report).toContain("AMC.md (project, 18 bytes)");
  expect(report).toContain("@notes.md (imported by AMC.md, 4 bytes)");
  expect(report).not.toContain("private");
});
test("the terminal reports UTF-8 byte counts and collects context only on request", async () => {
  await run("sections", "--json");
  expect(JSON.parse(io.log.mock.calls[0]![0])).toMatchObject({ sections: [{ name: "base", bytes: 5 }], contexts: ["files"] });
  expect(io.refresh).not.toHaveBeenCalled();
  await run("show", "--context", "--json");
  expect(JSON.parse(io.log.mock.calls[1]![0])).toMatchObject({ systemPrompt: "café", context: [{ name: "files", text: "notes" }] });
  expect(io.refresh).toHaveBeenCalledWith({ turn: 1, step: 1 });
  await run("sections", "--at", "invalid");
  expect(io.fail).toHaveBeenCalledOnce();
});
test("the terminal labels runtime context separately from the prompt and lists section sizes", async () => {
  await run("sections");
  expect(io.log.mock.calls.flat().join("\n")).toMatch(/1\. base \(5 bytes\)[\s\S]*Runtime-context contributions[\s\S]*files/);
  io.log.mockClear();
  await run("show", "--context");
  expect(io.log.mock.calls.flat().join("\n")).toMatch(/café[\s\S]*runtime context: files[\s\S]*notes/);
});
test("a pack shows the requested provider's instructions and preserves the JSON envelope", () => {
  const args = { workspace, agentId: "shop", format: "text", provider: "openai" } as const;
  expect(() => promptShowForApi(args)).toThrow("pack not found for agent shop");
  writeFileSync(join(workspace, "shop"), "pack");
  io.inspect.mockReturnValue({
    providerFiles: { openai: { systemMessage: "one" }, anthropic: { system: "two" }, gemini: { systemInstruction: "three" } }
  });
  expect(promptShowForApi(args)).toBe("one");
  expect(promptShowForApi({ ...args, provider: "anthropic" })).toBe("two");
  expect(promptShowForApi({ ...args, provider: "gemini" })).toBe("three");
  expect(promptShowForApi({ ...args, format: "json" })).toEqual({ systemMessage: "one" });
});
test("enforced bridge checks require evidence for strong claims and reject unknown output contracts", () => {
  type Input = Parameters<typeof validateBridgeResponseWithPromptPolicy>[0];
  const check = (provider: Input["provider"], responseBody: unknown, enforcementMode = "ENFORCE") =>
    validateBridgeResponseWithPromptPolicy({
      workspace,
      provider,
      responseBody,
      policy: {
        promptPolicy: {
          truth: {
            enforcementMode,
            requireTruthguardForBridgeResponses: true,
            requireEvidenceRefsForStrongClaims: true,
            strongClaimRegexes: ["guaranteed"],
            allowedOutputContractSchemaIds: ["known"]
          }
        }
      } as Input["policy"]
    });
  const content = [{ text: "Guaranteed" }, { text: "delivery" }];
  const message = { choices: [{ message: { content } }] };
  expect(check("openai", message)).toMatchObject({
    shouldBlock: true,
    output: { answer: "Guaranteed\ndelivery" },
    result: { reasons: ["strong claim requires evidenceRefs"] }
  });
  expect(check("anthropic", { content }, "WARN")).toMatchObject({ shouldBlock: false, result: { status: "FAIL" } });
  expect(check("gemini", { candidates: [{ content: { parts: content } }] })).toMatchObject({ shouldBlock: true });
  const response = (schemaId: string) => ({
    choices: [{ message: { content: JSON.stringify({ schemaId, claims: [{ text: "Guaranteed", evidenceRefs: ["r1"] }] }) } }]
  });
  expect(check("openai", response("known"))).toMatchObject({ shouldBlock: false, result: { status: "PASS" } });
  expect(check("openai", response("other"))).toMatchObject({
    shouldBlock: true,
    result: { reasons: ["output schemaId is not allowlisted"] }
  });
  expect(check("openai", {})).toMatchObject({ output: { answer: "UNKNOWN", claims: [] } });
});
