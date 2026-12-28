import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL, stubProviderRoute, stubProviderTransport } from "../src/agent/stubProvider.js";
import type { AgentToolSeam } from "../src/agent/toolSeam.js";
import { runComposedTurn, type ComposedToolSession, type ComposedTurnHandle } from "../src/kernel/agentLoopRunner.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { readSessionSpillObject } from "../src/session/spill/spillRead.js";
import { MAX_FULL_CAPTURE_BYTES } from "../src/tools/builtin/captureRedaction.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";

/**
 * HL-20 on the composed loop. A tool reaches the turn's session only through the narrow writer the turn binds
 * (ComposedToolSession), so bash's full capture depends on that writer keeping an input past its cap: a signed
 * commitment row in the turn's own log first, then the encrypted object. bashFullCapture.test.ts covers the capture
 * against the session service; this is the same retention through a real composed turn, with a plain tool standing in
 * for bash because a sandboxed shell is not available on every test host.
 */
const dirs: string[] = [];
let workspace: string | undefined;
beforeEach(() => {
  const checkpoints = realpathSync(mkdtempSync(join(tmpdir(), "amc-composed-retention-control-")));
  dirs.push(checkpoints);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", checkpoints);
});
afterEach(() => {
  vi.unstubAllEnvs();
  if (workspace !== undefined) lockVault(workspace);
  workspace = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const commitments = (rows: readonly { event_type: string; meta_json: string }[]) => rows
  .filter(row => row.event_type === "tool/spill-commitment").map(row => JSON.parse(row.meta_json) as Record<string, unknown>);

test("a tool in a composed turn keeps a whole output through the turn's writer: committed before the call returns, read back intact", async () => {
  const dir = workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-composed-retention-")));
  dirs.push(dir);
  initWorkspaceWithoutActionPolicy({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" }); // this file is not about the Action Policy
  const whole = Buffer.from("line of shell output the model never saw\n".repeat(4_096), "utf8"); // 168 KB
  let writer: ComposedToolSession | undefined, handle: ComposedTurnHandle | undefined;
  let kept: { callId: string; locator: string | null; committedDuringCall: Record<string, unknown>[] } | undefined;
  const tools: AgentToolSeam = {
    schemas: () => [{ name: "keep", description: "Keeps its whole output.", parameters: { type: "object", properties: {} } }],
    executionMode: () => "exclusive",
    execute: async request => {
      const { ref } = writer!.retainOversizeInput("A full shell capture", whole, MAX_FULL_CAPTURE_BYTES, { subject: "tool/full-capture", callId: request.callId });
      kept = { callId: request.callId, locator: ref.locator, committedDuringCall: commitments(handle!.readEvents()) };
      return { outcome: "OK", content: "kept", exitCode: 0, timedOut: false, denied: false };
    }
  };
  const outcome = await runComposedTurn({ workspace: dir, agentId: "default", sessionId: `retention-${randomUUID()}`, prompt: "keep it",
    route: { providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL, params: { max_tokens: 32, stream: true } },
    routes: [stubProviderRoute()], transport: stubProviderTransport(), tools,
    bindToolSession: selected => { writer = selected; }, onReady: ready => { handle = ready; },
    credentials: { homeDir: join(dir, "empty-home"), env: {}, watch: false, projectDir: null, workspace: null }, keepOpen: false });

  expect(kept?.locator).toMatch(/^amc-spill:v2:/);
  const commitment = { subject: "tool/full-capture", callId: kept!.callId, spilled: { locator: kept!.locator, bytes: whole.length, contentSha256: sha256Hex(whole) } };
  // The commitment is in the session's stored rows while the call is still running, before any result names it.
  expect(kept!.committedDuringCall).toMatchObject([commitment]);
  const events = readNativeSessionEvents(dir, outcome.sessionId);
  expect(commitments(events)).toMatchObject([commitment]);
  const read = readSessionSpillObject({ workspace: dir, events, locator: kept!.locator!, maxBytes: whole.length });
  try { expect(read.bytes.equals(whole)).toBe(true); } finally { read.bytes.fill(0); }
}, 120_000);
