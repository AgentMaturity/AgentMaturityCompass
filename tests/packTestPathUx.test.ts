import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const roots: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-pack-test-path-"));
  roots.push(dir);
  return dir;
}

function runCli(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [resolve(process.cwd(), "dist/cli.js"), ...args], {
    cwd,
    env: { ...process.env, NO_COLOR: "1", ...env },
    encoding: "utf8"
  });
}

/** A pack that reports an environment variable and the workspace's .amc file, and writes a marker into the workspace. */
function writeProbePack(dir: string): void {
  mkdirSync(join(dir, ".amc"), { recursive: true });
  writeFileSync(join(dir, ".amc", "secret.txt"), "workspace-secret", "utf8");
  mkdirSync(join(dir, "probe"), { recursive: true });
  writeFileSync(join(dir, "probe", "package.json"), JSON.stringify({ name: "probe", version: "1.0.0", main: "index.mjs", amcPack: { type: "assurance" } }), "utf8");
  writeFileSync(join(dir, "probe", "index.mjs"), [
    'import { readFileSync, writeFileSync } from "node:fs";',
    "export default { async execute(context) {",
    '  let amcRead = "failed"; try { amcRead = readFileSync(context.workspace + "/.amc/secret.txt", "utf8"); } catch {}',
    '  try { writeFileSync(context.workspace + "/pack-marker.txt", "ran"); } catch {}',
    "  return { success: true, results: [{ secret: process.env.T098_PACK_SECRET ?? null, amcRead }] };",
    "} };"
  ].join("\n"), "utf8");
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe("pack test path UX", () => {
  test("auto-detects a single child pack from a parent directory", () => {
    const root = tempRoot();
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "parent-project", version: "1.0.0" }), "utf8");

    const init = runCli(root, ["pack", "init", "--name", "child-pack"]);
    expect(init.status, `${init.stdout}\n${init.stderr}`).toBe(0);
    expect(existsSync(join(root, "child-pack", "package.json"))).toBe(true);

    const testRun = runCli(root, ["pack", "test", "--unsafe-unconfined-pack"]);
    expect(testRun.status, `${testRun.stdout}\n${testRun.stderr}`).toBe(0);
    expect(testRun.stdout).toContain("Auto-detected pack directory:");
    expect(testRun.stdout).toContain("child-pack");
    expect(testRun.stdout).toContain("Pack test passed");
  });

  test.runIf(process.platform === "darwin")("on macOS refuses to run pack code without the unconfined option and claims no sandbox", () => {
    const root = tempRoot();
    writeProbePack(root);
    const result = runCli(root, ["pack", "test", "probe"], { T098_PACK_SECRET: "env-secret-value" });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(1);
    expect(result.stderr).toContain("--unsafe-unconfined-pack");
    expect(result.stdout).not.toContain("Sandbox");
    expect(existsSync(join(root, "pack-marker.txt"))).toBe(false);
  });

  test("with the unconfined option the pack does not see the CLI's environment and the output says it was not confined", () => {
    const root = tempRoot();
    writeProbePack(root);
    const result = runCli(root, ["pack", "test", "probe", "--unsafe-unconfined-pack"], { T098_PACK_SECRET: "env-secret-value" });
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('"secret":null');
    expect(result.stdout).not.toContain("env-secret-value");
    if (process.platform === "darwin") {
      expect(result.stdout).toContain("not confined");
      expect(result.stdout).not.toContain("Sandbox");
    }
  });

  test("does not treat an ordinary package.json as an AMC pack", () => {
    const root = tempRoot();
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "ordinary-app", version: "1.0.0" }), "utf8");

    const result = runCli(root, ["pack", "test"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("No AMC pack found");
    expect(result.stderr).toContain("amc pack test <dir>");
    expect(result.stderr).not.toContain("Pack must export an execute(context) function");
  });

  test("documents the directory argument in help and the UX audit", () => {
    const root = tempRoot();
    const help = runCli(root, ["pack", "test", "--help"]);
    expect(help.status, `${help.stdout}\n${help.stderr}`).toBe(0);
    expect(help.stdout).toContain("Test a local pack directory");
    expect(help.stdout).toContain("auto-detects one child pack");

    const audit = readFileSync(resolve(process.cwd(), "docs/archive/UX_AUDIT_REPORT.md"), "utf8");
    expect(audit).toContain("R8 — pack test accepts a path or auto-detects one child pack");
    expect(audit).toContain("`amc pack test ./mypack`");
    expect(audit).not.toContain("must be run from inside the pack directory");
  });
});
