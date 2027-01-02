import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { fixtureLogin } from "../helpers/ownerFactor.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { initUsersConfig } from "../../src/auth/authApi.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

export async function withStudio(run: (page: import("@playwright/test").Page, base: string, workspace: string) => Promise<void>, serviceWorkers: "allow" | "block" = "block") {
  const { chromium, webkit } = await import("@playwright/test");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-console-navigation-")));
  const workspace = join(root, "workspace"), username = "owner", password = randomUUID();
  clearAgentMarkersForTest(); // Studio serves a person here, even when a coding agent starts Vitest.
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
    browser = process.env.AMC_SOURCE_WEBKIT === "1"
      ? await webkit.launch({ headless: true })
      : await chromium.launch({ headless: true, executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE });
    const context = await browser.newContext({ serviceWorkers });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await context.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    const login = await page.request.post(base + "/auth/login", { data: { username, password, ...fixtureLogin(workspace, username) } });
    expect(login.status()).toBe(200);
    try { await run(page, base, workspace); }
    catch (error) {
      console.error("Studio page", new URL(page.url()).pathname, (await page.locator("#app, #main").allInnerTexts()).join("").slice(0, 600));
      throw error;
    }
  } finally {
    await browser?.close();
    await studio?.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}
