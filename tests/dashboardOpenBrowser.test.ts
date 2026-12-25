import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

function runCli(args: string[]) {
  return spawnSync(process.execPath, [resolve(process.cwd(), "dist/cli.js"), ...args], {
    cwd: process.cwd(),
    env: { ...process.env, NO_COLOR: "1" },
    encoding: "utf8"
  });
}

describe("dashboard open browser launch", () => {
  test("the headless command serves the Studio console on loopback", async () => {
    const root = mkdtempSync(join(tmpdir(), "amc-dashboard-open-"));
    const workspace = join(root, "workspace");
    vi.stubEnv("AMC_HOME", join(root, "home"));
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
    try {
      initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
      pinWorkspaceMonitor(workspace);
      const child = spawn(process.execPath, [resolve("dist/amc.js"), "dashboard", "open", "--no-open", "--port", "0", "--agent", "default"], {
        cwd: workspace, env: { ...process.env, NO_COLOR: "1" }
      });
      let output = "";
      child.stdout.on("data", data => { output += data; });
      child.stderr.on("data", data => { output += data; });
      const exit = once(child, "exit");
      try {
        await vi.waitFor(() => expect(output).toContain("AMC: http://127.0.0.1:"), { timeout: 30000, interval: 200 });
        const url = output.match(/http:\/\/127\.0\.0\.1:\d+\/console\/home\?agent=default/)?.[0];
        expect(url).toBeTruthy();
        expect(await (await fetch(url!)).text()).toContain("Home · AMC");
        expect(output).toContain("Auto-open disabled");
        expect(output).not.toContain(process.env.AMC_VAULT_PASSPHRASE);
      } finally {
        if (child.exitCode === null) child.kill("SIGTERM");
        await exit;
      }
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  }, 90000);
  test("advertises a headless escape hatch", () => {
    const help = runCli(["dashboard", "open", "--help"]);

    expect(help.status, `${help.stdout}\n${help.stderr}`).toBe(0);
    expect(help.stdout).toContain("--no-open");
    expect(help.stdout).toContain("do not automatically open the browser");
  });

  test("uses argument-based browser launch instead of shell interpolation", () => {
    const cli = readFileSync(resolve(process.cwd(), "src/cli.ts"), "utf8");

    const launch = readFileSync(resolve(process.cwd(), "src/utils/openExternalUrl.ts"), "utf8");
    expect(cli).toContain("opts.open !== false && openExternalUrl(consoleUrl)");
    expect(launch).toContain("function openExternalUrl(url: string): boolean");
    expect(launch).toContain("spawn(command, args");
    expect(launch).not.toContain("execChild(");
    expect(cli).not.toContain("execChild(`${openCmd} ${handle.url}`)");
  });

  test("keeps the UX audit aligned with current browser launch behavior", () => {
    const audit = readFileSync(resolve(process.cwd(), "docs/archive/UX_AUDIT_REPORT.md"), "utf8");

    expect(audit).toContain("R5 — dashboard open launches the browser by default");
    expect(audit).toContain("`amc dashboard open --no-open` keeps headless/CI runs deterministic");
    expect(audit).not.toContain("`amc dashboard open` doesn't open the browser");
    expect(audit).not.toContain("doesn't open a browser");
  });
});
