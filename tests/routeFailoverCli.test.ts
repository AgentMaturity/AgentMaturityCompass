/**
 * HP-09 and HP-10 on the CLI surfaces, in process: `amc session show` describes the signed route rows in words (text and
 * JSON), the live notification renders as a line and as a stream event, `--effort` is an option of run and chat, and
 * compaction re-reads its window after a move.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { renderNotification } from "../src/cli-agent-options.js";
import { notificationEvent } from "../src/cli/agentLoopOutputOptions.js";
import { initWorkspace } from "../src/workspace.js";
import { SessionService } from "../src/session/sessionService.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { lockVault } from "../src/vault/vault.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AutoCompactor } from "../src/agent/compaction/autoCompact.js";

let workspace: string, writer: SessionService;
const oldExitCode = process.exitCode;
const route = (providerId: string) => ({ providerId, model: "m" });
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-hp09-cli");
  for (const name of ["AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(name, undefined);
  workspace = mkdtempSync(join(tmpdir(), "amc-hp09-cli-"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  writer = new SessionService(workspace, openSessionEventStore(workspace, "jsonl"));
  writer.open({ sessionId: "hp09-cli-session", agentId: "default", harnessVersion: "fixture", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
  writer.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "NATIVE_ROUTE_PLAN", version: 1, primary: route("first"), fallbacks: [route("second")], startsOn: route("first") } });
  writer.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: "NATIVE_ROUTE_FAILOVER", version: 1, decision: "switch",
    from: route("first"), to: route("second"), failureClass: "unavailable", failureEventId: "f", headerEventId: "h" } });
});
afterEach(() => {
  writer.disposeWithoutClosing(); lockVault(workspace); vi.restoreAllMocks(); vi.unstubAllEnvs();
  process.exitCode = oldExitCode; rmSync(workspace, { recursive: true, force: true });
});
async function show(args: string[]) {
  const program = new Command().exitOverride().configureOutput({ writeOut: () => {}, writeErr: () => {} });
  registerSessionCommands(program);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process, "cwd").mockReturnValue(workspace);
  await program.parseAsync(["node", "amc", "session", "show", writer.sessionId, ...args]);
  return log.mock.calls.map(call => String(call[0])).join("\n");
}

describe("amc session show", () => {
  test("says which list the session declared and where it moved, in words", async () => {
    const text = await show([]);
    expect(text).toContain("Model route first/m; signed fallback routes, in order: second/m.");
    expect(text).toContain("The model route first/m did not take the request: it answered that it is unavailable or overloaded (503 or 529). AMC moved this session to the next signed fallback route, second/m");
  });
  test("carries the same sentences in --json", async () => {
    const json = JSON.parse(await show(["--json"])) as { routeFailovers: string[] };
    expect(json.routeFailovers).toHaveLength(2);
    expect(json.routeFailovers[1]).toContain("AMC moved this session to the next signed fallback route, second/m");
  });
});

describe("live output", () => {
  test("a move is one escaped line and one named stream event", () => {
    const words = "The fallback route x/\u001b[31mm was not used.";
    expect(renderNotification({ kind: "route-failover", turn: 2, step: 3, words })).toContain("step 2.3 The fallback route x/");
    expect(renderNotification({ kind: "route-failover", turn: 2, step: 3, words })).not.toContain("\u001b[31m");
    expect(notificationEvent({ kind: "route-failover", turn: 2, step: 3, words })).toEqual({ type: "route_failover", turn: 2, step: 3, words });
  });
  test("--effort is an option of agent-loop run and chat", async () => {
    const { registerAgentCommands } = await import("../src/cli-agent-commands.js");
    const program = new Command();
    registerAgentCommands(program);
    const agentLoop = program.commands.find(command => command.name() === "agent-loop")!;
    for (const name of ["run", "chat"]) {
      expect(agentLoop.commands.find(command => command.name() === name)!.options.map(option => option.long)).toContain("--effort");
    }
  });
});

describe("compaction after a move", () => {
  test("measures against the new route's window", () => {
    const compactor = new AutoCompactor({ contextWindowTokens: 200_000 } as never, {} as never);
    compactor.retarget(32_000);
    expect((compactor as unknown as { config: { contextWindowTokens: number } }).config.contextWindowTokens).toBe(32_000);
  });
});
