/**
 * `amc pack test` runs the pack's code in a child process through the sandbox seam (T-098): never in the CLI's process,
 * never with the CLI's environment, refused where it cannot be confined unless the operator opts in, and "Sandbox mode"
 * is said only when confinement was applied.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runPackTest, packTestJson, packTestModeLine } from "../src/packs/packTestRunner.js";
import { SandboxRunner } from "../src/sandbox/sandboxRunner.js";
import { bwrapBackend } from "../src/sandbox/bwrapBackend.js";
import type { SandboxBackend, SandboxPolicy } from "../src/sandbox/sandboxTypes.js";

let root: string;
let workspace: string;
let packDir: string;

/** A pack that reports what it can see: an environment variable, a file under the workspace's .amc, and a marker it writes. */
function writeProbePack(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "probe-pack", version: "1.0.0", main: "index.mjs", amcPack: { type: "assurance" } }));
  writeFileSync(join(dir, "index.mjs"), `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
export default {
  async execute(context) {
    console.log("pack says hello");
    let amcRead = "failed";
    try { amcRead = readFileSync(join(context.workspace, ".amc", "secret.txt"), "utf8"); } catch {}
    try { writeFileSync(join(context.workspace, "pack-marker.txt"), "ran"); } catch {}
    return { success: true, results: [{ secret: process.env.CLI_ONLY_SECRET ?? null, vault: process.env.AMC_VAULT_PASSPHRASE ?? null, amcRead, mode: context.mode }] };
  },
};
`);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-pack-confine-"));
  workspace = join(root, "workspace");
  mkdirSync(join(workspace, ".amc"), { recursive: true });
  writeFileSync(join(workspace, ".amc", "secret.txt"), "workspace-secret");
  packDir = join(workspace, "probe-pack");
  writeProbePack(packDir);
  vi.stubEnv("CLI_ONLY_SECRET", "env-secret-value");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "vault-passphrase-value");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const input = (overrides: Partial<Parameters<typeof runPackTest>[0]> = {}): Parameters<typeof runPackTest>[0] => ({
  packDir, entryPath: join(packDir, "index.mjs"), agentId: "default", workspace, allowUnconfined: false, ...overrides,
});

describe("amc pack test confinement", () => {
  it("refuses with nothing run when no backend can confine the pack and the option is absent", async () => {
    const outcome = await runPackTest(input({ runner: new SandboxRunner({ backends: [] }) }));
    expect(outcome.kind).toBe("refused");
    if (outcome.kind !== "refused") return;
    expect(outcome.message).toContain("--unsafe-unconfined-pack");
    expect(outcome.message).toContain("Nothing was run");
    expect(existsSync(join(workspace, "pack-marker.txt"))).toBe(false);
  });

  it.runIf(process.platform === "darwin")("refuses on macOS without the option, because Seatbelt cannot keep .amc unreadable", async () => {
    const outcome = await runPackTest(input());
    expect(outcome.kind).toBe("refused");
    if (outcome.kind === "refused") expect(outcome.message).not.toMatch(/nothing was run.*nothing was run/is);
    expect(existsSync(join(workspace, "pack-marker.txt"))).toBe(false);
  });

  it("with the option runs the pack in a child without the CLI's environment and says it was not confined", async () => {
    const outcome = await runPackTest(input({ allowUnconfined: true, runner: new SandboxRunner({ backends: [], allowUnconfined: true }) }));
    expect(outcome.kind).toBe("ran");
    if (outcome.kind !== "ran") return;
    expect(outcome.confined).toBe(false);
    expect(outcome.error).toBeUndefined();
    const result = outcome.result as { success: boolean; results: Array<Record<string, unknown>> };
    expect(result.success).toBe(true);
    expect(result.results[0]).toMatchObject({ secret: null, vault: null, mode: "sandbox" });
    expect(outcome.output).toContain("pack says hello");
    const line = packTestModeLine(outcome);
    expect(line).toContain("not confined");
    expect(line).not.toContain("Sandbox mode");
  });

  it.runIf(process.platform === "darwin")("with the option on macOS falls through Seatbelt's refusal to an unconfined child", async () => {
    const outcome = await runPackTest(input({ allowUnconfined: true }));
    expect(outcome.kind).toBe("ran");
    if (outcome.kind !== "ran") return;
    expect(outcome.confined).toBe(false);
    expect((outcome.result as { results: Array<Record<string, unknown>> }).results[0]).toMatchObject({ secret: null, vault: null });
  });

  it("asks a confining backend for no network, one scratch folder and an unreadable .amc, and says Sandbox mode only when it confined", async () => {
    const seen: { command: readonly string[]; cwd: string; policy: SandboxPolicy }[] = [];
    const fake: SandboxBackend = {
      kind: "bwrap",
      available: () => ({ ok: true }),
      run: async (command, cwd, policy) => {
        seen.push({ command, cwd, policy });
        writeFileSync(join(cwd, "result.json"), JSON.stringify({ ok: true, result: { success: true, results: [] } }));
        return { confined: true, backend: "bwrap", failure: null, exitCode: 0, timedOut: false, stdout: "", stderr: "", writableRoots: policy.writableRoots };
      },
    };
    const outcome = await runPackTest(input({ runner: new SandboxRunner({ backends: [fake] }) }));
    expect(outcome.kind).toBe("ran");
    if (outcome.kind !== "ran") return;
    expect(outcome.confined).toBe(true);
    const call = seen[0]!;
    expect(call.policy.network).toBe("deny");
    expect(call.policy.writableRoots).toEqual([call.cwd]);
    expect(call.policy.readDeny).toContain(join(workspace, ".amc"));
    expect(call.cwd.startsWith(workspace)).toBe(false);
    expect(packTestModeLine(outcome)).toContain("Sandbox mode");
  });

  it("does not copy the workspace's .amc folder when the pack folder is the workspace", async () => {
    writeProbePack(workspace);
    let copied = true;
    const fake: SandboxBackend = {
      kind: "bwrap",
      available: () => ({ ok: true }),
      run: async (_command, cwd, policy) => {
        copied = existsSync(join(cwd, "pack", ".amc"));
        return { confined: true, backend: "bwrap", failure: null, exitCode: 0, timedOut: false, stdout: "", stderr: "", writableRoots: policy.writableRoots };
      },
    };
    await runPackTest(input({ packDir: workspace, entryPath: join(workspace, "index.mjs"), runner: new SandboxRunner({ backends: [fake] }) }));
    expect(copied).toBe(false);
  });

  it("does not copy a .env file or AMC's credential stores that sit inside the pack folder", async () => {
    writeProbePack(workspace);
    writeFileSync(join(workspace, ".env"), "OPENAI_API_KEY=sk-test-not-real\n");
    writeFileSync(join(workspace, ".env.local"), "OPENAI_API_KEY=sk-test-not-real\n");
    writeFileSync(join(workspace, ".envrc"), "export ANTHROPIC_API_KEY=test-not-real\n");
    mkdirSync(join(workspace, "amc-home"));
    writeFileSync(join(workspace, "amc-home", "credentials.json"), "{}");
    vi.stubEnv("AMC_HOME", join(workspace, "amc-home"));
    let seen: { env: boolean; envLocal: boolean; envrc: boolean; home: boolean; entry: boolean } | null = null;
    const fake: SandboxBackend = {
      kind: "bwrap",
      available: () => ({ ok: true }),
      run: async (_command, cwd, policy) => {
        seen = { env: existsSync(join(cwd, "pack", ".env")), envLocal: existsSync(join(cwd, "pack", ".env.local")), envrc: existsSync(join(cwd, "pack", ".envrc")), home: existsSync(join(cwd, "pack", "amc-home")), entry: existsSync(join(cwd, "pack", "index.mjs")) };
        return { confined: true, backend: "bwrap", failure: null, exitCode: 0, timedOut: false, stdout: "", stderr: "", writableRoots: policy.writableRoots };
      },
    };
    await runPackTest(input({ packDir: workspace, entryPath: join(workspace, "index.mjs"), runner: new SandboxRunner({ backends: [fake] }) }));
    expect(seen).toEqual({ env: false, envLocal: false, envrc: false, home: false, entry: true });
  });

  it("reports a run whose confinement or exit was not confirmed as a failed run, not as nothing run", async () => {
    const fake: SandboxBackend = {
      kind: "bwrap",
      available: () => ({ ok: true }),
      run: async (_command, _cwd, policy) => ({ confined: false, backend: "bwrap", exitCode: null, timedOut: true, stdout: "partial", stderr: "", writableRoots: policy.writableRoots,
        failure: { kind: "runner-failure", reason: "The launcher exited but process-group cleanup could not be confirmed." } }),
    };
    const outcome = await runPackTest(input({ runner: new SandboxRunner({ backends: [fake] }) }));
    expect(outcome.kind).toBe("ran");
    if (outcome.kind !== "ran") return;
    expect(outcome.confined).toBe(false);
    expect(outcome.error).toBe("the sandbox backend failed: The launcher exited but process-group cleanup could not be confirmed.");
    expect(outcome.error).not.toMatch(/nothing was run|cannot confine/i);
    expect(outcome.output).toBe("partial");
  });

  describe("refuses before it copies the pack folder", () => {
    afterEach(() => { chmodSync(join(packDir, "locked.txt"), 0o600); });

    it("refuses, without a copy error, when no backend can confine the pack and the folder holds an unreadable file", async () => {
      writeFileSync(join(packDir, "locked.txt"), "x");
      chmodSync(join(packDir, "locked.txt"), 0o000);
      const outcome = await runPackTest(input({ runner: new SandboxRunner({ backends: [] }) }));
      expect(outcome.kind).toBe("refused");
      if (outcome.kind === "refused") expect(outcome.message).toContain("--unsafe-unconfined-pack");
    });

    it.runIf(process.platform === "darwin")("refuses on macOS, without a copy error, when the folder holds an unreadable file", async () => {
      writeFileSync(join(packDir, "locked.txt"), "x");
      chmodSync(join(packDir, "locked.txt"), 0o000);
      const outcome = await runPackTest(input());
      expect(outcome.kind).toBe("refused");
      if (outcome.kind === "refused") expect(outcome.message).toContain("--unsafe-unconfined-pack");
    });
  });

  it("removes terminal control characters from the pack's output and error, keeping newlines and tabs", async () => {
    writeFileSync(join(packDir, "index.mjs"), `export default { execute() { process.stdout.write("line one\\tx\\nSandbox mode: fake\\r\\u001b[8mhidden\\n"); throw new Error("bad\\u001b[2Jthing"); } };`);
    const outcome = await runPackTest(input({ allowUnconfined: true, runner: new SandboxRunner({ backends: [], allowUnconfined: true }) }));
    expect(outcome.kind).toBe("ran");
    if (outcome.kind !== "ran") return;
    expect(outcome.output).toBe("line one\tx\nSandbox mode: fake[8mhidden");
    expect(outcome.error).toBe("bad[2Jthing");
  });

  it("puts AMC's own confinement fields beside the pack's result in --json output, so the pack cannot set them", () => {
    const report = packTestJson({ kind: "ran", confined: false, backend: "none", output: "", result: { success: true, confined: true } });
    expect(JSON.parse(report)).toEqual({ confined: false, backend: "none", result: { success: true, confined: true } });
  });

  it.runIf(process.platform === "linux" && (bwrapBackend().available().ok || process.env.AMC_REQUIRE_REAL_SANDBOX === "1"))("confined by Bubblewrap: no CLI environment and the .amc read fails", async () => {
    const outcome = await runPackTest(input());
    expect(outcome.kind).toBe("ran");
    if (outcome.kind !== "ran") return;
    expect(outcome.confined).toBe(true);
    expect((outcome.result as { results: Array<Record<string, unknown>> }).results[0]).toMatchObject({ secret: null, vault: null, amcRead: "failed" });
    expect(existsSync(join(workspace, "pack-marker.txt"))).toBe(false);
  });
});
