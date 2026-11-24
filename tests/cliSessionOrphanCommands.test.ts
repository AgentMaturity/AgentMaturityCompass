import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { registerLateStageCliCommands } from "../src/cli-late-stage-commands.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { verifySessionExport } from "../src/evidence/sessionExport.js";
import { setMode } from "../src/mode/mode.js";
import * as correlators from "../src/observability/sessionCorrelator.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { SessionService } from "../src/session/sessionService.js";
import { sha256Hex } from "../src/utils/hash.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const cwd = process.cwd();
const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const originalExitCode = process.exitCode;
let workspace: string;
let testHome: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "amc-session-orphan-cli-"));
  testHome = mkdtempSync(join(tmpdir(), "amc-session-orphan-cli-home-"));
  process.chdir(workspace);
  vi.stubEnv("AMC_HOME", join(testHome, "amc"));
  vi.stubEnv("HOME", testHome);
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", undefined);
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, "");
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
});

afterEach(() => {
  process.chdir(cwd);
  lockVault(workspace);
  if (tty) Object.defineProperty(process.stdin, "isTTY", tty);
  else Reflect.deleteProperty(process.stdin, "isTTY");
  process.exitCode = originalExitCode;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
  rmSync(testHome, { recursive: true, force: true });
});

async function invoke(program: Command, args: string[]): Promise<{ stdout: string; stderr: string; exit: string | number | undefined }> {
  const stdout = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const exit = process.exitCode;
  process.exitCode = 0;
  try {
    await program.parseAsync(args, { from: "user" });
    return { stdout: stdout.mock.calls.flat().join("\n"), stderr: stderr.mock.calls.flat().join("\n"), exit: process.exitCode };
  } finally { stdout.mockRestore(); stderr.mockRestore(); process.exitCode = exit; }
}

function session(...args: string[]) {
  const program = new Command().exitOverride();
  registerSessionCommands(program);
  return invoke(program, ["session", ...args]);
}

function verify(...args: string[]) { return session("verify", ...args); }

function list(...args: string[]) {
  const program = new Command().exitOverride();
  registerLateStageCliCommands({ program, activeAgent: () => undefined, demo: program.command("demo"),
    dashboard: program.command("dashboard"), watch: program.command("watch"), monitor: program.command("monitor"),
    integrations: program.command("integrations"), openExternalUrl: () => false });
  return invoke(program, ["sessions", "list", ...args]);
}

it("refuses a repair request that combines two actions before accessing evidence", async () => {
  const result = await verify("--orphans", "--quarantine", "one");
  expect(result.exit).toBe(1);
  expect(result.stderr).toMatch(/choose one of --orphans, --quarantine, or --unquarantine/i);
  expect(result.stdout).toBe("");
});

it.each(["--quarantine", "--unquarantine"])("%s refuses an agent marker even at a terminal", async flag => {
  vi.stubEnv("CLAUDECODE", "1");
  const result = await verify(flag, "one");
  expect(result.exit).toBe(1);
  expect(result.stderr).toContain("agent marker CLAUDECODE");
  expect(result.stdout).toBe("");
});

it("refuses agent mode without any agent marker", async () => {
  setMode(workspace, "agent");
  const result = await verify("--quarantine", "one");
  expect(result.exit).toBe(1);
  expect(result.stderr).toContain("this workspace is in agent mode");
});

it("refuses quarantine without a terminal", async () => {
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: false });
  const result = await verify("--quarantine", "one");
  expect(result.exit).toBe(1);
  expect(result.stderr).toContain("stdin is not a terminal");
});

it("keeps the observability-only JSON list usable outside a workspace", async () => {
  const result = await list("--json");
  expect(JSON.parse(result.stdout)).toEqual([]);
});

function init(backend: "sqlite" | "jsonl") {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "test-fixture");
  vi.stubEnv("AMC_SESSION_STORE", backend);
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
}

function recordOnly() {
  const store = openSessionEventStore(workspace, "sqlite");
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() - 120_000);
  try {
    store.startSession({ sessionId: "start-without-rows", runtime: "amc", binaryPath: "default", binarySha256: "0".repeat(64) });
  } finally {
    clock.mockRestore();
    store.close();
  }
}

it("keeps the sessions list JSON observability shape and lists orphans on their dedicated surfaces", async () => {
  init("sqlite");
  recordOnly();
  const correlator = new correlators.SessionCorrelator({ workspace, agentId: "default" });
  correlator.ingestTrace({ traceId: "observed-trace", sessionId: "observed-session", status: "ok", spans: [],
    startTimeMs: 1000, endTimeMs: 1500, durationMs: 500, totalTokens: 1, totalCostUsd: 0, modelBreakdown: {},
    errorCount: 0, toolCallCount: 0, llmCallCount: 1 });
  vi.spyOn(correlators, "createSessionCorrelator").mockReturnValueOnce(correlator);
  expect(JSON.parse((await list("--json")).stdout)).toEqual(correlator.listSessions());
  expect((await list()).stdout).toContain("start-without-rows");
  const orphans = await verify("--orphans", "--json");
  expect(JSON.parse(orphans.stdout)).toMatchObject({ findings: [{ sessionId: "start-without-rows", reasonCode: "empty-start" }] });
});

it.each(["text", "json"] as const)("explains the missing lifecycle record limit in the %s confirmation", async format => {
  init("sqlite");
  const store = openSessionEventStore(workspace, "sqlite");
  try { store.appendSessionEvent({ sessionId: "rows-without-start", runtime: "unknown", eventType: "audit", meta: {} }); }
  finally { store.close(); }
  const result = await verify("--quarantine", "rows-without-start", ...(format === "json" ? ["--json"] : []));
  expect(result.exit, result.stderr).toBe(0);
  const confirmation = format === "json" ? JSON.parse(result.stdout).acknowledgment : result.stdout;
  expect(confirmation).toMatch(/lost.*removed.*damaged before removal/i);
});

function sealed(id: string) {
  const writer = new SessionService(workspace);
  try {
    writer.open({ sessionId: id, agentId: "default", harnessVersion: "test", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
    return writer.close({ reason: "completed" }).eventId;
  } finally { writer.disposeWithoutClosing(); }
}

function damageSignature(backend: "sqlite" | "jsonl", id: string) {
  if (backend === "sqlite") {
    const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
    try {
      db.exec("DROP TRIGGER protect_evidence_immutable");
      expect(db.prepare("UPDATE evidence_events SET writer_sig = ? WHERE id = ?").run("invalid-fixture-signature", id).changes).toBe(1);
    } finally { db.close(); }
  } else {
    const file = join(workspace, ".amc", "jsonl", "events.jsonl");
    writeFileSync(file, readFileSync(file, "utf8").split("\n").map(line => {
      if (!line) return line;
      const row = JSON.parse(line) as { id: string };
      return row.id === id ? JSON.stringify({ ...row, writer_sig: "invalid-fixture-signature" }) : line;
    }).join("\n"));
  }
}

it.each(["sqlite", "jsonl"] as const)("keeps sealed bundle verification scoped to its selected session on %s", async backend => {
  init(backend);
  sealed("target");
  damageSignature(backend, sealed("unrelated"));
  const out = join(workspace, "session.json");
  const exported = await session("export", "target", "--out", out, "--json");
  expect(exported.exit, exported.stderr).toBe(0);
  const bundle: unknown = JSON.parse(readFileSync(out, "utf8"));
  const expectedMonitorFingerprint = sha256Hex(getPublicKeyPem(workspace, "monitor"));
  expect(verifySessionExport({ bundle, expectedMonitorFingerprint })).toMatchObject({ ok: true, sessionId: "target" });
  const rejected = await session("export", "unrelated", "--out", out, "--json");
  expect(rejected.exit, rejected.stderr).toBe(1);
  expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(bundle);
});
