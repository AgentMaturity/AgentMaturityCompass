import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { runComposedTurn, type ComposedTurnOptions, type ComposedTurnHandle } from "../src/kernel/agentLoopRunner.js";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute, stubProviderTransport } from "../src/agent/stubProvider.js";

/** A composed turn with a steering owner offers that owner's steer to its host; without one, it offers none. */
describe("runComposedTurn host handle", () => {
  let workspace: string; let home: string;
  beforeEach(() => {
    workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-steer-chat-")));
    home = realpathSync(mkdtempSync(join(tmpdir(), "amc-steer-chat-home-")));
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  });
  afterEach(() => { rmSync(workspace, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); });
  const base = (): ComposedTurnOptions => ({
    workspace, agentId: "default", systemPrompt: "You are an AMC-governed agent.", prompt: "do it",
    route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: { max_tokens: 256, stream: true } },
    routes: [stubProviderRoute()], transport: stubProviderTransport(), credentials: { homeDir: home, env: {}, watch: false, projectDir: null, workspace: null }
  });

  it("binds steerChat to the owner; a steer before the turn starts is refused with the reason", async () => {
    let handle: ComposedTurnHandle | undefined;
    let steered: Promise<unknown> | undefined;
    await runComposedTurn({ ...base(), steeringOwner: { surface: "sdk", principalRef: "client:owner" },
      onReady: ready => { handle = ready; steered = ready.steerChat?.("look at the tests first").then(value => ({ value }), error => ({ error: String(error) })); } });
    expect(typeof handle?.steerChat).toBe("function");
    expect(await steered).toEqual({ value: { status: "refused", turn: null, reason: "There is no active turn to steer." } });
  });

  it("offers no steerChat without an owner", async () => {
    let handle: ComposedTurnHandle | undefined;
    await runComposedTurn({ ...base(), onReady: ready => { handle = ready; } });
    expect(handle).toBeDefined();
    expect(handle?.steerChat).toBeUndefined();
  });
});
