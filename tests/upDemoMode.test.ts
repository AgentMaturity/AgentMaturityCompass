import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const roots: string[] = [];

function workspace(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "amc-up-demo-"))); // macOS keeps this folder behind a link
  roots.push(dir);
  return dir;
}

function runCli(cwd: string, args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", AMC_BIND: "127.0.0.1", AMC_STUDIO_PORT: "41827" };
  delete env.AMC_VAULT_PASSPHRASE;
  delete env.AMC_VAULT_PASSPHRASE_FILE;
  return spawnSync(process.execPath, [resolve(process.cwd(), "dist/cli.js"), ...args], {
    cwd,
    env,
    encoding: "utf8"
  });
}

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("amc up local demo mode", () => {
  test("advertises a no-vault demo path and dry-runs it without starting sockets", () => {
    const dir = workspace();

    const help = runCli(dir, ["up", "--help"]);
    expect(help.status, `${help.stdout}\n${help.stderr}`).toBe(0);
    expect(help.stdout).toContain("--demo");
    expect(help.stdout).toContain("--read-only");
    expect(help.stdout).toContain("--dry-run");
    expect(help.stdout).toContain("--no-open");

    const plan = runCli(dir, ["up", "--demo", "--dry-run"]);
    expect(plan.status, `${plan.stdout}\n${plan.stderr}`).toBe(0);
    expect(plan.stdout.trim().split(/\r?\n/)).toEqual([
      "This would start an example with made-up data.",
      "Folder  " + dir,
      "Planned link  http://127.0.0.1:41827/w/demo/console/",
      "To stop it, run amc down in this folder."
    ]);
    expect(existsSync(join(dir, ".amc", "studio-demo-host"))).toBe(false);
    expect(plan.stderr).toBe("");
  });

  test("daemon wiring supports host-mode demo startup", () => {
    const cli = readFileSync(resolve(process.cwd(), "src/cli.ts"), "utf8");
    const supervisor = readFileSync(resolve(process.cwd(), "src/studio/studioSupervisor.ts"), "utf8");

    expect(cli).toContain("_studio-daemon");
    expect(cli).toContain("--host-dir");
    expect(cli).toContain("--default-workspace-id");
    expect(cli).toContain("--allow-local-demo-workspace");
    const router = readFileSync(resolve(process.cwd(), "src/workspaces/workspaceRouter.ts"), "utf8");
    expect(router).toContain("options.allowLocalDemoWorkspace === true && !isLoopbackHost(options.host)");
    expect(cli).toContain("allowLocalDemoWorkspace: true");
    expect(supervisor).toContain("assertDemoListener");
    expect(cli).toContain("!preview && opts.open !== false");
    expect(cli).toContain("openExternalUrl(consoleUrl)");
    expect(supervisor).toContain("startStudioDaemon(workspace: string, options");
    expect(supervisor).toContain("hostDir");
    expect(supervisor).toContain("allowLocalDemoWorkspace");
    expect(supervisor).toContain("writeStudioState(params.workspace, state)");
  });

  test("the legacy Console retains its copy-paste API quickstart examples", () => {
    const home = readFileSync(resolve(process.cwd(), "src/console/pages/home.html"), "utf8");
    const app = readFileSync(resolve(process.cwd(), "src/console/assets/app.js"), "utf8");
    const styles = readFileSync(resolve(process.cwd(), "src/console/assets/styles.css"), "utf8");

    expect(home).toContain("./assets/home.js");
    expect(app).toContain("API Quickstart");
    expect(app).toContain("GET /status");
    expect(app).toContain("GET /api/v1/score/latest");
    expect(app).toContain("POST /api/v1/score/quickscore");
    expect(app).toContain("x-amc-admin-token");
    expect(app).toContain("none (loopback-only demo)");
    expect(app).toContain('"AMC-1.1":2');
    expect(app).toContain("agentId=");
    expect(app).toContain("curl -s");
    expect(app).toContain("Response shape");
    expect(styles).toContain(".api-quickstart-grid");
    expect(styles).toContain(".api-example-card");
  });

  test("keeps the UX audit aligned with the current demo startup behavior", () => {
    const audit = readFileSync(resolve(process.cwd(), "docs/archive/UX_AUDIT_REPORT.md"), "utf8");

    expect(audit).toContain("R4 — amc up --demo starts no-vault exploratory Studio");
    expect(audit).toContain("`amc up --demo --dry-run` shows the folder and planned link");
    expect(audit).toContain("R15 — up demo opens the Compass Console by default");
    expect(audit).toContain("R33 — demo Console includes API quickstart examples");
    expect(audit).toContain("| 8 | Carlos | API Dev | ⭐⭐ 2/5 | ⭐⭐⭐⭐⭐ 5/5 | +3 | Demo Studio opens the Console with copy-paste API examples, auth headers, endpoint URLs, and response shapes |");
    expect(audit).not.toContain("`amc up` still requires vault passphrase in non-interactive shells");
    expect(audit).not.toContain("No demo/dry-run mode");
    expect(audit).not.toContain("Carlos (⭐⭐⭐⭐) | Add richer API examples inside the demo Console after startup");
  });
});

describe("the Studio daemon start wait (P0-62)", () => {
  // A stand-in for `dist/cli.js _studio-daemon`: startStudioDaemon spawns process.argv[1].
  function fakeDaemon(dir: string, body: string): string {
    const file = join(dir, "fake-daemon.mjs");
    writeFileSync(file, `import { existsSync, mkdirSync, writeFileSync } from "node:fs"; import { join } from "node:path";
const ws = process.argv[process.argv.indexOf("--workspace") + 1];
const ready = () => { mkdirSync(join(ws, ".amc", "studio"), { recursive: true });
  writeFileSync(join(ws, ".amc", "studio", "state.json"), JSON.stringify({ pid: process.pid })); setInterval(() => {}, 1000); };
${body}\n`);
    return file;
  }
  async function start(script: string, dir: string) {
    const { startStudioDaemon } = await import("../src/studio/studioSupervisor.js");
    const prior = process.argv[1];
    process.argv[1] = script;
    try { return await startStudioDaemon(dir, { hostDir: join(dir, ".amc", "studio-demo-host") }); }
    finally { process.argv[1] = prior; }
  }

  test("reports a daemon that exits during startup at once, with its exit and log, instead of a timeout", async () => {
    const dir = workspace();
    await import("../src/studio/studioSupervisor.js"); // module load is not part of the wait being measured
    const began = Date.now();
    await expect(start(fakeDaemon(dir, "process.exit(3);"), dir)).rejects.toThrow(/exited during startup \(exit code 3\).*studio\.log/);
    expect(Date.now() - began).toBeLessThan(4_000);
  });

  test("names the reason the daemon logged during this start, not an earlier start's lines", async () => {
    const dir = workspace();
    mkdirSync(join(dir, ".amc", "studio", "logs"), { recursive: true });
    writeFileSync(join(dir, ".amc", "studio", "logs", "studio.log"), "stale line from an earlier start\n");
    const failure = start(fakeDaemon(dir, `console.error("credentials directory is mode 0755. Fix: chmod 700 the AMC home"); process.exit(1);`), dir);
    await expect(failure).rejects.toThrow(/exited during startup \(exit code 1\): credentials directory is mode 0755\. Fix: chmod 700 the AMC home\. See .*studio\.log/);
    await expect(failure).rejects.not.toThrow(/stale line/);
  });

  test("a reason that ends in a full stop is not followed by a second one", async () => {
    const dir = workspace();
    const failure = start(fakeDaemon(dir, `console.error("Port 3210 is already in use. Stop the other process or change the port."); process.exit(1);`), dir);
    await expect(failure).rejects.toThrow(/change the port\. See .*studio\.log/);
  });

  test.skipIf(process.platform === "win32")("the log stays in the workspace, and the files of another folder stay as they are", async () => {
    for (const linked of ["", "logs", "logs/studio.log"]) {
      const dir = workspace(), other = workspace(), old = join(other, "old.txt");
      writeFileSync(old, "mine");
      utimesSync(old, 1, 1);
      const link = join(dir, ".amc", "studio", linked);
      mkdirSync(join(link, ".."), { recursive: true });
      if (!linked) mkdirSync(join(other, "logs"));
      symlinkSync(linked.endsWith(".log") ? old : other, link);
      await expect(start(fakeDaemon(dir, "console.error('words'); process.exit(1);"), dir), linked).rejects.toThrow(/symlink|symbolic link/);
      expect(readFileSync(old, "utf8"), linked).toBe("mine");
      expect(existsSync(join(other, "studio.log")), linked).toBe(false);
    }
  });

  test("keeps waiting for a live daemon that is slow to write its state, as under host load", async () => {
    const dir = workspace();
    const state = await start(fakeDaemon(dir, "setTimeout(ready, 7_000);"), dir);
    try { expect(state.pid).toBeGreaterThan(0); }
    finally { process.kill(state.pid, "SIGKILL"); }
  }, 20_000);
});
