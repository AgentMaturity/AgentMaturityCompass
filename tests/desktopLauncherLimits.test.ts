import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { afterEach, expect, test } from "vitest";
import { desktopFile } from "../scripts/desktop/files.mjs";

// The desktop launchers' time limits, signal handling and wording (site report S-05, S-10, S-14, S-15, S-16), run
// headless against stubs: no window, no Keychain, no network.

const dirs: string[] = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitFor = async (check: () => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((done) => setTimeout(done, 100))) if (check()) return true;
  return check();
};

function box(studioOs: "mac" | "macpreview" | "linux" = "mac") {
  const dir = mkdtempSync(join(tmpdir(), "amc-launcher-limits-"));
  dirs.push(dir);
  const stubs = join(dir, "stubs");
  mkdirSync(stubs);
  writeFileSync(join(dir, "amc.tgz"), "packaged amc");
  const digest = createHash("sha256").update("packaged amc").digest("hex");
  const script = join(dir, "launch-studio.sh");
  writeFileSync(script, desktopFile("launch-studio.sh", { STUDIO_OS: studioOs, PACKAGE_NAME: "amc.tgz", PACKAGE_SHA256: digest, NODE_MIN_MAJOR: 20 }));
  const support = join(dir, "support");
  const log = () => readFileSync(join(support, "Logs", "studio-launcher.log"), "utf8");
  const start = (mode: string, env: Record<string, string> = {}) => {
    const child = spawn("/bin/sh", [script, mode], {
      env: { HOME: join(dir, "home"), PATH: `${stubs}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin`, AMC_STUDIO_SUPPORT_DIR: support, ...env },
      stdio: ["ignore", "pipe", "ignore"]
    });
    children.push(child);
    let out = "";
    child.stdout.on("data", (chunk) => { out += String(chunk); });
    const done = new Promise<{ status: number | null; lines: string[] }>((finish) =>
      child.on("close", (status) => finish({ status, lines: out.trim().split("\n") })));
    return { child, done };
  };
  return { dir, stubs, support, log, start };
}

test.skipIf(process.platform === "win32")("S-05: an npm that never finishes is stopped at the time limit, with its children, and the app is told why", async () => {
  const b = box();
  const pidFile = join(b.dir, "npm-child.pid");
  writeFileSync(join(b.stubs, "npm"), `#!/bin/sh\nsleep 600 &\necho $! >"${pidFile}"\nwait\n`, { mode: 0o755 });
  const run = await b.start("workspace", { AMC_LAUNCHER_INSTALL_LIMIT: "2" }).done;
  expect(run.status).toBe(1);
  expect(run.lines.at(-1)).toBe(`AMC_ERROR=Installing AMC took longer than 2 seconds, so it was stopped. On first launch AMC downloads its parts from the internet. Check the network connection, then click Retry. Details are in ${join(b.support, "Logs", "studio-launcher.log")}.`);
  expect(await waitFor(() => !alive(Number(readFileSync(pidFile, "utf8"))), 3_000)).toBe(true);
  // npm's own network limits are set too, so one request cannot wait for the whole budget.
  expect(readFileSync(resolve("scripts/desktop/launch-studio.sh"), "utf8")).toContain("--fetch-timeout=30000 --fetch-retries=2");
}, 30_000);

test.skipIf(process.platform === "win32")("S-05/S-14: stopping the launcher during the install (the app quitting) stops npm and everything under it", async () => {
  const b = box();
  const pidFile = join(b.dir, "npm-child.pid");
  writeFileSync(join(b.stubs, "npm"), `#!/bin/sh\nsleep 600 &\necho $! >"${pidFile}"\nwait\n`, { mode: 0o755 });
  const { child, done } = b.start("workspace");
  expect(await waitFor(() => existsSync(pidFile))).toBe(true);
  const npmChild = Number(readFileSync(pidFile, "utf8"));
  child.kill("SIGTERM");
  const run = await done;
  expect(run.status).toBe(143);
  expect(run.lines.some((line) => line.startsWith("AMC_STUDIO_URL="))).toBe(false);
  expect(await waitFor(() => !alive(npmChild), 3_000)).toBe(true);
  expect(b.log()).toContain("Stopped before it finished");
}, 30_000);

function installedRuntime(b: ReturnType<typeof box>) {
  const runtime = join(b.support, "runtime");
  mkdirSync(join(runtime, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(runtime, "package.sha256"), `${createHash("sha256").update("packaged amc").digest("hex")}\n`);
  return runtime;
}

test.skipIf(process.platform === "win32")("S-14: stopping the launcher while amc up runs leaves no Studio behind", async () => {
  const b = box();
  const runtime = installedRuntime(b);
  const daemonPid = join(b.dir, "daemon.pid");
  writeFileSync(join(b.dir, "daemon.sh"), "while :; do sleep 1; done\n");
  // amc up starts a Studio daemon (its command line names _studio-daemon) and is still busy when the signal comes.
  writeFileSync(join(runtime, "node_modules", ".bin", "amc"), `#!/bin/sh
if [ "$1" = up ]; then
  sh "${join(b.dir, "daemon.sh")}" _studio-daemon &
  mkdir -p .amc/studio; printf '{"pid":%s}' "$!" > .amc/studio/state.json; echo $! >"${daemonPid}"
  sleep 600
fi
[ "$1" = down ] && kill "$(cat "${daemonPid}")"
exit 0
`, { mode: 0o755 });
  const { child, done } = b.start("demo");
  expect(await waitFor(() => existsSync(daemonPid))).toBe(true);
  const daemon = Number(readFileSync(daemonPid, "utf8"));
  child.kill("SIGTERM");
  expect((await done).status).toBe(143);
  expect(await waitFor(() => !alive(daemon), 5_000)).toBe(true);
}, 30_000);

for (const exits of [true, false]) {
  test.skipIf(process.platform === "win32")(`switching to demo ${exits ? "waits for a slow exit" : "refuses a still-running Studio"} after down clears state`, async () => {
    const b = box();
    const runtime = installedRuntime(b);
    const workspace = join(b.support, "workspace");
    const state = join(workspace, ".amc/studio/state.json");
    mkdirSync(dirname(state), { recursive: true });
    const daemon = spawn(process.execPath, ["-e", `setInterval(() => {
      if (require("node:fs").existsSync("released")) process.exit(0);
    }, 10)`, "_studio-daemon"], { cwd: workspace });
    children.push(daemon);
    writeFileSync(state, JSON.stringify({ pid: daemon.pid }));
    // down removes the state before the process exits. The new Studio must not race that process.
    writeFileSync(join(runtime, "node_modules", ".bin", "amc"), `#!/bin/sh
if [ "$1" = down ]; then mv .amc/studio/state.json .amc/studio/stopping; exit $?; fi
if [ "$1" = up ]; then
  if kill -0 "$OLD_PID" 2>/dev/null; then echo early; else echo ready; fi > "$TEST_ROOT/attempt"
fi
`, { mode: 0o755 });
    // Advance the launcher's one-second polls quickly without touching its watchdog.
    writeFileSync(join(b.stubs, "sleep"), `#!/bin/sh
if [ "$1" != 1 ]; then exec /bin/sleep "$@"; fi
echo tick >> "$TEST_ROOT/polls"
if [ "$SLOW_EXIT" = yes ] && [ "$(wc -l < "$TEST_ROOT/polls")" -eq 16 ]; then
  : > "$TEST_ROOT/support/workspace/released"
fi
exec /bin/sleep 0.02
`, { mode: 0o755 });
    const env = { OLD_PID: String(daemon.pid), TEST_ROOT: b.dir, SLOW_EXIT: exits ? "yes" : "no" };
    const run = await b.start("demo", env).done;
    expect(existsSync(state)).toBe(false);
    const attempt = join(b.dir, "attempt");
    if (exits) {
      expect(run.status).toBe(0);
      expect(readFileSync(attempt, "utf8").trim()).toBe("ready");
    } else {
      expect(run.status).toBe(1);
      expect(run.lines.at(-1)).toMatch(/^AMC_ERROR=.*still stopping/);
      for (const mode of ["stop", "demo", "workspace"]) {
        const again = await b.start(mode, env).done;
        expect(again.status).toBe(1);
        expect(again.lines.at(-1)).toMatch(/^AMC_ERROR=.*still stopping/);
      }
      expect(existsSync(attempt)).toBe(false);
      expect(alive(daemon.pid!)).toBe(true);
      // Reproduce an interrupted down which left the original daemon in state. Only an
      // explicit Stop may retry it, and only after checking the live state independently.
      writeFileSync(state, JSON.stringify({ pid: daemon.pid }));
      expect((await b.start("demo", env).done).status).toBe(1);
      expect((await b.start("stop", env).done).status).toBe(1);
      expect(existsSync(state)).toBe(false);
      writeFileSync(join(workspace, "released"), "");
      expect(await waitFor(() => !alive(daemon.pid!))).toBe(true);
      expect((await b.start("demo", env).done).status).toBe(0);
      expect(readFileSync(attempt, "utf8").trim()).toBe("ready");
    }
  }, 30_000);
}

test.skipIf(process.platform === "win32")("an unavailable process check cannot discard live state or confirm a stop", async () => {
  const b = box();
  const runtime = installedRuntime(b);
  const state = join(b.support, "workspace/.amc/studio/state.json");
  mkdirSync(dirname(state), { recursive: true });
  const daemon = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)", "_studio-daemon"]);
  children.push(daemon);
  writeFileSync(state, JSON.stringify({ pid: daemon.pid }));
  writeFileSync(join(runtime, "node_modules", ".bin", "amc"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(b.stubs, "ps"), "#!/bin/sh\nexit 126\n", { mode: 0o755 });
  const result = await b.start("stop").done;
  expect(result.status).toBe(1);
  expect(result.lines.at(-1)).toMatch(/^AMC_ERROR=.*check.*process/);
  expect(JSON.parse(readFileSync(state, "utf8")).pid).toBe(daemon.pid);
  expect(alive(daemon.pid!)).toBe(true);
});

test.skipIf(process.platform === "win32")("a stop during package verification blocks the overlapping switch", async () => {
  const b = box();
  const runtime = installedRuntime(b);
  const studio = join(b.support, "workspace/.amc/studio");
  mkdirSync(studio, { recursive: true });
  const daemon = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)", "_studio-daemon"]);
  children.push(daemon);
  writeFileSync(join(studio, "state.json"), JSON.stringify({ pid: daemon.pid }));
  // Another launcher begins waiting and down clears state after this launcher's first check.
  writeFileSync(join(b.stubs, "node"), `#!/bin/sh
if [ "$1" = --version ]; then
  mkdir "$TEST_STUDIO/.launcher-stopping-$OLD_PID"
  mv "$TEST_STUDIO/state.json" "$TEST_STUDIO/stopping"
fi
exec "$REAL_NODE" "$@"
`, { mode: 0o755 });
  writeFileSync(join(runtime, "node_modules", ".bin", "amc"), '#!/bin/sh\ntouch "$TEST_STUDIO/attempt"\n', { mode: 0o755 });
  const result = await b.start("demo", { REAL_NODE: process.execPath, OLD_PID: String(daemon.pid), TEST_STUDIO: studio }).done;
  expect(existsSync(join(studio, "stopping"))).toBe(true);
  expect(result.lines.at(-1)).toMatch(/^AMC_ERROR=.*still stopping/);
  expect(result.status).toBe(1);
  expect(existsSync(join(studio, "attempt"))).toBe(false);
});

test.skipIf(process.platform === "win32")("a second Stop cannot forget a live daemon when the first Stop clears state", async () => {
  const b = box();
  const runtime = installedRuntime(b);
  const daemon = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)", "_studio-daemon"]);
  children.push(daemon);
  const studio = join(b.support, "workspace/.amc/studio");
  const marker = join(studio, ".launcher-stopping-" + daemon.pid);
  mkdirSync(marker, { recursive: true });
  writeFileSync(join(studio, "state.json"), JSON.stringify({ pid: daemon.pid }));
  // The second launcher has just read matching state. The first down now removes it.
  writeFileSync(join(b.stubs, "node"), `#!/bin/sh
if [ "$3" = "$TEST_STUDIO/state.json" ] && [ -f "$3" ]; then
  "$REAL_NODE" "$@" && mv "$3" "$TEST_STUDIO/stopping"
  exit $?
fi
exec "$REAL_NODE" "$@"
`, { mode: 0o755 });
  writeFileSync(join(runtime, "node_modules", ".bin", "amc"), '#!/bin/sh\ntouch "$TEST_STUDIO/attempt"\n', { mode: 0o755 });
  const env = { REAL_NODE: process.execPath, TEST_STUDIO: studio };
  const result = await b.start("stop", env).done;
  expect(existsSync(join(studio, "stopping"))).toBe(true);
  expect.soft(result.status).toBe(1);
  expect.soft(result.lines.at(-1)).toMatch(/^AMC_ERROR=.*still stopping/);
  expect.soft(existsSync(marker)).toBe(true);
  expect((await b.start("demo", env).done).status).toBe(1);
  expect(existsSync(join(studio, "attempt"))).toBe(false);
  expect(alive(daemon.pid!)).toBe(true);
});

test.skipIf(process.platform === "win32")("Stop cannot confirm shutdown with missing launcher tools and live state", async () => {
  const b = box();
  // No install and no Studio is a harmless first-run stop.
  expect((await b.start("stop").done).status).toBe(0);
  const state = join(b.support, "workspace/.amc/studio/state.json");
  const daemon = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)", "_studio-daemon"]);
  children.push(daemon);
  mkdirSync(dirname(state), { recursive: true });
  writeFileSync(state, JSON.stringify({ pid: daemon.pid }));
  const missing = await b.start("stop").done;
  expect.soft(missing.status).toBe(1);
  expect.soft(missing.lines.at(-1)).toMatch(/^AMC_ERROR=.*cannot stop Studio/);
  expect(existsSync(state)).toBe(true);
  const runtime = installedRuntime(b);
  writeFileSync(join(runtime, "node_modules", ".bin", "amc"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(b.stubs, "node"), "#!/bin/sh\nexit 126\n", { mode: 0o755 });
  const unreadable = await b.start("stop").done;
  expect.soft(unreadable.status).toBe(1);
  expect.soft(unreadable.lines.at(-1)).toMatch(/^AMC_ERROR=.*check.*Studio/);
  expect(existsSync(state)).toBe(true);
  expect(alive(daemon.pid!)).toBe(true);
});

test.skipIf(process.platform === "win32")("Preview preserves a live shutdown marker if it cannot inspect the working folder", async () => {
  const b = box("macpreview");
  const daemon = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)", "_studio-daemon"]);
  children.push(daemon);
  const marker = join(b.support, "workspace/.amc/studio/.launcher-stopping-" + daemon.pid);
  mkdirSync(marker, { recursive: true });
  writeFileSync(join(b.stubs, "lsof"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const result = await b.start("stop").done;
  expect(result.status).toBe(1);
  expect(result.lines.at(-1)).toMatch(/^AMC_ERROR=.*check.*process/);
  expect(existsSync(marker)).toBe(true);
  expect(alive(daemon.pid!)).toBe(true);
});

test.skipIf(process.platform === "win32")("Linux confirms Stop only when the launcher succeeds", () => {
  const b = box("linux");
  const wrapper = join(b.dir, "amc-studio.sh");
  writeFileSync(wrapper, desktopFile("amc-studio-linux.sh", {}));
  const stop = () => spawnSync("/bin/sh", [wrapper, "--stop"], { encoding: "utf8", timeout: 5000 });
  writeFileSync(join(b.dir, "launch-studio.sh"), 'echo "AMC_ERROR=Studio is still stopping"\nexit 1\n');
  const failure = stop();
  expect(failure.status).toBe(1);
  expect(failure.stdout).toContain("Studio is still stopping");
  expect(failure.stdout).not.toContain("AMC is stopped.");
  writeFileSync(join(b.dir, "launch-studio.sh"), "exit 0\n");
  const success = stop();
  expect(success.status).toBe(0);
  expect(success.stdout).toContain("AMC is stopped.");
});

test.skipIf(process.platform === "win32")("S-14: a port held by another AMC Studio is named as AMC, and amc is named only when it is on PATH", async () => {
  const b = box();
  const runtime = installedRuntime(b);
  writeFileSync(join(runtime, "node_modules", ".bin", "amc"), "#!/bin/sh\n[ \"$1\" = up ] && exit 1\nexit 0\n", { mode: 0o755 });
  const holder = spawn(process.execPath, ["-e", "const s = require('node:net').createServer().listen(0, '127.0.0.1', () => console.log(s.address().port))", "_studio-daemon"], { stdio: ["ignore", "pipe", "ignore"] });
  children.push(holder);
  const port = await new Promise<string>((done) => holder.stdout!.once("data", (chunk) => done(String(chunk).trim())));
  const ports = Object.fromEntries(["AMC_STUDIO_PORT", "AMC_HOST_PORT", "AMC_GATEWAY_PORT", "AMC_PROXY_PORT", "AMC_DASHBOARD_PORT", "AMC_METRICS_PORT"].map((name) => [name, port]));
  writeFileSync(join(b.stubs, "amc"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const withAmc = await b.start("demo", ports).done;
  expect(withAmc.lines.at(-1)).toBe(`AMC_ERROR=AMC could not start because another AMC Studio on this Mac already uses port ${port}, probably one started from a terminal. To stop it, type amc down in Terminal in the folder where it was started, then click Retry.`);
  // Finder's PATH has no amc unless one is installed in the folders the launcher adds; the test replaces those folders,
  // so this half runs on every machine.
  rmSync(join(b.stubs, "amc"));
  const withoutAmc = await b.start("demo", { ...ports, AMC_LAUNCHER_FALLBACK_PATH: "" }).done;
  expect(withoutAmc.lines.at(-1)).toContain("Stop that Studio, or quit the program that started it, then click Retry.");
  expect(withoutAmc.lines.at(-1)).not.toContain("amc down");

  // No lsof (minimal Linux): ss names the owner, and with neither the message does not guess which kind it is.
  writeFileSync(join(b.stubs, "lsof"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(b.stubs, "ss"), `#!/bin/sh\necho 'LISTEN 0 511 127.0.0.1:${port} 0.0.0.0:* users:(("node",pid=${holder.pid},fd=20))'\n`, { mode: 0o755 });
  const bySs = await b.start("demo", { ...ports, AMC_LAUNCHER_FALLBACK_PATH: "" }).done;
  expect(bySs.lines.at(-1)).toContain(`another AMC Studio on this Mac already uses port ${port}`);
  writeFileSync(join(b.stubs, "ss"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const unknown = await b.start("demo", { ...ports, AMC_LAUNCHER_FALLBACK_PATH: "" }).done;
  expect(unknown.lines.at(-1)).toBe(`AMC_ERROR=AMC could not start because another program on this Mac uses port ${port} (it may be another AMC Studio), which AMC needs. Quit that program or stop that Studio, then click Retry.`);
}, 30_000);

test.skipIf(process.platform === "win32")("S-16: on Linux the launcher keeps its data under XDG_DATA_HOME and --add-to-menu installs a .desktop file with the icons", async () => {
  const dir = mkdtempSync(join(tmpdir(), "amc-linux-menu-"));
  dirs.push(dir);
  const app = join(dir, "amc 1.2.0 linux");
  for (const size of [48, 128, 256, 512]) {
    mkdirSync(join(app, "icons", "hicolor", `${size}x${size}`, "apps"), { recursive: true });
    writeFileSync(join(app, "icons", "hicolor", `${size}x${size}`, "apps", "agent-maturity-compass-studio.png"), `png ${size}`);
  }
  writeFileSync(join(app, "amc-studio.sh"), desktopFile("amc-studio-linux.sh", {}), { mode: 0o755 });
  const data = join(dir, "data");
  const added = spawnSync("/bin/sh", [join(app, "amc-studio.sh"), "--add-to-menu"], { env: { HOME: dir, XDG_DATA_HOME: data, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
  expect(added.status, added.stderr).toBe(0);
  const entry = readFileSync(join(data, "applications", "agent-maturity-compass-studio.desktop"), "utf8");
  expect(entry.split("\n")).toEqual(expect.arrayContaining([
    "[Desktop Entry]", "Type=Application", "Name=AMC", `Exec="${app}/amc-studio.sh"`,
    "Icon=agent-maturity-compass-studio", "Terminal=true"
  ]));
  for (const size of [48, 128, 256, 512]) {
    expect(readFileSync(join(data, "icons", "hicolor", `${size}x${size}`, "apps", "agent-maturity-compass-studio.png"), "utf8")).toBe(`png ${size}`);
  }
  expect(statSync(join(data, "applications", "agent-maturity-compass-studio.desktop")).mode & 0o777).toBe(0o644);
  // A folder whose path a quoted Exec value cannot hold is refused, not written half-escaped.
  const odd = join(dir, "a$b");
  mkdirSync(odd);
  writeFileSync(join(odd, "amc-studio.sh"), desktopFile("amc-studio-linux.sh", {}), { mode: 0o755 });
  const refused = spawnSync("/bin/sh", [join(odd, "amc-studio.sh"), "--add-to-menu"], { env: { HOME: dir, XDG_DATA_HOME: join(dir, "data2"), PATH: "/usr/bin:/bin" }, encoding: "utf8" });
  expect(refused.status).toBe(1);
  expect(existsSync(join(dir, "data2", "applications"))).toBe(false);

  // The shared launcher on Linux: its data under XDG_DATA_HOME, words for "this computer", no Keychain.
  const b = box("linux");
  const linux = spawnSync("/bin/sh", [join(b.dir, "launch-studio.sh"), "info"], { env: { HOME: dir, XDG_DATA_HOME: data, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
  expect(linux.stdout).toContain(`AMC_WORKSPACE_DIR=${join(data, "agent-maturity-compass", "workspace")}`);
  expect(linux.stdout).toContain(`AMC_LOG_FILE=${join(data, "agent-maturity-compass", "Logs", "studio-launcher.log")}`);
});

// No PowerShell host runs here or in CI: these pin the generated Windows text. Untested on a real Windows machine.
test("S-15: the Windows launcher uses the app's ports, checks Node, starts your own workspace and adds a shortcut with the AMC icon", () => {
  const ps1 = desktopFile("studio-windows.ps1", { PACKAGE_NAME: "amc.tgz", PACKAGE_SHA256: "a".repeat(64), NODE_MIN_MAJOR: 20 });
  expect(ps1).toContain('AMC_STUDIO_PORT = "3232"');
  expect(ps1).not.toMatch(/:3212\b|"3212"/);
  expect(ps1).toContain("$NodeMinMajor = 20");
  expect(ps1).toContain("AMC needs Node.js $NodeMinMajor or newer, and the one found on this computer is Node.js $NodeVersion ($($Node.Source))");
  expect(ps1).toContain("param([switch]$Demo, [switch]$Stop, [switch]$NoShortcut, [switch]$Account, [switch]$StartWithComputer, [switch]$NotWithComputer, [switch]$AtLogin)");
  // The helper opens the chat and keeps its link. The launcher asks for a password only when a named owner is needed.
  expect(ps1).toContain("& node $StartLink open $RuntimeDir $Port\n  if ($LASTEXITCODE -eq 4) {");
  expect(ps1.match(/Start-Process \$Url/g)).toHaveLength(1);
  expect(ps1).toContain('/w/demo/console/"\n    Start-Process $Url');
  // Starting with the computer: only after the first start, and then it opens nothing and asks nothing.
  expect(ps1).toContain('if (-not $WasOpened) { throw "Open AMC once. Then it can start with this computer." }');
  expect(ps1).toContain('Save-Shortcut $StartupLink " -AtLogin"');
  expect(ps1.indexOf("if ($AtLogin -and -not $WasOpened) { exit 0 }")).toBeLessThan(ps1.indexOf("\n  Install-Runtime\n"));
  expect(ps1.indexOf("if ($AtLogin) { exit 0 }\n    $Port")).toBeGreaterThan(0);
  // It starts only what is installed, and records that AMC would update wait for the person.
  const install = ps1.slice(ps1.indexOf("function Install-Runtime"), ps1.indexOf("$Npm = "));
  expect(install).toMatch(/if \(\$AtLogin\) \{ Write-Log "AMC did not start with the computer, because this folder holds another version[^\n]+; exit 0 \}\n/);
  expect(ps1.slice(ps1.indexOf("$Review.Split("), ps1.indexOf("$env:AMC_UPDATE_REVIEW = $Digest"))).toMatch(/if \(\$AtLogin\) \{ Write-Log [^\n]+\$Message"; exit 0 \}/);
  expect(ps1).toContain('if (Test-Path -LiteralPath $StartupLink) { Save-Shortcut $StartupLink " -AtLogin" }');
  expect(ps1).toContain("Remove-Item -LiteralPath $StartupLink -Force");
  expect(ps1).toContain('Start-Studio $WorkspaceDir @()');
  expect(ps1).toContain("& $AmcBin user init --username $UserName");
  expect(ps1).toContain('$Shortcut.IconLocation = "$(Join-Path $PSScriptRoot "amc-studio.ico"),0"');
  expect(ps1).toContain("& taskkill.exe /PID $ProcessId /T /F");
  expect(ps1).toContain("$script:Child.WaitForExit($Seconds * 1000)");
  expect(ps1).toContain('"--fetch-timeout=30000", "--fetch-retries=2"');
  expect(ps1).toContain('$Owner.CommandLine.Contains("_studio-daemon")');
  // amc up and npm get an empty input, so a first-run question cannot wait unseen for a key (output goes to the log).
  expect(ps1).toContain('Set-Content -LiteralPath $In -Value "" -NoNewline');
  expect(ps1).toContain("-RedirectStandardInput $In -RedirectStandardOutput $Out -RedirectStandardError $Err");
  // The Start menu shortcut goes through the .cmd file, whose pause keeps a problem's words on screen.
  const packager = readFileSync(resolve("scripts/package-desktop-installers.mjs"), "utf8");
  expect(packager).toContain('const studioWindowsCmdName = "Open AMC.cmd";');
  expect(packager).toContain("if errorlevel 1 (pause & exit /b 1)");
  expect(ps1).toContain("$Shortcut.TargetPath = $env:ComSpec");
  expect(ps1).toContain('$Shortcut.Arguments = "/c `"`"$(Join-Path $PSScriptRoot "Open AMC.cmd")`"$Word`""');
  expect(ps1).not.toContain("powershell.exe");
  // Every placeholder is filled, and no step tells a launcher user to type amc unless amc is on PATH.
  expect(ps1).not.toMatch(/__AMC_[A-Z0-9_]+__/);
  expect(ps1).toContain('if (Get-Command amc -ErrorAction SilentlyContinue) { "To stop it, type amc down');
  expect(() => desktopFile("studio-windows.ps1", { PACKAGE_NAME: 'x" ; calc', PACKAGE_SHA256: "a", NODE_MIN_MAJOR: 20 })).toThrow(/unsafe/);
});

test("S-10: every installer and launcher states the one Node rule from package.json engines", () => {
  const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as { engines: { node: string } };
  expect(pkg.engines.node).toBe(">=20");
  const sources = ["scripts/package-desktop-installers.mjs", "scripts/desktop/launch-studio.sh", "scripts/desktop/studio-windows.ps1"]
    .map((path) => readFileSync(resolve(path), "utf8")).join("\n");
  expect(sources).not.toMatch(/Node\.js 22 or 24/);
  expect(readFileSync(resolve("scripts/package-desktop-installers.mjs"), "utf8")).toContain("Node.js ${nodeMajor} or newer");
});

test.skipIf(process.platform === "win32")("Linux shows the check, start and actual local address in order, and hands only the demo to the browser", () => {
  const b = box("linux");
  const wrapper = join(b.dir, "amc-studio.sh");
  writeFileSync(wrapper, desktopFile("amc-studio-linux.sh", {}));
  writeFileSync(join(b.stubs, "xdg-open"), '#!/bin/sh\nprintf "%s" "$1" >"$HOME/opened"\n', {mode:0o755});
  const start = (url: string, ...words: string[]) => {
    writeFileSync(join(b.dir, "launch-studio.sh"), 'echo "AMC_STATUS=Starting the record book"\necho "AMC_NO_ACCOUNT=1"\necho "AMC_STUDIO_URL=$ADDRESS"\n');
    return spawnSync("/bin/sh", [wrapper, ...words], {env:{ HOME:b.dir, ADDRESS:url, PATH:b.stubs + ":/usr/bin:/bin" }, encoding:"utf8"});
  };
  expect(start("https://example.invalid/w/demo/console/", "--demo").status).toBe(1);
  expect(existsSync(join(b.dir,"opened"))).toBe(false);
  const url = "http://127.0.0.1:49129/console/";
  const opened = start(url);
  expect(opened.status).toBe(0);
  expect(opened.stdout).toContain("Starting AMC\nChecking AMC on this computer\nStarting the record book\nAMC is running at " + url);
  expect(opened.stdout).toContain("sh ./amc-studio.sh --account");
  expect(existsSync(join(b.dir,"opened"))).toBe(false);
  const demo = "http://127.0.0.1:49129/w/demo/console/";
  expect(start(demo, "--demo").status).toBe(0);
  expect(readFileSync(join(b.dir,"opened"),"utf8")).toBe(demo);
});

test.skipIf(process.platform === "win32")("Linux opens the chat without a password, and asks for an owner only when the workspace needs one", async () => {
  const b = box("linux");
  const runtime = installedRuntime(b);
  const did = join(b.dir, "did"), codes = join(b.dir, "codes"), state = join(b.dir, "state");
  writeFileSync(join(runtime, "node_modules", ".bin", "amc"), `#!/bin/sh\necho "amc $1 $2" >>"${did}"\n`, { mode: 0o755 });
  // Stands in for the helper: it notes the request and answers with the next exit code.
  writeFileSync(join(b.dir, "startLink.mjs"), `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
if (process.argv[2] === "state") process.stdout.write(readFileSync(${JSON.stringify(state)}, "utf8"));
else {
  appendFileSync(${JSON.stringify(did)}, process.argv[2] + " " + process.argv[4] + "\\n");
  const [now, ...later] = readFileSync(${JSON.stringify(codes)}, "utf8").split(" ");
  writeFileSync(${JSON.stringify(codes)}, later.join(" "));
  process.exitCode = Number(now);
}
`);
  // A session of its own has no terminal, so nothing is written into the terminal of whoever runs this test.
  const start = async (mode: string, answers: string, who: string, env: Record<string, string> = {}) => {
    for (const [file, text] of [[did, ""], [codes, answers], [state, who]] as const) writeFileSync(file, text);
    const child = spawn("/bin/sh", [join(b.dir, "launch-studio.sh"), mode], { detached: true, stdio: ["ignore", "pipe", "ignore"],
      env: { HOME: b.dir, PATH: `${b.stubs}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin`, AMC_STUDIO_SUPPORT_DIR: b.support, AMC_STUDIO_PORT: "49131", ...env } });
    children.push(child);
    let out = "";
    child.stdout.on("data", (chunk) => { out += String(chunk); });
    const status = await new Promise<number | null>((finish) => child.on("close", finish));
    return { status, out, did: readFileSync(did, "utf8").trim().split("\n").filter((line) => line !== "amc up --no-open") };
  };
  const first = await start("workspace", "0", "first");
  expect(first).toMatchObject({ status: 0, did: ["open 49131"] });
  expect(first.out).toContain("AMC_NO_ACCOUNT=1\n");
  expect(first.out).toContain("AMC_STUDIO_URL=http://127.0.0.1:49131/console/\n");
  const named = await start("workspace", "4 0", "owner");
  expect(named).toMatchObject({ status: 0, did: ["open 49131", "amc user init", "open 49131"] });
  expect(named.out).not.toContain("AMC_NO_ACCOUNT");
  // It asks for an owner once, not forever, and never after another problem.
  expect(await start("workspace", "4 4", "nobody")).toMatchObject({ status: 1, did: ["open 49131", "amc user init", "open 49131"] });
  const closed = await start("workspace", "1", "nobody");
  expect(closed).toMatchObject({ status: 1, did: ["open 49131"] });
  expect(closed.out).toContain("AMC_ERROR=AMC could not open your chat. Stop AMC with amc-studio.sh --stop.");
  // Starting with the computer opens nothing and asks nothing.
  expect(await start("workspace", "4", "nobody", { AMC_AT_LOGIN: "1" })).toMatchObject({ status: 0, did: [] });
  // Records that AMC would update wait until the person opens AMC and reads about it.
  mkdirSync(join(b.support, "workspace", ".amc", "keys"), { recursive: true });
  writeFileSync(join(b.dir, "update.mjs"), 'console.log("digest|AMC will update your records.|Make a copy first.")');
  const waits = await start("workspace", "4", "nobody", { AMC_AT_LOGIN: "1" });
  expect(waits).toMatchObject({ status: 0, out: "" });
  expect(b.log()).toContain("AMC did not start with the computer. Open AMC and read this first: AMC will update your records.\n");
  rmSync(join(b.dir, "update.mjs"));
  mkdirSync(join(b.support, "workspace", ".amc"), { recursive: true });
  writeFileSync(join(b.support, "workspace", ".amc", "users.yaml"), "users: []\n");
  expect(await start("account", "1", "first")).toMatchObject({ status: 0, did: ["amc account"] });
}, 60_000);

test.skipIf(process.platform === "win32")("at sign-in an older folder never puts its AMC over the newer one", async () => {
  const b = box("linux");
  const bin = join(b.support, "runtime", "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "amc"), `#!/bin/sh\necho "$1" >>"${join(b.dir, "calls")}"\n`, { mode: 0o755 });
  writeFileSync(join(b.stubs, "npm"), `#!/bin/sh\necho npm >>"${join(b.dir, "calls")}"\nexit 1\n`, { mode: 0o755 });
  const installed = join(b.support, "runtime", "package.sha256");
  writeFileSync(installed, `${"b".repeat(64)}\n`);
  expect((await b.start("workspace", { AMC_AT_LOGIN: "1" }).done).status).toBe(0);
  expect(existsSync(join(b.dir, "calls"))).toBe(false);
  expect(readFileSync(installed, "utf8")).toBe(`${"b".repeat(64)}\n`);
  expect(b.log()).toContain("AMC did not start with the computer, because this folder holds another version than the one in use. Open AMC.");
  // Opened by the person, the folder installs its version.
  expect((await b.start("workspace").done).status).toBe(1);
  expect(readFileSync(join(b.dir, "calls"), "utf8")).toBe("npm\n");
}, 30_000);

test.skipIf(process.platform === "win32")("Linux starts AMC with the computer after its first start, and stops doing it", () => {
  const b = box("linux");
  const wrapper = join(b.dir, "amc-studio.sh");
  const config = join(b.dir, "config");
  const entry = join(config, "autostart", "agent-maturity-compass-studio.desktop");
  writeFileSync(wrapper, desktopFile("amc-studio-linux.sh", {}));
  const node = dirname(realpathSync(process.execPath)), line = `Exec="${b.dir}/amc-studio.sh" --at-login "${node}"`;
  let path = "/usr/bin:/bin";
  const run = (setup: 0 | 1, ...words: string[]) => {
    writeFileSync(join(b.dir, "launch-studio.sh"), `[ "$1" = info ] && { echo AMC_SETUP_DONE=${setup}; exit 0; }\necho "$1 $AMC_AT_LOGIN" >>"$HOME/started"\ncommand -v node >"$HOME/node"\necho AMC_STUDIO_URL=http://127.0.0.1:3232/console/\n`);
    return spawnSync("/bin/sh", [wrapper, ...words], { env: { HOME: b.dir, XDG_CONFIG_HOME: config, PATH: path }, encoding: "utf8", timeout: 10_000 });
  };
  expect(run(0, "--start-with-computer")).toMatchObject({ status: 1, stderr: "Open AMC once. Then it can start with this computer.\n" });
  expect(existsSync(entry)).toBe(false);
  // Nothing happens at sign-in when the workspace is gone or was never made.
  expect(run(0, "--at-login")).toMatchObject({ status: 0, stdout: "", stderr: "" });
  expect(existsSync(join(b.dir, "started"))).toBe(false);
  // Without Node.js nothing could start, so the switch says so.
  expect(run(1, "--start-with-computer")).toMatchObject({ status: 1, stderr: "AMC needs Node.js, and none was found on this computer. Install Node.js from https://nodejs.org, then try again.\n" });
  expect(existsSync(entry)).toBe(false);
  path = `${node}:/usr/bin:/bin`;
  expect(run(1, "--start-with-computer").status).toBe(0);
  expect(readFileSync(entry, "utf8").split("\n")).toEqual(expect.arrayContaining(["[Desktop Entry]", "Type=Application", line, "Terminal=false"]));
  // The desktop runs it without the settings of the shell, and AMC finds the same Node.js. An entry from before has no folder.
  path = "/usr/bin:/bin";
  expect(run(1, "--at-login", node)).toMatchObject({ status: 0, stdout: "", stderr: "" });
  expect(readFileSync(join(b.dir, "node"), "utf8")).toBe(`${node}/node\n`);
  expect(run(1, "--at-login")).toMatchObject({ status: 0, stdout: "", stderr: "" });
  expect(readFileSync(join(b.dir, "started"), "utf8")).toBe("workspace 1\nworkspace 1\n");
  // After an update the person opens AMC from another folder: the entry then names that one. Off stays off.
  path = `${node}:/usr/bin:/bin`;
  const old = readFileSync(entry, "utf8").replace(b.dir, "/old");
  writeFileSync(entry, old);
  expect(run(1).status).toBe(0);
  expect(readFileSync(entry, "utf8").split("\n")).toContain(line);
  writeFileSync(entry, `${old}X-GNOME-Autostart-enabled=false\n`);
  expect(run(1).status).toBe(0);
  expect(readFileSync(entry, "utf8")).toBe(`${old}X-GNOME-Autostart-enabled=false\n`);
  rmSync(entry);
  expect(run(1).status).toBe(0);
  expect(existsSync(entry)).toBe(false);
  expect(run(1, "--start-with-computer").status).toBe(0);
  const other = join(config, "autostart", "other.desktop");
  writeFileSync(other, "kept");
  expect(run(1, "--not-with-computer").status).toBe(0);
  expect(existsSync(entry)).toBe(false);
  expect(readFileSync(other, "utf8")).toBe("kept");
  expect(run(1, "--not-with-computer").status).toBe(0);
  expect(run(1, "--stop", "--demo").status).toBe(2);
});

test.skipIf(process.platform === "win32")("Linux refuses a line break before writing the menu entry", () => {
  const b = box("linux");
  const app = join(b.dir,"雪\nFolder");
  mkdirSync(app);
  const wrapper = join(app,"amc-studio.sh");
  writeFileSync(wrapper,desktopFile("amc-studio-linux.sh",{}));
  const result = spawnSync("/bin/sh",[wrapper,"--add-to-menu"],{env:{HOME:b.dir,PATH:"/usr/bin:/bin"},encoding:"utf8"});
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/folder/i);
  expect(existsSync(join(b.dir,".local","share","icons"))).toBe(false);
});
