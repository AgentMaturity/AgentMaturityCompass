import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openAgentSession } from "../src/agent/agentSession.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { initWorkspace } from "../src/workspace.js";
import { FixedCredentials, LOOP_MODEL, LOOP_PROVIDER, scriptedAdapter, silentTransport, textStep } from "./helpers/agentLoopHarness.js";

/**
 * The SDK-facing agent session: what it reports about its own resources, and that a closed session refuses to withdraw
 * a queued submission instead of touching a driver it no longer owns.
 */
const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function open() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-agent-session-surface-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-agent-session-surface-home-")));
  dirs.push(root, home);
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "agent-session-surface-fixture");
  initWorkspace({ workspacePath: root, agentId: "default", trustBoundaryMode: "isolated" });
  const registry = new AdapterRegistry();
  registry.register({ providerId: LOOP_PROVIDER, adapter: scriptedAdapter([textStep("one")]), baseUrl: "https://api.anthropic.invalid",
    credentialRef: credentialRef("AMC_LOOP_TEST_KEY"), models: [LOOP_MODEL] });
  return openAgentSession({ workspace: root, agentId: "default", tools: "none", systemPrompt: "s", harnessVersion: "3.2.0",
    compositionDigest: "surface", policyDigest: "surface", route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 64 } },
    makeLlm: own => new LlmRuntime({ session: own, registry, credentials: new FixedCredentials(), transport: silentTransport }) });
}

describe("agent session surface", () => {
  it("reports its resources, withdraws nothing unknown while open, and refuses to withdraw once closed", async () => {
    const session = open();
    const status = session.resourceStatus!();
    // No extension host or MCP was bound to this session; the skill catalog of the workspace is reported by digest.
    expect(status).toMatchObject({ extensions: null, mcp: null, skills: { loaded: null } });
    expect(status.skills?.catalogDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(session.withdraw!("no-such-message")).toBe(false);
    await session.close();
    expect(() => session.withdraw!("no-such-message")).toThrow("Session is closed.");
  });
});
