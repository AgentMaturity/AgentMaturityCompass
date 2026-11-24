import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerSessionCommands } from "../src/cli-session-commands.js";
import { registerLateStageCliCommands } from "../src/cli-late-stage-commands.js";
import { setMode } from "../src/mode/mode.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

const cwd = process.cwd();
const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const originalExitCode = process.exitCode;
let workspace: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "amc-session-orphan-cli-"));
  process.chdir(workspace);
  vi.stubEnv("AMC_HOME", join(workspace, "home"));
  vi.stubEnv("HOME", workspace);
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
});

async function invoke(program: Command, args: string[]): Promise<{ stdout: string; stderr: string; exit: string | number | undefined }> {
  const stdout = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await program.parseAsync(args, { from: "user" });
  return { stdout: stdout.mock.calls.flat().join("\n"), stderr: stderr.mock.calls.flat().join("\n"), exit: process.exitCode ?? undefined };
}

function verify(...args: string[]) {
  const program = new Command().exitOverride();
  registerSessionCommands(program);
  return invoke(program, ["session", "verify", ...args]);
}

function listJson() {
  const program = new Command().exitOverride();
  registerLateStageCliCommands({ program, activeAgent: () => undefined, demo: program.command("demo"),
    dashboard: program.command("dashboard"), watch: program.command("watch"), monitor: program.command("monitor"),
    integrations: program.command("integrations"), openExternalUrl: () => false });
  return invoke(program, ["sessions", "list", "--json"]);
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
  const result = await listJson();
  expect(JSON.parse(result.stdout)).toEqual([]);
});

it("shows a start-only orphan in the JSON sessions list", async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "test-fixture");
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  const store = openSessionEventStore(workspace, "sqlite");
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() - 120_000);
  try {
    store.startSession({ sessionId: "start-without-rows", runtime: "amc", binaryPath: "default", binarySha256: "0".repeat(64) });
  } finally {
    clock.mockRestore();
    store.close();
  }
  const result = await listJson();
  expect(JSON.parse(result.stdout)).toEqual([
    expect.objectContaining({ sessionId: "start-without-rows", unreadable: expect.objectContaining({ reason: expect.any(String) }) })
  ]);
});
