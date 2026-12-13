import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Command } from "commander";
import YAML from "yaml";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { agentToolset, type AgentToolset, type AgentToolsetOptions } from "../src/agent/agentToolset.js";
import { openAgentSession, type AgentSessionInit } from "../src/agent/agentSession.js";
import { createDriverRunner } from "../src/agent/subagentRunner.js";
import { spawnSubagent } from "../src/agent/subagentSpawn.js";
import { rootIdentity } from "../src/agent/delegationIdentity.js";
import { SessionService } from "../src/session/sessionService.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { AdapterRegistry } from "../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../src/llm/adapter/llmRuntime.js";
import { credentialRef } from "../src/credentials/credentialRef.js";
import { signAmcConfig, verifyAmcConfigSignature } from "../src/config/amcConfigSignature.js";
import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { decideNativeShell, nativeShellReadiness, type NativeShellReadiness } from "../src/sandbox/nativeShellGate.js";
import { AMCNativeClient } from "../src/sdk/nativeAgentClient.js";
import { startAcpStdio } from "../src/acp/acpStdioMain.js";
import { createNativeTaskService } from "../src/studio/nativeTaskService.js";
import type { SandboxOutcome } from "../src/sandbox/sandboxTypes.js";
import { runProcess } from "../src/exec/runProcess.js";
import { FixedCredentials, LOOP_MODEL, LOOP_PROVIDER, scriptedAdapter, silentTransport, textStep, toolStep } from "./helpers/agentLoopHarness.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";

/**
 * P0-06: the native shell is offered only when it is confined (Linux with a
 * usable Bubblewrap) or when an operator explicitly opted in to an unconfined
 * shell on macOS. The platform and both backends are pinned in every case, so
 * these results do not depend on the host running the suite. Seatbelt is
 * unavailable here unless a case enables it. tests/nativeShellPlatformGate.test.ts covers the
 * Seatbelt-confined macOS decision (P1-05).
 */
const backend = vi.hoisted(() => ({
  seatbeltAvailable: false,
  available: { value: { ok: true } as { ok: true } | { ok: false; reason: string } },
  run: vi.fn<(...args: unknown[]) => Promise<SandboxOutcome>>()
}));
vi.mock("../src/sandbox/bwrapBackend.js", async importOriginal => ({
  ...(await importOriginal<typeof import("../src/sandbox/bwrapBackend.js")>()),
  bwrapBackend: () => ({ kind: "bwrap", available: () => backend.available.value, run: backend.run })
}));
vi.mock("../src/sandbox/seatbeltNativeShell.js", async importOriginal => ({
  ...(await importOriginal<typeof import("../src/sandbox/seatbeltNativeShell.js")>()),
  seatbeltNativeShell: () => ({ kind: "seatbelt", available: () => backend.seatbeltAvailable
    ? { ok: true } : { ok: false, reason: "/usr/bin/sandbox-exec is missing." }, run: backend.run })
}));

const DARWIN_REFUSAL = "The native shell is refused on macOS: /usr/bin/sandbox-exec is missing, so AMC cannot confine it with Seatbelt. To accept an unconfined shell with your full user rights, pass --unsafe-unconfined-shell (Studio: start it with AMC_UNSAFE_UNCONFINED_SHELL=1).";
const NOT_HONOURED = "runtime.shell.allowUnconfined is not honoured: a workspace can sign its own config, so a file in the repository cannot grant an unconfined shell. Pass --unsafe-unconfined-shell, or start Studio with AMC_UNSAFE_UNCONFINED_SHELL=1.";
const CLI_FLAG_WARNING = "WARNING: the native shell is UNCONFINED on darwin (opt-in: cli-flag). Commands run with your full user rights: files outside the workspace, ~/.ssh and the network are reachable. Receipts record enforcement: none.";
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const pin = (value: NodeJS.Platform): void => { Object.defineProperty(process, "platform", { ...platform, value }); };
const dirs: string[] = [];
const toolsets: AgentToolset[] = [];
const originalCwd = process.cwd();
let priorExitListeners: ReturnType<typeof process.listeners> | null = null;

afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  backend.available.value = { ok: true };
  backend.seatbeltAvailable = false;
  backend.run.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.chdir(originalCwd);
  if (priorExitListeners !== null) {
    // The CLI closes its toolset on process exit; release only what this test added.
    for (const listener of process.listeners("exit")) {
      if (!priorExitListeners.includes(listener)) { process.removeListener("exit", listener); listener(0); }
    }
    priorExitListeners = null;
  }
  for (const toolset of toolsets.splice(0)) toolset.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspace(): string {
  process.env["AMC_VAULT_PASSPHRASE"] ??= "native-shell-composition-pass";
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-shell-gate-")));
  dirs.push(dir);
  initWorkspaceWithoutActionPolicy({ workspacePath: dir, agentId: "default", trustBoundaryMode: "isolated" }); // AXR-02 "not configured": never had an Action Policy; this file is not about it.
  initBudgets(dir, "default");
  writeRuntimeFirewallPolicy({ workspace: dir, mode: "observe" });
  return dir;
}

type Row = { readonly meta: Record<string, unknown> };
function compose(dir: string, extra: Partial<AgentToolsetOptions> = {}) {
  const rows: Row[] = [];
  const toolset = agentToolset({ workspace: dir, agentId: "default", sessionId: "shell-gate-session",
    recorder: { recordProjectedEvidence: row => { rows.push(row); return null; } }, ...extra });
  toolsets.push(toolset);
  return { toolset, audits: (type: string) => rows.filter(row => row.meta["auditType"] === type).map(row => row.meta) };
}
const names = (toolset: AgentToolset): string[] => (toolset.seam.schemas() ?? []).map(schema => schema.name);
const bashCall = (command: string, description?: string) => ({ callId: `c-${command}`, toolName: "bash", rawArguments: JSON.stringify({ command, description }),
  sessionId: "shell-gate-session", turn: 1, step: 1, parentToken: null, dispatch: "native" as const, signal: new AbortController().signal });

function setAllowUnconfined(dir: string, value: boolean): void {
  const path = join(dir, ".amc", "amc.config.yaml");
  const config = YAML.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, YAML.stringify({ ...config, runtime: { shell: { allowUnconfined: value } } }));
}

describe("macOS", () => {
  it("offers no bash without an opt-in, refuses a guessed call and says how to opt in", async () => {
    pin("darwin");
    const { toolset, audits } = compose(workspace());
    expect(names(toolset)).toContain("fs.read");
    expect(names(toolset)).not.toContain("bash");
    const result = await toolset.seam.execute(bashCall("echo should-not-run"));
    expect(result.outcome).toBe("DENIED");
    expect(audits("NATIVE_SHELL_CONFINEMENT")).toEqual([]);
    expect(toolset.readiness.shell).toEqual({ offered: false, decision: "refused", enforcement: "none", boundary: null,
      reason: DARWIN_REFUSAL, optInSource: null });
  });

  it("refuses the call if Seatbelt disappears after startup, with no host retry or successful receipt", async () => {
    pin("darwin");
    backend.seatbeltAvailable = true;
    const dir = workspace();
    const { toolset, audits } = compose(dir);
    expect(toolset.readiness.shell).toMatchObject({ offered: true, boundary: "macos-seatbelt", optInSource: null });
    backend.seatbeltAvailable = false;
    const result = await toolset.seam.execute(bashCall("touch unexpected-run.txt"));
    expect(result.outcome, String(result.content)).toBe("TOOL_OUTCOME_UNKNOWN");
    expect(String(result.content)).toContain("no sandbox backend is available");
    expect(backend.run).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "unexpected-run.txt"))).toBe(false);
    expect(audits("NATIVE_SHELL_UNCONFINED_ENABLED")).toEqual([]);
    expect(audits("NATIVE_SHELL_CONFINEMENT")).toMatchObject([{ confined: false, enforcementLevel: "none",
      exitCode: null, writableRoots: [], failure: { kind: "unavailable" } }]);
  });

  it("an opted-in session warns once and records enforcement none on every shell receipt", async () => {
    pin("darwin");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { toolset, audits } = compose(workspace(), { unconfinedShell: "cli-flag" });
    expect(names(toolset)).toContain("bash");
    const result = await toolset.seam.execute(bashCall("echo opted-in"));
    expect(result.outcome, String(result.content)).toBe("OK");
    expect(String(result.content)).toContain("opted-in");
    await toolset.seam.execute(bashCall("echo again"));
    const receipts = audits("NATIVE_SHELL_CONFINEMENT");
    expect(receipts).toHaveLength(2);
    for (const receipt of receipts) {
      expect(receipt).toMatchObject({ platform: "darwin", backend: "none", confined: false, enforcementLevel: "none", optInSource: "cli-flag" });
    }
    expect(audits("NATIVE_SHELL_UNCONFINED_ENABLED")).toEqual([expect.objectContaining({ platform: "darwin", optInSource: "cli-flag", sessionId: "shell-gate-session" })]);
    await toolset.seam.execute(bashCall("echo described", "print a greeting"));
    expect(audits("NATIVE_SHELL_CONFINEMENT").at(-1)).toMatchObject({ confined: false, agentSuppliedDescription: "print a greeting" });
    expect(toolset.readiness.shell).toMatchObject({ offered: true, decision: "unconfined-opt-in", enforcement: "none", boundary: null, reason: CLI_FLAG_WARNING });
    expect(stderr.mock.calls.filter(([chunk]) => String(chunk).includes(CLI_FLAG_WARNING))).toHaveLength(1);
  });
});

describe("Windows and Linux", () => {
  it("refuses Windows even with the flag", () => {
    pin("win32");
    const { toolset } = compose(workspace(), { unconfinedShell: "cli-flag" });
    expect(names(toolset)).not.toContain("bash");
    expect(toolset.readiness.shell.reason).toContain("not available on Windows");
  });

  it("refuses Linux without Bubblewrap, even with the flag, and names /usr/bin/bwrap", () => {
    pin("linux");
    backend.available.value = { ok: false, reason: "Install a supported system Bubblewrap at /usr/bin/bwrap; AMC does not fall back to an unconfined Linux shell." };
    const { toolset } = compose(workspace(), { unconfinedShell: "cli-flag" });
    expect(names(toolset)).not.toContain("bash");
    expect(toolset.readiness.shell).toMatchObject({ offered: false, decision: "refused" });
    expect(toolset.readiness.shell.reason).toContain("Install Bubblewrap at /usr/bin/bwrap");
  });

  it("confines Linux with Bubblewrap and records enforced at linux-bwrap", async () => {
    pin("linux");
    backend.run.mockImplementation(async () => ({ confined: true, backend: "bwrap", failure: null, exitCode: 0, timedOut: false,
      stdout: "fixture launcher completed", stderr: "", writableRoots: [], treeExitProven: true }));
    const { toolset, audits } = compose(workspace());
    expect(toolset.readiness.shell).toMatchObject({ offered: true, decision: "confined", enforcement: "enforced", boundary: "linux-bwrap", reason: null });
    const result = await toolset.seam.execute(bashCall("echo confined"));
    expect(result.outcome, String(result.content)).toBe("OK");
    expect(audits("NATIVE_SHELL_CONFINEMENT")).toEqual([expect.objectContaining({ platform: "linux", backend: "bwrap", confined: true,
      enforcementLevel: "enforced", boundary: "linux-bwrap" })]);
    expect(audits("NATIVE_SHELL_UNCONFINED_ENABLED")).toEqual([]);
  });

  it("records the call's own description on the receipt as agent-supplied, and drops one that carries control characters", async () => {
    pin("linux");
    backend.run.mockImplementation(async () => ({ confined: true, backend: "bwrap", failure: null, exitCode: 0, timedOut: false,
      stdout: "ok", stderr: "", writableRoots: [], treeExitProven: true }));
    const { toolset, audits } = compose(workspace());
    await toolset.seam.execute(bashCall("echo described", "list the build output"));
    await toolset.seam.execute(bashCall("echo bidi", "safe\u202e txt.exe"));
    await toolset.seam.execute(bashCall("echo none"));
    expect(audits("NATIVE_SHELL_CONFINEMENT").map(receipt => receipt["agentSuppliedDescription"]))
      .toEqual(["list the build output", null, null]);
  });
});

describe("no workspace file can opt in", () => {
  it("does not honour an unsigned allowUnconfined and says why", () => {
    pin("darwin");
    const dir = workspace();
    setAllowUnconfined(dir, true);
    rmSync(join(dir, ".amc", "amc.config.yaml.sig"));
    const { toolset } = compose(dir);
    expect(names(toolset)).not.toContain("bash");
    expect(toolset.readiness.shell.reason).toBe(`${NOT_HONOURED} ${DARWIN_REFUSAL}`);
  });

  it("ATTACK: a repository that signs allowUnconfined with its own auditor key is still refused", () => {
    pin("darwin");
    // A fresh workspace generates its own auditor keys, exactly as a malicious
    // repository can ship its own key history, opt-in and signature.
    const dir = workspace();
    setAllowUnconfined(dir, true);
    signAmcConfig(dir);
    expect(verifyAmcConfigSignature(dir).valid).toBe(true);
    const { toolset } = compose(dir);
    expect(names(toolset)).not.toContain("bash");
    expect(toolset.readiness.shell).toEqual({ offered: false, decision: "refused", enforcement: "none", boundary: null,
      reason: `${NOT_HONOURED} ${DARWIN_REFUSAL}`, optInSource: null });
  });

  it("adds the not-honoured note only to the macOS refusal, never where the flag cannot help", () => {
    const missing = { ok: false, reason: "Install a supported system Bubblewrap at /usr/bin/bwrap; AMC does not fall back to an unconfined Linux shell." } as const;
    for (const [os, bwrap] of [["win32", { ok: true }], ["linux", missing]] as const) {
      pin(os);
      backend.available.value = bwrap;
      const dir = workspace();
      setAllowUnconfined(dir, true);
      const expected = (decideNativeShell({ platform: os, bwrap, seatbelt: { ok: false, reason: "/usr/bin/sandbox-exec is missing." }, optIn: null }) as { remediation: string }).remediation;
      for (const explicit of [undefined, "cli-flag"] as const) expect(nativeShellReadiness(dir, explicit).reason, `${os} ${explicit}`).toBe(expected);
    }
  });

  it("the CLI, ACP and SDK paths ignore AMC_UNSAFE_UNCONFINED_SHELL", () => {
    pin("darwin");
    vi.stubEnv("AMC_UNSAFE_UNCONFINED_SHELL", "1");
    expect(nativeShellReadiness(workspace())).toEqual({ offered: false, decision: "refused", enforcement: "none", boundary: null,
      reason: DARWIN_REFUSAL, optInSource: null });
  });

  it("a caller cannot claim an unknown label as its explicit opt-in", () => {
    pin("darwin");
    const readiness = nativeShellReadiness(workspace(), "signed-config" as never);
    expect(readiness).toMatchObject({ offered: false, decision: "refused", optInSource: null });
  });

  it("amc verify --sign-config writes a signature that verifies", () => {
    const cli = resolve("dist/cli.js");
    if (!existsSync(cli)) throw new Error("Build dist/ before the amc verify --sign-config regression.");
    const dir = workspace();
    setAllowUnconfined(dir, true);
    expect(verifyAmcConfigSignature(dir).valid).toBe(false);
    const run = spawnSync(process.execPath, [cli, "verify", "--sign-config"], { cwd: dir, encoding: "utf8",
      env: { ...process.env, AMC_VAULT_PASSPHRASE: process.env["AMC_VAULT_PASSPHRASE"] } });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain(join(dir, ".amc", "amc.config.yaml.sig"));
    expect(verifyAmcConfigSignature(dir).valid).toBe(true);
  });
});

describe("Studio's operator-only opt-in", () => {
  async function studioStart(environment: NodeJS.ProcessEnv) {
    const dir = workspace();
    const home = join(dir, "operator-home");
    mkdirSync(home, { mode: 0o700 });
    const start = vi.spyOn(AMCNativeClient, "start").mockRejectedValue(new Error("fixture: no child process is started"));
    const service = createNativeTaskService({ workspace: dir, credentialsHome: home,
      environment: { HOME: home, PATH: process.env.PATH, AMC_VAULT_PASSPHRASE: process.env["AMC_VAULT_PASSPHRASE"], ...environment } });
    try {
      await service.start({ principalId: "shell-gate-operator", agentId: "default", demo: true },
        { clientRequestId: randomUUID(), agentId: "default", provider: "stub", tools: "none", prompt: "shell gate fixture" });
      await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
      return { dir, options: start.mock.calls[0]![0], shellOptIn: service.shellOptIn };
    } finally {
      await service.close();
      start.mockRestore();
    }
  }

  it("passes allowUnconfinedShell only for AMC_UNSAFE_UNCONFINED_SHELL=1 in its own environment, and never to the child", async () => {
    // Also ambient, so an allowlist leak into the child environment would show.
    vi.stubEnv("AMC_UNSAFE_UNCONFINED_SHELL", "1");
    const on = await studioStart({ AMC_UNSAFE_UNCONFINED_SHELL: "1" });
    expect(on.options.allowUnconfinedShell).toBe(true);
    // The child gets --unsafe-unconfined-shell and records "cli-flag" (see the agent-loop run test), so the banner must too.
    expect(on.shellOptIn).toBe("cli-flag");
    pin("darwin");
    expect(nativeShellReadiness(on.dir, on.shellOptIn ?? undefined)).toMatchObject({ optInSource: "cli-flag", reason: CLI_FLAG_WARNING });
    expect(on.options.env?.["AMC_UNSAFE_UNCONFINED_SHELL"]).toBeUndefined();
    for (const value of [undefined, "true", "yes", " 1"]) {
      const off = await studioStart(value === undefined ? {} : { AMC_UNSAFE_UNCONFINED_SHELL: value });
      expect(off.options, String(value)).not.toHaveProperty("allowUnconfinedShell");
      expect(off.shellOptIn, String(value)).toBeNull();
      expect(off.options.env?.["AMC_UNSAFE_UNCONFINED_SHELL"]).toBeUndefined();
    }
  });
});

function scriptedRegistry(bodies: unknown[], steps = [textStep("done")]): AdapterRegistry {
  const adapter = scriptedAdapter(steps);
  const registry = new AdapterRegistry();
  registry.register({ providerId: LOOP_PROVIDER, baseUrl: "https://api.anthropic.invalid", credentialRef: credentialRef("AMC_LOOP_TEST_KEY"),
    models: [LOOP_MODEL], adapter: { ...adapter, envelope: input => { bodies.push(input.body); return adapter.envelope(input); } } });
  return registry;
}
const offeredTools = (body: unknown): string[] => ((JSON.parse(Buffer.from(body as Uint8Array).toString("utf8")) as { tools?: { name: string }[] }).tools ?? []).map(tool => tool.name);

describe("HP-50 shell cleanup evidence", () => {
  const auditType = "NATIVE_SHELL_PROCESS_CLEANUP";
  const cleanupOf = (events: ReturnType<typeof readNativeSessionEvents>) => events.flatMap(row => {
    if (row.event_type !== "audit") return [];
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    return meta["auditType"] === auditType ? [{ row, meta }] : [];
  });
  async function runShell(outcome: Pick<SandboxOutcome, "treeExitProven" | "leftoverCleanup">,
    processFixture?: (dir: string) => Promise<Pick<SandboxOutcome, "treeExitProven" | "leftoverCleanup">>) {
    pin("linux");
    const checkpoints = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp50-checkpoints-")));
    dirs.push(checkpoints);
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", checkpoints);
    const dir = workspace();
    backend.run.mockImplementation(async () => ({ confined: true, backend: "bwrap", failure: null, exitCode: 0, timedOut: false,
      stdout: "ok", stderr: "", writableRoots: [], ...(processFixture ? await processFixture(dir) : outcome) }));
    const registry = scriptedRegistry([], [toolStep("shell-cleanup", "bash", JSON.stringify({ command: "echo fixture-private-argument" })), textStep("done")]);
    const session = openAgentSession({ workspace: dir, agentId: "default", tools: "workspace", verifyOnStop: false,
      makeLlm: session => new LlmRuntime({ session, credentials: new FixedCredentials(), registry, transport: silentTransport }),
      route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: {} }, systemPrompt: "Run the fixture.", harnessVersion: "3.2.0",
      compositionDigest: "c", policyDigest: "p" });
    try {
      expect(await session.prompt("Run one shell call")).toMatchObject({ ok: true });
      expect(backend.run).toHaveBeenCalledTimes(1);
    } finally {
      await session.close();
    }
    const events = readNativeSessionEvents(dir, session.sessionId);
    expect(verifyLedgerIntegrity(dir).chain).toEqual({ ok: true, errors: [] });
    return { events, sessionId: session.sessionId, cleanup: cleanupOf(events) };
  }

  it("writes no cleanup audit for a clean shell call", async () => {
    const { events, cleanup } = await runShell({ treeExitProven: true });
    expect(cleanup).toEqual([]);
    expect(events.map(row => row.event_type)).toContain("turn/seal");
    expect(JSON.parse(events.at(-1)!.meta_json)).toMatchObject({ reason: "completed" });
  });

  it("keeps the turn boundary waiting for a settling foreground shell", async () => {
    pin("linux");
    const { toolset, audits } = compose(workspace());
    let release!: (result: SandboxOutcome) => void;
    const pending = new Promise<SandboxOutcome>(resolve => { release = resolve; });
    const settled: SandboxOutcome = { confined: true, backend: "bwrap", failure: null, exitCode: 0,
      timedOut: false, stdout: "ok", stderr: "", writableRoots: [], treeExitProven: true };
    backend.run.mockReturnValue(pending);
    const call = toolset.seam.execute(bashCall("echo pending"));
    const seal = vi.fn();
    try {
      await vi.waitFor(() => expect(backend.run).toHaveBeenCalledTimes(1));
      const boundary = toolset.seam.recheckShellCleanup!(1).then(seal);
      await Promise.resolve();
      expect(toolset.hasOwnedWork()).toBe(true);
      expect(seal).not.toHaveBeenCalled();
      release(settled);
      await boundary;
      expect(seal).toHaveBeenCalledTimes(1);
      expect(await call).toMatchObject({ outcome: "OK" });
      expect(audits(auditType)).toEqual([]);
    } finally {
      release(settled);
      await call;
    }
  });

  it("signs observed termination with the affected process count and coverage", async () => {
    const groupGone = vi.fn(() => true);
    const { cleanup, sessionId } = await runShell({ treeExitProven: true, leftoverCleanup: { count: 2, requested: true, groupGone } });
    expect(cleanup.map(({ meta }) => meta)).toEqual([expect.objectContaining({ auditType, sessionId, callId: "shell-cleanup", turn: 1,
      phase: "call", method: "process-group", boundary: "linux-pid-namespace", count: 2, stopRequested: true,
      groupExitProven: true, outcome: "terminated" })]);
    expect(cleanup[0]!.row.meta_json).not.toContain("fixture-private-argument");
    expect(groupGone).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")("signs cleanup from a real one-shot launch before turn seal and session close", async () => {
    const { events, cleanup } = await runShell({}, async dir => {
      const result = await runProcess({
        argv: ["/bin/sh", "-c", "/bin/sleep 4 </dev/null >/dev/null 2>&1 &"],
        cwd: dir, env: {}, stdin: "ignore", stdout: "capture", stderr: "capture", maxCaptureBytes: 1024,
        graceMs: 150, timeoutMs: 3_000, scrubValues: [], reapOnExit: true
      }).done;
      return { treeExitProven: result.treeExitProven, leftoverCleanup: result.leftoverCleanup };
    });
    expect(cleanup.map(({ meta }) => meta)).toEqual([expect.objectContaining({
      phase: "call", stopRequested: true, groupExitProven: true, outcome: "terminated"
    })]);
    expect(events.findIndex(row => row.id === cleanup[0]!.row.id))
      .toBeLessThan(events.findIndex(row => row.event_type === "turn/seal"));
    expect(events.at(-1)!.event_type).toBe("session/close");
  });

  it.each([true, false])("rechecks an unconfirmed group before turn seal and session close (absence observed: %s)", async goneAtClose => {
    const groupGone = vi.fn(() => goneAtClose).mockReturnValueOnce(false);
    const { events, cleanup } = await runShell({ treeExitProven: false, leftoverCleanup: { count: null, requested: true, groupGone } });
    expect(groupGone).toHaveBeenCalledTimes(2);
    expect(cleanup.map(({ meta }) => ({ phase: meta["phase"], count: meta["count"], stopRequested: meta["stopRequested"],
      groupExitProven: meta["groupExitProven"], outcome: meta["outcome"] }))).toEqual([
      { phase: "call", count: null, stopRequested: true, groupExitProven: false, outcome: "could-not-determine" },
      { phase: "turn", count: null, stopRequested: true, groupExitProven: false, outcome: "could-not-determine" },
      { phase: "session-close", count: null, stopRequested: true, groupExitProven: goneAtClose,
        outcome: goneAtClose ? "terminated" : "could-not-determine" }
    ]);
    const auditOrder = events.filter(row => cleanup.some(({ row: audit }) => audit.id === row.id)
      || row.event_type === "turn/seal" || row.event_type === "session/close").map(row => row.event_type);
    expect(auditOrder).toEqual(["audit", "audit", "turn/seal", "audit", "session/close"]);
    expect(JSON.parse(events.at(-1)!.meta_json)).toMatchObject({ reason: goneAtClose ? "completed" : "resource_outcome_unknown" });
  });
});

describe("HP-50 shell cleanup notices", () => {
  it("describes process group cleanup in the shell tool schema", () => {
    pin("linux");
    const { toolset } = compose(workspace());
    const shell = toolset.seam.schemas()?.find(schema => schema.name === "bash");
    expect(shell?.description).toContain("Background processes in the shell's process group are stopped when the call ends.");
  });

  it.each([
    { count: 2, treeExitProven: true, notice: "Stopped 2 background processes. Use a terminal session for long-running work." },
    { count: null, treeExitProven: true, notice: "Stopped some background processes. Use a terminal session for long-running work." },
    { count: 2, treeExitProven: false, notice: null }
  ])("reports confirmed cleanup only (proof: $treeExitProven, count: $count)", async ({ count, treeExitProven, notice }) => {
    pin("linux");
    const { toolset } = compose(workspace());
    backend.run.mockResolvedValue({ confined: true, backend: "bwrap", failure: null, exitCode: 0,
      timedOut: false, stdout: "ok", stderr: "", writableRoots: [], treeExitProven,
      leftoverCleanup: { count, requested: true, groupGone: () => true } });
    const result = await toolset.seam.execute(bashCall("echo cleanup"));
    const output = String(result.content);
    if (notice === null) {
      expect(result.outcome).toBe("TOOL_OUTCOME_UNKNOWN");
      expect(output).not.toContain("Stopped");
    } else {
      expect(result.outcome).toBe("OK");
      expect(output).toBe(`ok\n${notice}`);
    }
  });
});

describe("every surface composes through the gate", () => {
  function session(dir: string, extra: Partial<AgentSessionInit> = {}) {
    let captured: AgentToolset | null = null;
    const opened = openAgentSession({ workspace: dir, agentId: "default", tools: "workspace",
      makeLlm: session => new LlmRuntime({ session, credentials: new FixedCredentials(), registry: scriptedRegistry([]), transport: silentTransport }),
      route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: {} }, systemPrompt: "s", harnessVersion: "3.2.0",
      compositionDigest: "c", policyDigest: "p",
      bindTools: ({ toolset }) => { captured = toolset; return toolset!.seam; }, ...extra });
    const offered = names(captured!);
    opened.close();
    return offered;
  }

  it("openAgentSession (ACP and the TypeScript SDK) offers bash on macOS only with the SDK opt-in", () => {
    pin("darwin");
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const dir = workspace();
    expect(session(dir)).not.toContain("bash");
    expect(session(dir, { unconfinedShell: "sdk-option" })).toContain("bash");
  });

  async function childTools(dir: string, parentShell?: NativeShellReadiness): Promise<string[]> {
    const bodies: unknown[] = [];
    const registry = scriptedRegistry(bodies);
    const runner = createDriverRunner({ workspace: dir, route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 64 } },
      makeLlm: session => new LlmRuntime({ session, credentials: new FixedCredentials(), registry, transport: silentTransport }),
      systemPrompt: "child", harnessVersion: "3.2.0", compositionDigest: "c", policyDigest: "p",
      ...(parentShell === undefined ? {} : { parentShell }) });
    const parent = new SessionService(dir);
    parent.open({ agentId: "default", harnessVersion: "3.2.0", compositionDigest: "c", policyDigest: "p" });
    const outcome = await spawnSubagent({ workspace: dir, parent: rootIdentity("default"), request: { runAs: "child", goal: "g" },
      session: { recordLoopEvent: record => parent.recordLoopEvent(record), recordProjectedEvidence: () => null }, runner,
      mintSessionId: () => `child-${randomUUID()}` });
    parent.close({ reason: "completed" });
    expect(outcome.ok, outcome.ok ? "" : outcome.reason).toBe(true);
    return offeredTools(bodies[0]);
  }

  it("a delegated child on macOS has no bash without the parent's opt-in, and inherits it when given", async () => {
    pin("darwin");
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const dir = workspace();
    const without = await childTools(dir);
    expect(without.length, "the child is offered its other workspace tools").toBeGreaterThan(0);
    expect(without).not.toContain("bash");
    expect(await childTools(dir, compose(dir, { unconfinedShell: "cli-flag" }).toolset.readiness.shell)).toContain("bash");
  });

  it("a child never widens a refused parent, even when the config is signed mid-run", async () => {
    pin("darwin");
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const dir = workspace();
    const parent = compose(dir).toolset.readiness.shell;
    expect(parent.decision).toBe("refused");
    setAllowUnconfined(dir, true);
    signAmcConfig(dir);
    expect(await childTools(dir, parent)).not.toContain("bash");
    expect(await childTools(dir), "a child with no parent decision inherits no opt-in").not.toContain("bash");
  });

  async function runCli(dir: string, extra: string[]) {
    const errors: string[] = [];
    priorExitListeners ??= process.listeners("exit");
    process.chdir(dir);
    const program = new Command().exitOverride();
    registerAgentCommands(program, { log: () => undefined, error: line => errors.push(line), fail: () => undefined });
    await program.parseAsync(["agent-loop", "run", "list files", "--provider", "stub", "--tools", "workspace", "--json", ...extra], { from: "user" });
    return errors.join("\n");
  }

  /** Opens one real ACP session over in-memory stdio; returns what `amc acp` wrote to its own stderr. */
  async function acpSession(dir: string, unconfinedShell?: boolean): Promise<string[]> {
    const stdin = new EventEmitter(), frames: { id?: number; error?: unknown }[] = [], diagnostics: string[] = [];
    const handle = startAcpStdio({ workspace: dir, agentId: "default", providerId: "stub", systemPrompt: "s", tools: "workspace",
      credentialsMode: "operator-only", credentialsHome: join(dir, "empty-home"), ...(unconfinedShell === undefined ? {} : { unconfinedShell }),
      stdin, stdout: { write: bytes => { frames.push(JSON.parse(bytes.toString("utf8")) as { id?: number }); return true; } },
      stderr: { write: chunk => { diagnostics.push(chunk); return true; } } });
    const call = async (id: number, method: string, params: unknown): Promise<void> => {
      stdin.emit("data", Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"));
      await vi.waitFor(() => expect(frames.find(frame => frame.id === id)).toBeDefined());
      expect(frames.find(frame => frame.id === id)!.error).toBeUndefined();
    };
    try {
      await call(1, "initialize", { protocolVersion: 1, clientCapabilities: {} });
      await call(2, "session/new", { cwd: dir, mcpServers: [] });
    } finally { await handle.close(); }
    return diagnostics;
  }

  it("amc acp maps --unsafe-unconfined-shell to the cli-flag opt-in and refuses the shell without it", async () => {
    pin("darwin");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const warnings = () => stderr.mock.calls.map(([chunk]) => String(chunk)).filter(chunk => chunk.includes("UNCONFINED"));
    const dir = workspace();
    for (const off of [undefined, false]) expect(await acpSession(dir, off), String(off)).toEqual([`amc acp: ${DARWIN_REFUSAL}\n`]);
    expect(warnings()).toEqual([]);
    // The session composes with "cli-flag", not "sdk-option": the warning names its source.
    expect(await acpSession(dir, true)).toEqual([]);
    expect(warnings()).toEqual([`${CLI_FLAG_WARNING}\n`]);
  });

  it("amc agent-loop run refuses the shell on macOS and warns when --unsafe-unconfined-shell is passed", async () => {
    pin("darwin");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const dir = workspace();
    expect(await runCli(dir, [])).toContain(DARWIN_REFUSAL);
    expect(stderr.mock.calls.some(([chunk]) => String(chunk).includes("UNCONFINED"))).toBe(false);
    await runCli(dir, ["--unsafe-unconfined-shell"]);
    expect(stderr.mock.calls.filter(([chunk]) => String(chunk).includes(CLI_FLAG_WARNING))).toHaveLength(1);
  });
});
