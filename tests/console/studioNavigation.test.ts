import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { initUsersConfig } from "../../src/auth/authApi.js";
import { runDiagnostic } from "../../src/diagnostic/runner.js";
import { buildAgentConfig, scaffoldAgent } from "../../src/fleet/registry.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

describe.runIf(process.env.AMC_PUBLIC_TASK_BROWSER === "1")("Studio navigation in Chromium", () => {
  test("a signed-in owner can reach Users actions on a phone and follow both old page addresses", async () => {
    await withStudio(async (page, base) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(base + "/console/users");
      const row = page.locator("#userRows tr").first();
      await row.waitFor();
      for (const action of ["Set roles", "Revoke"]) {
        const button = row.getByRole("button", { name: action });
        const box = (await button.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(375);
        await button.click({ trial: true });
      }
      await page.goto(base + "/console/dashboard");
      expect(new URL(page.url()).pathname).toBe("/console/home");
      const reviews = page.getByRole("link", { name: "My review assignments" });
      const traces = page.getByRole("link", { name: "Investigate project traces" });
      await reviews.waitFor();
      await traces.waitFor();
      expect(await reviews.getAttribute("href")).not.toBe(await traces.getAttribute("href"));
      const a = (await reviews.boundingBox())!, b = (await traces.boundingBox())!;
      expect(b.y >= a.y + a.height || b.x > a.x + a.width).toBe(true);
      await page.goto(base + "/console/score?agent=default");
      expect(new URL(page.url()).pathname).toBe("/console/agent");
      expect(new URL(page.url()).searchParams.get("agent")).toBe("default");
    });
  }, 90_000);

  test("My agent switches to the second agent's actual signed score", async () => {
    await withStudio(async (page, base, workspace) => {
      await page.goto(base + "/console/agent");
      const picker = page.getByRole("combobox", { name: "Select agent" });
      await picker.waitFor();
      expect(await picker.locator("option").allTextContents()).toEqual(["default"]);
      for (const id of ["first", "second"]) scaffoldAgent(workspace, buildAgentConfig({ agentId: id, agentName: id, role: "assistant", domain: "general",
        primaryTasks: ["support"], stakeholders: ["owner"], riskTier: "low", templateId: "openai",
        baseUrl: "https://api.openai.com", routePrefix: "/openai", auth: { type: "bearer_env", env: "OPENAI_API_KEY" } }));
      const report = await runDiagnostic({ workspace, agentId: "second", window: "14d", targetName: "default", claimMode: "auto" });
      const average = report.layerScores.reduce((sum, layer) => sum + layer.avgFinalLevel, 0) / report.layerScores.length;
      await page.goto(base + "/console/agent?agent=first");
      await picker.waitFor();
      expect(await picker.locator("option").allTextContents()).toEqual(["default", "first", "second"]);
      expect(await picker.inputValue()).toBe("first");
      await picker.selectOption("second");
      await page.waitForURL("**/console/agent?agent=second");
      const dial = page.locator(".agent-score .dial-value");
      await dial.waitFor();
      expect(await dial.innerText()).toBe(average.toFixed(1));
      expect(await picker.inputValue()).toBe("second");
      await page.locator("#app").getByRole("link", { name: "All agents" }).click();
      await page.waitForURL("**/console/fleet");
    });
  }, 90_000);

  test("Connections exposes setup and distinguishes supported modes from active hooks", async () => {
    await withStudio(async (page, base) => {
      await page.goto(base + "/console/integrations");
      await page.getByText("amc integrations init", { exact: true }).waitFor();
      expect(await page.locator("#integrationTestBtn").count()).toBe(0);
      for (const name of ["Claude Code", "Gemini CLI", "Pi", "Codex"]) {
        const row = page.locator("#app tbody tr").filter({ hasText: name });
        await row.waitFor();
        expect(await row.innerText()).toMatch(name === "Codex" ? /observe only/i : /control.*observe/i);
        expect(await row.innerText()).toMatch(/not installed/i);
      }
    });
  }, 90_000);
});

async function withStudio(run: (page: import("@playwright/test").Page, base: string, workspace: string) => Promise<void>) {
  const { chromium } = await import("@playwright/test");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-console-navigation-")));
  const workspace = join(root, "workspace"), username = "owner", password = randomUUID();
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  let studio: Awaited<ReturnType<typeof startStudioApiServer>> | undefined;
  let browser: import("@playwright/test").Browser | undefined;
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    initUsersConfig({ workspace, username, password });
    studio = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: randomUUID() });
    const base = studio.url;
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ serviceWorkers: "block" });
    page.setDefaultTimeout(10_000);
    await page.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    const login = await page.request.post(base + "/auth/login", { data: { username, password } });
    expect(login.status()).toBe(200);
    try { await run(page, base, workspace); }
    catch (error) {
      console.error("Studio page", new URL(page.url()).pathname, (await page.locator("#app").innerText()).slice(0, 600));
      throw error;
    }
  } finally {
    await browser?.close();
    await studio?.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}
