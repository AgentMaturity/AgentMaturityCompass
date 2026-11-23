import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openAgentSession } from "../src/agent/agentSession.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { loadNativeCommandHooks, trustNativeCommandHooks } from "../src/extensions/nativeCommandHookConfig.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { initWorkspace } from "../src/workspace.js";
import { FixedCredentials, LOOP_MODEL, LOOP_PROVIDER, scriptedAdapter, silentTransport, textStep } from "./helpers/agentLoopHarness.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

/**
 * HP-28 on a real shared session (the ACP/SDK/work-consumer path): SessionStart fires on the first turn, SessionEnd fires
 * on close(), and the SessionEnd row is in the session BEFORE `session/close` seals it.
 */
const dirs: string[] = [];
afterEach(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("SessionStart and SessionEnd on a shared session", () => {
  it("fire once each, and the SessionEnd row lands before the seal", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp28-session-")));
    const home = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp28-session-home-")));
    dirs.push(root, home);
    vi.stubEnv("AMC_HOME", home);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "hp28-session-events-fixture");
    initWorkspace({ workspacePath: root, agentId: "default", trustBoundaryMode: "isolated" });
    trustFolderForTest(root);
    mkdirSync(join(root, ".amc", "hooks"), { recursive: true });
    writeFileSync(join(root, ".amc", "hooks", "log.js"),
      "const d=require('fs').readFileSync(0,'utf8');require('fs').appendFileSync(require('path').join(process.env.AMC_WORKSPACE,'seen.jsonl'),d+'\\n')");
    const handler = [{ hooks: [{ type: "command", command: [process.execPath, ".amc/hooks/log.js"] }] }];
    writeFileSync(join(root, ".amc", "hooks.json"), JSON.stringify({ hooks: { SessionStart: handler, SessionEnd: handler } }));
    const load = loadNativeCommandHooks(root);
    if (load.status !== "untrusted") throw new Error("fixture");
    trustNativeCommandHooks(root, load.mark);
    const registry = new AdapterRegistry();
    registry.register({ providerId: LOOP_PROVIDER, adapter: scriptedAdapter([textStep("one"), textStep("two")]), baseUrl: "https://api.anthropic.invalid",
      credentialRef: credentialRef("AMC_LOOP_TEST_KEY"), models: [LOOP_MODEL] });
    const session = openAgentSession({ workspace: root, agentId: "default", tools: "workspace", trustWorkspace: true, systemPrompt: "s", harnessVersion: "3.2.0",
      compositionDigest: "hp28", policyDigest: "hp28", route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 64 } },
      makeLlm: own => new LlmRuntime({ session: own, registry, credentials: new FixedCredentials(), transport: silentTransport }) });
    expect(await session.prompt("hello")).toMatchObject({ ok: true });
    expect(await session.prompt("again")).toMatchObject({ ok: true });
    const events = session.readEvents();
    await session.close();
    expect(events).toBeDefined();
    const seen = readFileSync(join(root, "seen.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
    expect(seen.map(input => `${String(input.hook_event_name)}:${String(input.source ?? input.reason)}`)).toEqual(["SessionStart:startup", "SessionEnd:close"]);
    const { readNativeSessionEvents } = await import("../src/session/readNativeSessionEvents.js");
    const rows = readNativeSessionEvents(root, session.sessionId);
    const end = rows.findIndex(row => row.event_type === "audit" && (row.meta_json ?? "").includes("\"event\":\"SessionEnd\""));
    const close = rows.findIndex(row => row.event_type === "session/close");
    expect(end).toBeGreaterThan(-1);
    expect(close).toBe(rows.length - 1);
    expect(end).toBeLessThan(close);
  }, 120_000);
});
