import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";
import { addUser, initUsersConfig } from "../../src/auth/authApi.js";
import { runDiagnostic } from "../../src/diagnostic/runner.js";
import { buildAgentConfig, scaffoldAgent } from "../../src/fleet/registry.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";
import { asPerson, episode } from "../helpers/reasoningMemoryFixture.js";
import { writeReasoningMemoryFromEpisode } from "../../src/learning/reasoningMemory.js";
import { reviewReasoningMemory } from "../../src/learning/reasoningMemoryReview.js";
import { searchNativeMemory } from "../../src/learning/nativeMemory.js";
import { openLedger, verifyEvidenceEventIntegrity } from "../../src/ledger/ledger.js";

test("the Studio browser fixture can load Chromium support", async () => {
  await expect(import("@playwright/test")).resolves.toHaveProperty("chromium");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Studio navigation in Chromium", () => {
  test("an owner can remove only the selected acceptance from native recall and receive a signed receipt", async () => {
    await withStudio(async (page, base, workspace) => {
      asPerson();
      const item = writeReasoningMemoryFromEpisode({ workspace, agentId: "default",
        episodeSelector: episode(workspace, "memory-studio").episodeId, allowedConsumers: ["native"],
        summaryOverride: "Cobalt manifest for the beta channel" }).items[0]!;
      const accepted = reviewReasoningMemory({ workspace, memoryId: item.memoryId, reviewedSha256: item.itemSha256,
        decision: "accept", factor: { user: "fixture", host: "fixture", how: "typed-passphrase", checked: "fixture" } });
      const url = base + "/api/v1/memory?agentId=default";
      await page.goto(base + "/console/memory");
      const response = await page.request.get(url);
      expect(response.status()).toBe(200);
      const listing = (await response.json()).data;
      expect(listing.items).toEqual([expect.objectContaining({ memoryId: item.memoryId, reviewEventId: accepted.auditEventId })]);
      expect(JSON.stringify(listing)).not.toContain("Cobalt");
      expect((await page.request.delete(url, { data: listing.items[0] })).status()).toBe(403);
      const row = page.getByRole("row").filter({ hasText: accepted.auditEventId });
      await row.getByRole("button", { name: "Remove from recall" }).click();
      const deleted = page.waitForResponse(r => r.request().method() === "DELETE" && r.url() === url);
      await row.getByRole("button", { name: "Confirm removal" }).click();
      const responseDelete = await deleted;
      expect(responseDelete.status(), await responseDelete.text()).toBe(200);
      const receipt = page.locator("#nativeMemoryReceipt");
      await receipt.filter({ hasText: /Signed receipt/ }).waitFor();
      const eventId = (await receipt.innerText()).match(/[a-f0-9-]{36}/)![0];
      expect(searchNativeMemory(workspace, "default", "Cobalt", 1)).toEqual([]);
      expect((await (await page.request.get(url)).json()).data.items).toEqual([]);
      const ledger = openLedger(workspace, { readonly: true });
      try { expect(verifyEvidenceEventIntegrity({ ledger, eventId, requireSealedSession: true }).chain.ok).toBe(true); }
      finally { ledger.close(); }
    });
  }, 90_000);
  test("Studio write controls follow the signed role, while report reads and approval filters stay available", async () => {
    await withStudio(async (page, base, workspace) => {
      const pages = {
        "native-tasks": { nativeTaskSubmit: "OPERATOR", nativeTaskRetry: "OPERATOR", nativeTaskSteer: "OPERATOR",
          nativeTaskCancel: "OPERATOR", nativeTaskVerify: "OPERATOR", nativeTaskRelease: "OPERATOR",
          nativeTaskResume: "OPERATOR", nativeTaskArchive: "OPERATOR" },
        northstar: { promptBuildNow: "OPERATOR" },
        benchmarks: { benchPubReqBtn: "", benchPubExecBtn: "" },
        benchCompare: { benchCompareRun: "OPERATOR" },
        audit: { auditRefreshCache: "OPERATOR", auditExportNow: "" },
        auditBinder: { auditBinderExport: "" },
        "review-packet": { packetBuild: "AUDITOR" }
      };
      for (const role of ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"] as const) {
        const username = "role-" + role.toLowerCase(), password = randomUUID();
        addUser({ workspace, username, password, roles: [role] });
        await page.context().clearCookies();
        expect((await page.request.post(base + "/auth/login", { data: { username, password } })).status()).toBe(200);
        for (const [route, controls] of Object.entries(pages)) {
          await page.goto(base + "/console/" + route);
          if (role === "APPROVER" && route === "northstar") {
            // The prompt policy read itself excludes an approver without another role.
            await page.locator("#app").getByText(/owner or operator or auditor or viewer role/i).waitFor();
            expect(await page.locator("#promptBuildNow").count()).toBe(0);
            continue;
          }
          if (route === "native-tasks") {
            await page.locator("#nativeTaskProvider").selectOption("stub");
            await page.locator("#nativeTaskPrompt").fill("A local draft");
          }
          for (const [id, otherRole] of Object.entries(controls)) {
            const button = page.locator("#" + id);
            await button.waitFor({ state: "attached" });
            const allowed = role === "OWNER" || role === otherRole;
            if (id === "nativeTaskSubmit" || route !== "native-tasks" || !allowed) {
              expect(await button.isDisabled(), role + " " + id).toBe(!allowed);
            }
            if (!allowed) expect(await button.getAttribute("title")).toMatch(/OWNER/);
          }
          if (role !== "VIEWER") continue;
          expect(await page.locator("#roleGateNote").count(), route).toBe(1);
          if (route === "auditBinder") expect(await page.locator("#auditBinderRefresh").isEnabled()).toBe(true);
          if (route === "native-tasks") {
            await page.locator("#nativeTaskSubmit").evaluate((button: HTMLButtonElement) => {
              button.disabled = false;
              button.click();
            });
            await page.locator("#nativeTaskError").waitFor();
            expect(await page.locator("#nativeTaskError").innerText()).toMatch(/operator/i);
            expect(await page.locator("#nativeTaskNotice").innerText()).not.toMatch(/outcome unknown/i);
            expect(await page.locator("#nativeTaskPrompt").inputValue()).toBe("A local draft");
          }
        }
        if (role === "VIEWER") {
          await page.goto(base + "/console/monitoring");
          const report = page.getByRole("button", { name: "Build the report" });
          await report.waitFor({ state: "attached" });
          expect(await report.isEnabled()).toBe(true);
          await page.goto(base + "/console/approvals");
          await page.locator("#approvalSearch").waitFor({ state: "attached" });
          expect(await page.locator("#approvalSearch").isEnabled()).toBe(true);
        }
      }
    });
  }, 180_000);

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
      for (const id of ["first", "second"]) {
        scaffoldAgent(workspace, buildAgentConfig({ agentId: id, agentName: id, role: "assistant", domain: "general",
        primaryTasks: ["support"], stakeholders: ["owner"], riskTier: "low", templateId: "openai",
          baseUrl: "https://api.openai.com", routePrefix: "/openai", auth: { type: "bearer_env", env: "OPENAI_API_KEY" } }));
        if (id === "first") {
          await page.reload();
          await picker.waitFor();
          expect(await picker.locator("option").allTextContents()).toEqual(["default", "first"]);
        }
      }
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
        if (name === "Gemini CLI") expect(await row.innerText()).toMatch(/no qualified control version/i);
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
    browser = await chromium.launch({ headless: true, executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE });
    const page = await browser.newPage({ serviceWorkers: "block" });
    page.setDefaultTimeout(10_000);
    await page.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    const login = await page.request.post(base + "/auth/login", { data: { username, password } });
    expect(login.status()).toBe(200);
    try { await run(page, base, workspace); }
    catch (error) {
      console.error("Studio page", new URL(page.url()).pathname, (await page.locator("#app").allInnerTexts()).join("").slice(0, 600));
      throw error;
    }
  } finally {
    await browser?.close();
    await studio?.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}
