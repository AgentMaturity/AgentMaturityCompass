import { Command, type Option } from "commander";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentToolset } from "../../src/agent/agentToolset.js";
import type { AgentToolSeam } from "../../src/agent/toolSeam.js";
import { shadowRunFor, type ShadowRun } from "../../src/cli/agentShadowRun.js";
import { registerAgentCommands } from "../../src/cli-agent-commands.js";
import type { AgentLoopCliIo } from "../../src/cli-agent-options.js";
import type { PreparedShadow } from "../../src/lifecycle/canaryShadow.js";
import { AGENT_ENV_MARKERS } from "../../src/vault/operatorContext.js";
import { initWorkspace } from "../../src/workspace.js";

/**
 * HP-42 shadow admission through the real `agent-loop run` parser: `admit` sees the options object commander built for
 * the candidate's own flags. Every option is either on the reviewed safe list or refused, so an option added later is
 * refused until someone reviews it (fail closed).
 */
const scratch: string[] = [];
const ADMITTED = "shadow-admit-passed";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-shadow-admit-")));
  scratch.push(root);
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  vi.stubEnv("AMC_HOME", home);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  const dir = join(root, "ws");
  initWorkspace({ workspacePath: dir, trustBoundaryMode: "isolated" });
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  return dir;
}

function prepared(agentId = "default"): PreparedShadow {
  return { workspace: "/unused", agentId, actor: "owner", shadowSessionId: randomUUID(), baselineSessionId: "baseline", baselineTurn: 1,
    inputPayloadSha256: "a".repeat(64), input: "recorded input",
    plan: { planId: "canary_000000000000000000000000", candidateVersionDigest: `sha256:${"c".repeat(64)}`, shadow: { enabled: true, maxRuns: 1, maxTokens: 10 } } } as unknown as PreparedShadow;
}

/** The real admission, then a sentinel so nothing past admission runs. */
function probing(shadow: ShadowRun): ShadowRun {
  return { ...shadow, admit(...args) { shadow.admit(...args); throw new Error(ADMITTED); } };
}

const io: AgentLoopCliIo = { log: () => undefined, error: () => undefined, fail: () => undefined };

function runCommand(shadow: ShadowRun): { program: Command; run: Command } {
  const program = new Command().exitOverride();
  registerAgentCommands(program, io, shadow);
  const run = program.commands.find(command => command.name() === "agent-loop")!.commands.find(command => command.name() === "run")!;
  run.exitOverride();
  return { program, run };
}

async function outcome(args: string[], shadow = probing(shadowRunFor(prepared()))): Promise<string> {
  try {
    await runCommand(shadow).program.parseAsync(["agent-loop", "run", "--agent", "default", ...args], { from: "user" });
    return "ran past admission";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function argsFor(option: Option): string[] {
  const flag = option.long!;
  if (!option.required && !option.optional) return [flag];
  return [flag, ({ "--agent": "default", "--output-format": "text", "--command-output-kb": "16" } as Record<string, string>)[flag] ?? option.argChoices?.[0] ?? "1"];
}

const SAFE_FLAGS = ["--agent", "--stream", "--provider", "--model", "--base-url", "--credential", "--credentials-home", "--credentials-file",
  "--max-tokens", "--effort", "--thinking", "--reasoning-effort", "--thinking-budget", "--cache-retention", "--max-retries", "--retry-max-delay",
  "--retry-max-provider-delay", "--patience", "--max-steps", "--context-window", "--compact-threshold", "--keep-recent-steps", "--tools", "--tool-mode", "--preset",
  "--preset-composition-sha256", "--fail-first", "--think-ms", "--cancel-after", "--persona", "--mission-context", "--approve-tools",
  "--approve-risk", "--approval-mode", "--output-format", "--plan", "--stop", "--lease-file", "--json"].sort();

describe("admit sees the options the run command parsed", () => {
  it("accepts exactly the reviewed safe options and refuses every other option, naming it", async () => {
    workspace();
    const { run } = runCommand(probing(shadowRunFor(prepared())));
    const admitted: string[] = [];
    for (const option of run.options.filter(candidate => !candidate.negate)) {
      const message = await outcome(argsFor(option));
      if (message === ADMITTED) admitted.push(option.long!);
      else expect(message, option.long).toContain(option.long === "--delegate" ? "--delegate (or a preset that delegates)" : option.long);
    }
    expect(admitted.sort()).toEqual(SAFE_FLAGS);
    // Negated flags set false: switching something off is never refused.
    expect(await outcome(["--no-delegate", "--no-verify-on-stop", "--no-auto-compact", "--no-auto-summary", "--no-delegate-stop"])).toBe(ADMITTED);
  }, 60_000);

  it("refuses the options that reach outside the pipeline with the refusal text", async () => {
    workspace();
    expect(await outcome(["--mcp-config", "x.json", "--extension", "e.json"]))
      .toBe("A shadow run cannot use --mcp-config, --extension: no tool guard can keep its effects out. Nothing was run.");
    expect(await outcome(["--delegate"])).toContain("--delegate (or a preset that delegates)");
  });

  it("refuses --trust-workspace before any trust record is written", async () => {
    const dir = workspace();
    const home = process.env.AMC_HOME!;
    const before = treeDigest(home);
    expect(await outcome(["--trust-workspace"], shadowRunFor(prepared()))).toContain("cannot use --trust-workspace");
    expect(treeDigest(home)).toBe(before);
    expect(existsSync(join(dir, ".amc"))).toBe(true);
  });

  it("refuses a positional prompt and a different agent", async () => {
    workspace();
    expect(await outcome(["hello"])).toBe("A shadow run sends the baseline session's recorded input; give no prompt after --.");
    expect(await outcome([], probing(shadowRunFor(prepared("other-agent")))))
      .toBe("The run options select agent default; this shadow run is for other-agent.");
  });

  it("refuses a workspace with a hooks file or a connectors file", async () => {
    const dir = workspace();
    expect(await outcome([])).toBe(ADMITTED);
    writeFileSync(join(dir, ".amc", "hooks.json"), "{}");
    expect(await outcome([])).toContain("a hooks file (.amc/hooks.json)");
    rmSync(join(dir, ".amc", "hooks.json"));
    writeFileSync(join(dir, ".amc", "integrations.yaml"), "integrations: []\n");
    expect(await outcome([])).toContain("connectors (.amc/integrations.yaml)");
  });
});

describe("input and tool mode", () => {
  it("sends only the recorded text, with no skill or command expansion", () => {
    const shadow = shadowRunFor(prepared());
    expect(shadow.input).toBe("recorded input");
    expect(() => shadow.assertInput("recorded input", undefined)).not.toThrow();
    expect(() => shadow.assertInput("recorded input expanded", undefined)).toThrow(/would load a skill or expand a command/);
    expect(() => shadow.assertInput("recorded input", { name: "skill" })).toThrow(/would load a skill or expand a command/);
  });

  it("refuses echo tools and any tool mode it cannot guard; no tools runs with no seam", () => {
    const shadow = shadowRunFor(prepared());
    const seam = {} as AgentToolSeam, toolset = {} as AgentToolset;
    expect(shadow.guardTools("none", null, null, undefined)).toBeNull();
    expect(() => shadow.guardTools("echo", null, seam, undefined)).toThrow("A shadow run needs --tools workspace or none; echo tools are not governed");
    expect(() => shadow.guardTools("workspace", null, seam, undefined)).toThrow(/needs --tools workspace or none/);
    expect(() => shadow.guardTools("workspace", toolset, null, undefined)).toThrow(/needs --tools workspace or none/);
    expect(() => shadow.guardTools("none", toolset, seam, undefined)).toThrow(/none tools are not governed/);
  });

  it("writes no reservation when the run stops before composition", () => {
    const shadow = shadowRunFor(prepared());
    expect(() => shadow.admit({ image: ["a.png"] }, [], "default", "/nonexistent")).toThrow(/--image/);
    expect(shadow.reservation()).toBeNull();
  });
});

function treeDigest(root: string): string {
  const hash = createHash("sha256");
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) { hash.update(`d:${path}\n`); walk(path); }
      else hash.update(`f:${path}:${createHash("sha256").update(readFileSync(path)).digest("hex")}\n`);
    }
  };
  walk(root);
  return hash.digest("hex");
}
