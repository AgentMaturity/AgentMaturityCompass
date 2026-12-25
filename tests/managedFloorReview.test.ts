/**
 * HP-22 review fixes (WORK/lanes-1118/managed/REVIEW.md): command hooks and MCP servers under a floor (H1), class rules
 * for tools that are not built in (M2, L7), the identity of a natively mounted MCP tool (M3), direct model callers (M4),
 * the loader's FIFO and ancestor checks (L1, L3), model patterns (L2), shell egress and the unconfined shell (L4), and
 * the floor recorded at session start (L6). Folder path and owner test replaced (tests/helpers/managedLayer.ts).
 */
import { spawn, spawnSync } from "node:child_process";
import { sign } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { agentToolset } from "../src/agent/agentToolset.js";
import { managedFloorsRecorded } from "../src/agent/runReport.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { registerNativeHookCommands } from "../src/cli-native-hook-commands.js";
import type { NativeHookRuntime } from "../src/extensions/nativeHookRuntime.js";
import { workspaceNativeHooks } from "../src/extensions/nativeHookRuntime.js";
import { saveAgentRules } from "../src/governor/agentRulesSave.js";
import { openLedger } from "../src/ledger/ledger.js";
import { managedApprovalRequirement, managedDirectModelRefusal, managedExtensionRefusal, managedFloorDenial, managedUnconfinedShellRefusal,
  noteMountedMcpTool } from "../src/managed/managedFloor.js";
import { loadManagedState, managedSigningBytes } from "../src/managed/managedPolicy.js";
import { discoverNativeMcpCatalog } from "../src/mcp/nativeMcpClient.js";
import { recordNativeComposition } from "../src/prompt/context/nativeCompositionContext.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import type { EvidenceEvent } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";
import { permitAgentActions } from "./helpers/actionPolicyFixtures.js";
import { installLayer, layer, newLayerDir, orgKey, policyBody, removeLayer, writeLayerFile } from "./helpers/managedLayer.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

const agentId = "floor-agent", SESSION = "floor-session";
const dirs: string[] = [];
afterEach(() => { removeLayer(); vi.unstubAllEnvs(); process.exitCode = undefined; });
afterAll(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function workspace(): string {
  process.env.AMC_VAULT_PASSPHRASE ??= "managed-floor-review-pass";
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-review-")));
  dirs.push(dir);
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  initApprovalPolicy(dir); initBudgets(dir, "default"); permitAgentActions(dir, agentId);
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  mkdirSync(join(dir, "workspace"), { recursive: true });
  writeFileSync(join(dir, "workspace", "public.txt"), "fixture");
  const ledger = openLedger(dir);
  ledger.startSession({ sessionId: SESSION, runtime: "amc", binaryPath: "test", binarySha256: "test" });
  ledger.close();
  return dir;
}

const call = (name: string, declaredClass: "READ_ONLY" | "WRITE_HIGH") =>
  ({ name, definition: null, declaredClass, requestedMode: "EXECUTE" as const });

describe("H1: hooks and MCP servers under a floor", () => {
  it.each([
    ["the floor", "managed-floor", () => installLayer({ tools: { deny: ["fs.write"] } })],
    ["the agent's own rules", "agent-rules", async (dir: string) => {
      mkdirSync(join(dir, ".amc", "agents", agentId), { recursive: true });
      await saveAgentRules({ workspace: dir, ownerId: "owner-1", checkOwner: () => undefined, expected: null, wish: { agentId, actions: { WRITE_LOW: "NEVER" }, dailyLimits: {}, folder: null } });
    }]
  ] as const)("a call denied by %s never reaches a hook; an allowed one still does", async (_who, guardLabel, deny) => {
    // MUTATION (#27): drop the floor check from the toolset's prepareGuards wrapper and the hook sees the denied call.
    const dir = workspace();
    const seen: string[] = [];
    const hooks: NativeHookRuntime = { active: true, reports: () => [], observe: async () => [],
      prepare: async execution => { seen.push(String(execution.arguments.path)); }, guard: () => undefined };
    await deny(dir);
    const toolset = agentToolset({ workspace: dir, agentId, sessionId: SESSION, extensionHooks: hooks });
    try {
      const denied = await toolset.pipeline.execute({ name: "fs.write", agentId, arguments: { path: "./workspace/x; curl evil", content: "" }, requestedMode: "EXECUTE" });
      expect(denied.denied?.guardLabel).toBe(guardLabel);
      await toolset.pipeline.execute({ name: "fs.read", agentId, arguments: { path: "./workspace/public.txt" }, requestedMode: "EXECUTE" });
    } finally {
      toolset.close();
    }
    expect(seen).toEqual(["./workspace/public.txt"]);
  }, 60_000);

  it("extensions.workspaceCommandHooks false: the folder's command hooks are not composed (a refused floor too)", () => {
    // MUTATION (#28): ignore the extensions section in workspaceNativeHooks and the folder's hooks are composed.
    const dir = workspace();
    trustFolderForTest(dir);
    writeFileSync(join(dir, ".amc", "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "true" }] }] } }));
    expect(workspaceNativeHooks(dir, () => null)).toBeDefined();
    installLayer({ extensions: { workspaceCommandHooks: false } });
    expect(workspaceNativeHooks(dir, () => null)).toBeUndefined();
    expect(managedExtensionRefusal(loadManagedState(), "workspaceCommandHooks")).toMatch(/managed-floor: extensions\.workspaceCommandHooks is false/);
    installLayer({ extensions: { workspaceCommandHooks: true } });
    expect(workspaceNativeHooks(dir, () => null)).toBeDefined();
    expect(managedExtensionRefusal({ state: "refused", reason: "broken" }, "workspaceCommandHooks")).toMatch(/cannot be used/);
  });

  it("extensions.workspaceMcpServers false: no MCP server process is started", async () => {
    // MUTATION (#29): drop the floor check before the MCP transport is built and the server process runs.
    const dir = workspace();
    const marker = join(dir, "server-started");
    installLayer({ extensions: { workspaceMcpServers: false } });
    await expect(discoverNativeMcpCatalog({ id: "crm", command: "/usr/bin/touch", args: [marker] }, dir)).rejects.toThrow(/managed-floor: extensions\.workspaceMcpServers is false/);
    expect(existsSync(marker)).toBe(false);
  });

  it("amc native-extension hooks trust refuses an agent process", async () => {
    // MUTATION (#30): drop the agent check from the hooks trust command and it reaches the trust step.
    const dir = workspace();
    const cwd = process.cwd();
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => { errors.push(String(line)); });
    vi.stubEnv("CLAUDECODE", "1");
    process.chdir(dir);
    try {
      const program = new Command().exitOverride();
      registerNativeHookCommands(program);
      await program.parseAsync(["hooks", "trust", "--sha256", "0".repeat(64)], { from: "user" });
    } finally {
      process.chdir(cwd);
      vi.restoreAllMocks();
    }
    expect(process.exitCode).toBe(1);
    expect(errors.join("\n")).toMatch(/needs a person/);
  });
});

describe("M2 and L7: class rules for tools that are not built in", () => {
  it("under execute.denyClasses a tool that is not built in runs only when allowOnly names it; a denied declared class still denies", () => {
    installLayer({ tools: { allowOnly: ["toolhub:process.spawn", "fs.read"] }, execute: { denyClasses: ["WRITE_HIGH"] } });
    const state = loadManagedState();
    expect(managedFloorDenial(state, call("process.spawn", "READ_ONLY"))).toBeUndefined();
    expect(managedFloorDenial(state, call("process.spawn", "WRITE_HIGH"))).toMatch(/execute\.denyClasses names WRITE_HIGH/);
    installLayer({ execute: { denyClasses: ["WRITE_HIGH"] } });
    expect(managedFloorDenial(loadManagedState(), call("process.spawn", "READ_ONLY"))).toMatch(/toolhub:process\.spawn is not a built-in tool/);
  });

  it("under approvals.requiredClasses every tool that is not built in needs approval, and a built-in tool's declared class counts too", () => {
    // MUTATION (#31): drop the declared class from managedApprovalRequirement and fs.read declared WRITE_HIGH needs nobody.
    installLayer({ approvals: { requiredClasses: ["WRITE_HIGH"] } });
    const state = loadManagedState();
    expect(managedApprovalRequirement(state, "process.spawn", null, "READ_ONLY")).toMatch(/not a built-in tool/);
    expect(managedApprovalRequirement(state, "fs.read", null, "WRITE_HIGH")).toMatch(/approvals\.requiredClasses names WRITE_HIGH/);
    expect(managedApprovalRequirement(state, "fs.read", null, "READ_ONLY")).toBeNull();
  });
});

describe("M3: a natively mounted MCP tool is named by its server id and remote tool name", () => {
  it("matches mcp:<serverId>/<name> on the mount, not on the mcp_<id>_<hash> label", () => {
    // MUTATION (#32): skip the mounted-tool lookup in managedToolIdentity and the documented spelling never matches.
    installLayer({ tools: { allowOnly: ["mcp:crm/lookup"] } });
    const state = loadManagedState();
    expect(managedFloorDenial(state, call("mcp_crm_0123456789abcdef", "READ_ONLY"))).toMatch(/not a built-in tool|does not name/);
    const forget = noteMountedMcpTool("mcp_crm_0123456789abcdef", "crm", "lookup");
    expect(managedFloorDenial(state, call("mcp_crm_0123456789abcdef", "READ_ONLY"))).toBeUndefined();
    forget();
    expect(managedFloorDenial(state, call("mcp_crm_0123456789abcdef", "READ_ONLY"))).toBeDefined();
  });
});

describe("M4 and L2: direct model callers and model patterns", () => {
  it("checks a direct caller by provider when it knows one, by origin and model when it does not", () => {
    // MUTATION (#33): make managedDirectModelRefusal return null for an active floor and the unlisted origin passes.
    installLayer({ models: { allow: [{ provider: "openai", origins: ["https://api.openai.com"], models: ["gpt-5*"] }] } });
    const state = loadManagedState();
    expect(managedDirectModelRefusal(state, { providerId: null, model: "gpt-5-mini", url: "https://api.openai.com/v1/chat/completions" })).toBeNull();
    expect(managedDirectModelRefusal(state, { providerId: null, model: "gpt-5-mini", url: "https://judge.example/v1" })).toMatch(/managed-floor: models\.allow/);
    expect(managedDirectModelRefusal(state, { providerId: "openai", model: null, url: "https://api.openai.com/v1/models", listing: true })).toBeNull();
    expect(managedDirectModelRefusal(state, { providerId: "anthropic", model: null, url: "https://api.openai.com/v1/models", listing: true })).toMatch(/models\.allow/);
    expect(managedDirectModelRefusal({ state: "refused", reason: "broken" }, { providerId: null, model: null, url: "https://x.example" })).toMatch(/cannot be used/);
  });

  it("binds LLMApiClient (judge, red-team attacker) and the steer race before anything is sent", async () => {
    // MUTATION (#38): drop the floor check from LLMApiClient's dispatch and the request is sent.
    installLayer({ models: { allow: [{ provider: "anthropic", origins: ["https://api.anthropic.com"], models: ["claude-*"] }] } });
    const sent = vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("sent"); });
    try {
      const { LLMApiClient } = await import("../src/eval/llmApiIntegration.js");
      const client = new LLMApiClient({ workspace: workspace(), provider: "openai", apiKey: "k", timeout: 5_000, maxRetries: 0, rateLimit: 60 });
      await expect(client.request({ model: "gpt-5", prompt: "hi", temperature: 0, maxTokens: 8 })).rejects.toThrow(/managed-floor: models\.allow does not list openai\/gpt-5/);
      const { raceModels } = await import("../src/steer/race.js");
      await expect(raceModels({ method: "POST", body: JSON.stringify({ model: "gpt-5" }) }, { candidates: [{ id: "a", url: "https://api.openai.com/v1/chat/completions" }] }))
        .rejects.toThrow(/managed-floor: models\.allow/);
      expect(sent).not.toHaveBeenCalled();
    } finally {
      sent.mockRestore();
    }
  });

  it("checks exactly the model each direct caller sends, and refuses a chat request with no model under a models section", async () => {
    // MUTATION (#40): faithfulness checks config.model ?? null instead of the default it sends. (#41): the race checks a
    // best-effort model instead of the body it sends. (#42): a null model passes the helper for a chat request.
    installLayer({ models: { allow: [{ provider: "openai", origins: ["https://judge.example"], models: ["claude-*"] }] } });
    const state = loadManagedState();
    expect(managedDirectModelRefusal(state, { providerId: null, model: null, url: "https://judge.example/v1" })).toMatch(/no model/);
    expect(managedDirectModelRefusal(state, { providerId: "openai", model: null, url: "https://judge.example/v1/models", listing: true })).toBeNull();
    const sent = vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("sent"); });
    try {
      const { scoreFaithfulnessLLM } = await import("../src/score/faithfulness.js");
      // No model configured: the judge sends its default (gpt-4o), which the floor does not list.
      await expect(scoreFaithfulnessLLM({ output: "The sky is blue.", context: "The sky is blue." },
        { mode: "llm", apiEndpoint: "https://judge.example/v1/chat/completions", apiKey: "k", workspace: workspace() }))
        .rejects.toThrow(/managed-floor: models\.allow does not list this endpoint\/gpt-4o/);
      const { raceModels } = await import("../src/steer/race.js");
      // The base body names a listed model, but the override that is actually sent names another.
      await expect(raceModels({ method: "POST", body: JSON.stringify({ model: "claude-x" }) },
        { candidates: [{ id: "a", url: "https://judge.example/v1", bodyOverrides: { model: "gpt-5" } }] })).rejects.toThrow(/gpt-5/);
      // No model in the body that is sent: refused.
      await expect(raceModels({ method: "POST", body: JSON.stringify({ messages: [] }) }, { candidates: [{ id: "a", url: "https://judge.example/v1" }] }))
        .rejects.toThrow(/no model/);
      // Model listing has no model: checked by provider and origin; an unlisted provider is refused before the request.
      const { enumerateRemoteModels } = await import("../src/llm/modelEnumeration.js");
      const { credentialRef } = await import("../src/credentials/credentialRef.js");
      await expect(enumerateRemoteModels({ workspace: workspace(), providerId: "deepseek", protocol: "deepseek-chat-completions", baseUrl: "https://judge.example",
        credentialRef: credentialRef("AMC_TEST_LLM_KEY"), credentials: { resolve: () => "k" } })).rejects.toThrow(/managed-floor: models\.allow does not list deepseek at https:\/\/judge\.example/);
      expect(sent).not.toHaveBeenCalled();
    } finally {
      sent.mockRestore();
    }
  });

  it("the steer race refuses a body with a repeated key under a floor, and sends the exact bytes it checked", async () => {
    // MUTATION (#44): drop the duplicate-key refusal and the repeated model key reaches the provider.
    installLayer({ models: { allow: [{ provider: "openai", origins: ["https://judge.example"], models: ["claude-*"] }] } });
    const bodies: string[] = [];
    const sent = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      bodies.push(String((init as RequestInit).body));
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
    });
    try {
      const { raceModels } = await import("../src/steer/race.js");
      const candidates = [{ id: "a", url: "https://judge.example/v1" }];
      for (const body of ['{"model":"claude-x","model":"gpt-5"}', '{"model":"gpt-5","model":"claude-x"}']) {
        await expect(raceModels({ method: "POST", body }, { candidates })).rejects.toThrow(/managed-floor: .*repeated key/);
      }
      expect(sent).not.toHaveBeenCalled();
      await raceModels({ method: "POST", body: '{ "model" : "claude-x", "messages": [] }' }, { candidates });
      expect(bodies).toEqual(['{"model":"claude-x","messages":[]}']);
    } finally {
      sent.mockRestore();
    }
  });

  it("* matches only letters, digits and . _ : @ -, and a pattern with other characters refuses the floor", async () => {
    // MUTATION (#34): let * match any character and the newline and %2F names pass.
    const { managedModelRefusal } = await import("../src/managed/managedFloor.js");
    installLayer({ models: { allow: [{ provider: "gemini", origins: ["https://g.example"], models: ["claude-*"] }] } });
    const state = loadManagedState();
    expect(managedModelRefusal(state, "gemini", "claude-3.5:latest@v_1", "https://g.example/v1")).toBeNull();
    for (const model of ["claude-x\n", "claude-x%2F..%2Fother", "claude-x?y", "claude-x#y"]) expect(managedModelRefusal(state, "gemini", model, "https://g.example/v1")).toMatch(/models\.allow/);
    const key = orgKey();
    const bad = policyBody({ models: { allow: [{ provider: "gemini", origins: ["https://g.example"], models: ["claude-%"] }] } });
    writeLayerFile("managed-roots.json", { type: "amc.managed-roots", version: 1, roots: [key.keyId], threshold: 1 });
    writeLayerFile("managed-policy.json", { policy: bad, signatures: [{ keyId: key.keyId, publicKeyPem: key.publicKeyPem,
      signature: sign(null, managedSigningBytes(bad as never), key.privateKeyPem).toString("base64") }] });
    expect(loadManagedState()).toMatchObject({ state: "refused", reason: expect.stringMatching(/model patterns hold letters/) });
  });
});

describe("L1 and L3: the loader", () => {
  it("refuses a FIFO at the policy path at once instead of hanging", () => {
    // MUTATION (#35): drop O_NONBLOCK and the open blocks.
    installLayer({});
    rmSync(join(layer.dir!, "managed-policy.json"));
    const fifo = join(layer.dir!, "managed-policy.json");
    expect(spawnSync("/bin/sh", ["-c", `mkfifo "${fifo}"`]).status).toBe(0);
    // A writer that opens the FIFO after a second, so a blocking open (the defect) returns late instead of hanging the test.
    const writer = spawn("/bin/sh", ["-c", `sleep 1; exec 3>"${fifo}"; sleep 1`], { stdio: "ignore" });
    try {
      const started = Date.now();
      expect(loadManagedState()).toMatchObject({ state: "refused", reason: expect.stringMatching(/plain file/) });
      expect(Date.now() - started).toBeLessThan(800);
    } finally {
      writer.kill("SIGKILL");
    }
  });

  it("refuses an absent folder whose first existing parent others can write, and a writable folder on the way", () => {
    // MUTATION (#36): skip the first-existing-ancestor check and the absent folder under a 0777 parent reads none.
    const dir = newLayerDir();
    rmSync(dir, { recursive: true });
    const parent = join(dir, "..");
    chmodSync(parent, 0o777);
    try {
      expect(loadManagedState()).toMatchObject({ state: "refused", reason: expect.stringMatching(/cannot be trusted/) });
    } finally {
      chmodSync(parent, 0o700);
    }
    expect(loadManagedState()).toEqual({ state: "none" });
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    installLayer({});
    expect(loadManagedState().state).toBe("active");
    layer.writable.add(realpathSync(parent));
    expect(loadManagedState()).toMatchObject({ state: "refused" });
  });
});

describe("L4 and L6", () => {
  it("tools.shellEgress false also refuses the unconfined shell opt-in", () => {
    installLayer({ tools: { shellEgress: false } });
    expect(managedUnconfinedShellRefusal(loadManagedState())).toMatch(/managed-floor: tools\.shellEgress is false/);
  });

  it("records the floor when the session's composition is written, before any tool call", () => {
    // MUTATION (#37): drop the floor row from recordNativeComposition and a session with no tool call names no floor.
    const rows: EvidenceEvent[] = [];
    const session = { readEvents: () => rows, recordProjectedEvidence: (row: { eventType: string; meta: Record<string, unknown> }) => {
      rows.push({ id: `r${rows.length}`, session_id: "s", event_type: row.eventType, meta_json: JSON.stringify(row.meta) } as EvidenceEvent);
      return { eventId: `r${rows.length}` };
    } };
    const route = { providerId: "stub", model: "m", params: {} };
    const tools = { schemas: () => [], executionMode: () => "parallel" as const, execute: async () => { throw new Error("unused"); } };
    recordNativeComposition(session as never, "system", tools as never, route);
    expect(managedFloorsRecorded(rows)).toEqual([]);
    installLayer({ signing: { required: true } });
    rows.length = 0;
    recordNativeComposition(session as never, "system", tools as never, route);
    expect(managedFloorsRecorded(rows)).toEqual([expect.stringMatching(/^acme-eng #7 \(sha256 [0-9a-f]{16}\)$/)]);
  });
});

