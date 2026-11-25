import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentToolset, type AgentToolset } from "../src/agent/agentToolset.js";
import { composeNativeBackground } from "../src/agent/nativeBackground.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import type { SandboxOutcome, SandboxPolicy } from "../src/sandbox/sandboxTypes.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";
import type { ToolPipeline } from "../src/tools/toolPipeline.js";
import type { ToolExecution } from "../src/tools/toolTypes.js";
import { initWorkspaceWithoutActionPolicy } from "./helpers/actionPolicyFixtures.js";
import { installFakeContainerCli } from "./helpers/fakeContainerCli.js";

/**
 * HP-17 through the real native toolset: only the signed tools policy sends bash to a remote backend, the local launcher
 * never runs then, and the NATIVE_SHELL_CONFINEMENT row records the host's report as a claim. The local launcher is a
 * mock; the container program is the fake from tests/helpers/fakeContainerCli.ts.
 */
const local = vi.hoisted(() => ({ run: vi.fn<(...args: unknown[]) => Promise<SandboxOutcome>>() }));
vi.mock("../src/sandbox/bwrapBackend.js", async importOriginal => ({
  ...(await importOriginal<typeof import("../src/sandbox/bwrapBackend.js")>()),
  bwrapBackend: () => ({ kind: "bwrap", available: () => ({ ok: true }), run: local.run })
}));

const IMAGE = `registry.example/tools/shell@sha256:${"c".repeat(64)}`;
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const dirs: string[] = [];
const toolsets: AgentToolset[] = [];
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  local.run.mockReset();
  for (const toolset of toolsets.splice(0)) toolset.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspace(remote: unknown): { ws: string; root: string } {
  process.env["AMC_VAULT_PASSPHRASE"] ??= "remote-shell-row-pass";
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-remote-row-")));
  dirs.push(root);
  const ws = join(root, "ws");
  mkdirSync(join(ws, "src"), { recursive: true });
  initWorkspaceWithoutActionPolicy({ workspacePath: ws, agentId: "default", trustBoundaryMode: "isolated" });
  initBudgets(ws, "default");
  writeRuntimeFirewallPolicy({ workspace: ws, mode: "observe" });
  const config = defaultToolsConfig();
  const shell = config.tools.allowedTools.find(tool => tool.name === "bash")!;
  Object.assign(shell, { nativeSandbox: { kind: "os-native", writableDirectories: [], ...(remote === undefined ? {} : { remote }) } });
  initToolsConfig(ws, config);
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  return { ws, root };
}

function compose(ws: string) {
  const rows: { meta: Record<string, unknown> }[] = [];
  const toolset = agentToolset({ workspace: ws, agentId: "default", sessionId: "remote-row-session",
    recorder: { recordProjectedEvidence: row => { rows.push(row); return null; } } });
  toolsets.push(toolset);
  const audits = (type: string) => rows.map(row => row.meta).filter(meta => meta["auditType"] === type);
  return { toolset, audits, confinement: () => audits("NATIVE_SHELL_CONFINEMENT") };
}
const bashCall = (args: Record<string, unknown>) => ({ callId: "c-remote", toolName: "bash", rawArguments: JSON.stringify(args),
  sessionId: "remote-row-session", turn: 1, step: 1, parentToken: null, dispatch: "native" as const, signal: new AbortController().signal });

describe("remote shell rows", () => {
  it("noop-refuse: nothing runs, and the row records the host's claim, never an enforced or proven outcome", async () => {
    const { ws } = workspace({ backend: "noop-refuse" });
    const { toolset, confinement } = compose(ws);
    const result = await toolset.seam.execute(bashCall({ command: "echo hi" }));
    expect(result.outcome).not.toBe("OK");
    expect(local.run).not.toHaveBeenCalled();
    expect(confinement()).toEqual([expect.objectContaining({ backend: "none", confined: false, enforcementLevel: "claimed-by-host", treeExitProven: false,
      failure: { kind: "unavailable", reason: "remote execution is not configured; the command was not run." },
      remote: { backend: "noop-refuse", claimed: { isolation: "none", writes: "unknown", network: "unknown" }, provenByAmc: false,
        detail: "reference backend; it runs nothing", outcome: "reported-by-host-not-proven" } })]);
  });

  it("container: runs through the fake program, and the row says claimed-by-host with treeExitProven false", async () => {
    const holder = realpathSync(mkdtempSync(join(tmpdir(), "amc-remote-cli-")));
    dirs.push(holder);
    const fake = installFakeContainerCli(holder, "docker", { run: { stdout: "from the container\n" } });
    const { ws } = workspace({ backend: "container", container: { cli: fake.cli, image: IMAGE } });
    const { toolset, confinement } = compose(ws);
    const result = await toolset.seam.execute(bashCall({ command: "echo hi", workdir: "src" }));
    expect(result.outcome, String(result.content)).toBe("OK");
    expect(String(result.content)).toContain("from the container");
    expect(local.run).not.toHaveBeenCalled();
    const run = fake.calls().find(call => call.argv[0] === "run")!;
    expect(run.script).toBe("echo hi");
    const [row] = confinement();
    expect(row).toMatchObject({ backend: "none", confined: true, enforcementLevel: "claimed-by-host", treeExitProven: false, exitCode: 0,
      remote: { backend: "container", provenByAmc: false, outcome: "reported-by-host-not-proven",
        launch: { cli: fake.cli, image: IMAGE, cliVersion: "docker version 0.0-fake", argv: [fake.cli, ...run.argv] } } });
  });

  it("an unknown backend refuses with no host receipt (nothing ran, so the row says none)", async () => {
    const { ws } = workspace({ backend: "ssh-host" });
    const { toolset, confinement } = compose(ws);
    expect((await toolset.seam.execute(bashCall({ command: "echo hi" }))).outcome).not.toBe("OK");
    expect(local.run).not.toHaveBeenCalled();
    expect(confinement()).toEqual([expect.objectContaining({ confined: false, enforcementLevel: "none", treeExitProven: false,
      failure: { kind: "unavailable", reason: expect.stringContaining(`"ssh-host", which this AMC build does not have`) } })]);
    expect(confinement()[0]).not.toHaveProperty("remote");
  });

  it("without the remote key the local launcher runs as before, with its output, egress and how-to-allow hooks", async () => {
    const { ws } = workspace(undefined);
    let howTo = "";
    local.run.mockImplementation(async (...args: unknown[]) => {
      const policy = args[2] as SandboxPolicy;
      howTo = policy.egressHowToAllow!(["api.example.test"]);
      policy.onOutput!("stdout", "local");
      policy.onEgress!({ host: "api.example.test", port: 443, decision: "deny", reason: "not listed" });
      return { confined: true, backend: "bwrap", failure: null, exitCode: 0, timedOut: false, stdout: "local", stderr: "", writableRoots: [], treeExitProven: true };
    });
    const { toolset, confinement, audits } = compose(ws);
    expect((await toolset.seam.execute(bashCall({ command: "echo hi" }))).outcome).toBe("OK");
    expect(local.run).toHaveBeenCalledTimes(1);
    expect(confinement()[0]).toMatchObject({ enforcementLevel: "enforced", treeExitProven: true });
    expect(howTo).toContain("under bash, nativeSandbox, egress, allowHosts in .amc/tools.yaml, then sign the file again: amc tools sign");
    expect(audits("NATIVE_SHELL_EGRESS")).toEqual([expect.objectContaining({ host: "api.example.test", port: 443, decision: "deny", reason: "not listed" })]);
  });
});

describe("terminals under a remote shell", () => {
  async function terminalOpen(ws: string) {
    const background = composeNativeBackground({ workspace: ws, sessionId: () => "s", pipeline: () => ({}) as ToolPipeline, confinedShell: () => true });
    try {
      const tool = background.tools.find(one => one.name === "terminal_open")!;
      return await Promise.resolve(tool.body({} as ToolExecution)).catch((error: unknown) => ({ thrown: String(error) }));
    } finally { await background.shutdown(); }
  }
  const REFUSAL = "Terminals are refused while the signed tools policy sends the shell to a remote execution backend: a terminal would run on this machine instead.";

  it("refuses terminal_open with backend container (and any remote backend)", async () => {
    const holder = realpathSync(mkdtempSync(join(tmpdir(), "amc-remote-cli-")));
    dirs.push(holder);
    const { ws } = workspace({ backend: "container", container: { cli: join(holder, "docker"), image: IMAGE } });
    expect(await terminalOpen(ws)).toEqual({ ok: false, effect: "not_applied", output: REFUSAL });
    const noop = workspace({ backend: "noop-refuse" });
    expect(await terminalOpen(noop.ws)).toEqual({ ok: false, effect: "not_applied", output: REFUSAL });
  });

  it("does not give that refusal without the remote key", async () => {
    const { ws } = workspace(undefined);
    expect(await terminalOpen(ws)).not.toEqual({ ok: false, effect: "not_applied", output: REFUSAL });
  });
});
