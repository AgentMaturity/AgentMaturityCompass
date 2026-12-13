import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const testHome = () => mkdtempSync(join(tmpdir(), "AMC preview "));
const envFor = (home: string) => ({ HOME: home, PATH: home + ":/usr/bin:/bin:/usr/sbin:/sbin" });

test.skipIf(process.platform === "win32")("the preview launcher separates its runtime, workspace and user state from an existing Studio install", () => {
  const home = testHome();
  const launcher = join(home, "launch-studio.sh");
  const source = readFileSync("scripts/desktop/launch-studio.sh", "utf8")
    .replaceAll("__AMC_STUDIO_OS__", "macpreview").replaceAll("__AMC_NODE_MIN_MAJOR__", "22")
    .replaceAll("__AMC_PACKAGE_NAME__", "amc.tgz").replaceAll("__AMC_PACKAGE_SHA256__", "0".repeat(64));
  writeFileSync(launcher, source);
  const info = execFileSync("/bin/sh", [launcher, "info"], { env: envFor(home), encoding: "utf8" });
  expect(info).toContain("AMC_SETUP_DONE=0");
  expect(info).toContain("AMC_WORKSPACE_DIR=" + home + "/Library/Application Support/Agent Maturity Compass Preview/workspace");
  expect(info).toContain("AMC_RUNTIME_DIR=" + home + "/runtime");
  expect(info).not.toContain("/Agent Maturity Compass/");
  const missing = spawnSync("/bin/sh", [launcher, "workspace"], { env: envFor(home), encoding: "utf8" });
  expect(missing.status).toBe(1);
  expect(missing.stdout).toContain("AMC_ERROR=");
  expect(missing.stdout).not.toContain("AMC_SESSION=");
});

const app = process.env.AMC_PREVIEW_TEST_APP;
if (app && process.platform === "darwin") test("bundled AMC can start, sign, restart and refuse a different recorder on a fresh Mac profile", async () => {
  const home = testHome(), vault = join(home, "test-credentials");
  mkdirSync(vault, { mode: 0o700 });
  // An isolated stand-in for macOS Keychain. Never read or modify the user's Keychain in this test.
  writeFileSync(join(home, "security"), `#!/bin/sh
dir="$HOME/test-credentials"
if [ "$1" = "-i" ]; then
  read -r cmd u a account s service w secret
  printf '%s' "$secret" > "$dir/$service.$account"
elif [ "$1" = find-generic-password ] && [ -f "$dir/$5.$3" ]; then
  cat "$dir/$5.$3"
else exit 44
fi
`, { mode: 0o700 });
  const port = 33292, base = "http://127.0.0.1:" + port;
  const launcher = join(app, "Contents/Resources/launch-studio.sh");
  const run = (mode: string, setup = false) => {
    const result = spawnSync("/bin/sh", [launcher, mode], { cwd: home, env: { ...envFor(home),
      AMC_STUDIO_PORT: String(port), AMC_HOST_PORT: String(port), AMC_GATEWAY_PORT: "33290",
      AMC_PROXY_PORT: "33291", AMC_DASHBOARD_PORT: "34293", AMC_METRICS_PORT: "39564",
      ...(setup ? { AMC_PREVIEW_NEW_WORKSPACE: "1" } : {}) }, encoding: "utf8", timeout: 210_000 });
    const field = (key: string) => (result.stdout ?? "").split("\n").find(l => l.startsWith(key + "="))?.slice(key.length + 1);
    if (result.error) throw result.error;
    return { status: result.status, field };
  };
  const start = (setup = false) => {
    const { field, status } = run("workspace", setup);
    if (status !== 0) throw new Error(`${field("AMC_ERROR") ?? "Launcher failed"} (${home})`);
    expect(field("AMC_STUDIO_URL")).toBe(base + "/console/");
    expect(!!field("AMC_SESSION")).toBe(true);
    expect(field("AMC_RECORDER")).toMatch(/^[0-9a-f]{64}$/);
    return { session: field("AMC_SESSION")!, pin: field("AMC_RECORDER")! };
  };
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const browser = await (process.env.AMC_PREVIEW_WEBKIT ? webkit : chromium).launch({ headless: true });
  try {
    expect(run("workspace").field("AMC_ERROR")).toContain("Set Up My Workspace");
    const { session, pin } = start(true);
    const page = await browser.newPage({ viewport: { width: 1320, height: 850 }, serviceWorkers: "block" });
    const snap = async (step: string) => {
      const out = process.env.AMC_PREVIEW_SCREENSHOTS;
      if (out) await page.screenshot({ path: join(out, step + ".png"), fullPage: true });
    };
    await page.context().addCookies([{ url: base, name: "amc_session", value: session, httpOnly: true }]);
    await page.goto(base + "/console/a4?try=1");
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click({ timeout: 15_000 });
    await check(page.locator("[data-trial-station]")).toHaveCount(8, { timeout: 20_000 });
    await snap("welcome");
    await page.locator('[data-trial-station="health"]').click();
    await page.locator("#trialPack").selectOption("digital-health-record");
    await click("Use this example");
    await click("Save and choose a model");
    await page.locator("#trialProvider").selectOption("stub", { timeout: 25_000 });
    await click("Review this run");
    await click("Run sample");
    await check(page.locator("#trialResult")).toContainText("Sample reply", { timeout: 60_000 });
    await check(page.locator("#trialReceipt")).toContainText("Signature checked");
    await snap("sample");
    const download = async () => {
      const [file] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), click("Save evidence")]);
      const code = await page.getByLabel("Run check code").inputValue();
      const { verifyRunCode } = await import("../src/attest/runManifestVerification.js");
      return verifyRunCode(JSON.parse(readFileSync(await file.path(), "utf8")), code).run;
    };
    await download();
    if (process.env.AMC_A4_LLAMA_MODEL) {
      await click("Try another run");
      await page.locator("#trialProvider").selectOption("llamacpp");
      await click("Find local models");
      await page.locator("select#trialModel").selectOption(process.env.AMC_A4_LLAMA_MODEL);
      await click("Review this run");
      await click("Send and run once");
      await check(page.locator("#trialResult")).toContainText("Model reply", { timeout: 90_000 });
      await check(page.locator("#trialReceipt")).toContainText("4 of 4 run checks passed");
      await snap("model");
      expect((await download()).trial?.connection).toBe("local");
    }
    await page.close();
    expect(run("stop").status).toBe(0);
    expect(start().pin).toBe(pin);
    expect(run("stop").status).toBe(0);
    const key = readdirSync(vault).find(file => file.startsWith("amc-monitor."));
    expect(key).toBeTruthy();
    writeFileSync(join(vault, key!), "0".repeat(64));
    const changed = run("workspace", true);
    expect(changed.status).toBe(1);
    expect(changed.field("AMC_ERROR")).toMatch(/recorder/i);
    expect(!!changed.field("AMC_SESSION")).toBe(false);
    const log = readFileSync(run("info").field("AMC_LOG_FILE")!, "utf8");
    for (const name of readdirSync(vault)) expect(!log.includes(readFileSync(join(vault, name), "utf8"))).toBe(true);
    expect(!log.includes(session)).toBe(true);
  } finally {
    await browser.close();
    run("stop");
  }
}, 600_000);
