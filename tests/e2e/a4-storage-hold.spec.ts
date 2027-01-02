import { fixtureLogin } from "../helpers/ownerFactor.js";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { initUsersConfig } from "../../src/auth/authApi.js";
import { destinationRegistryPath, destinationRegistrySigPath, initDestinationRegistry } from "../../src/residency/destinationRegistry.js";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { initWorkspace } from "../../src/workspace.js";
import { routeOnce } from "./route-once.mjs";

for (const trigger of ["events", "presence"]) test(`A4 Console keeps signed project diagnostics visible during a storage hold (${trigger})`, async ({ page, context }) => {
  const root = mkdtempSync(join(tmpdir(), "amc-a4-console-hold-"));
  const workspace = join(root, "workspace");
  const secret = () => randomBytes(24).toString("hex");
  const env = { AMC_VAULT_PASSPHRASE: secret(), AMC_CONTROL_CHECKPOINT_DIR: join(root, "checkpoints"), AMC_HOME: join(root, "home") };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  let server: Awaited<ReturnType<typeof startStudioApiServer>> | undefined;
  try {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    initApprovalPolicy(workspace);
    const username = "qa-owner", password = secret();
    initUsersConfig({ workspace, username, password });
    server = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: secret() });
    const base = server.url;
    const api = "/api/v1/a4";
    const refusal = "AMC_RESIDENCY_EGRESS_BLOCKED";
    expect((await context.request.post(`${base}/auth/login`, { data: { username, password, ...fixtureLogin(workspace, username) } })).status()).toBe(200);
    const { nativeCsrfToken } = await (await context.request.get(`${base}/auth/me`)).json();
    const headers = { origin: base, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": nativeCsrfToken };
    const name = "A4 storage hold qualification";
    const created = await context.request.post(`${base}${api}/projects`, {
      headers, data: { clientRequestId: "a4-hold-create", name, expertise: "practitioner" }
    });
    expect(created.status()).toBe(201);
    const { projectId } = (await created.json()).data;
    const project = `${api}/projects/${projectId}`;
    const url = `${base}/console/a4Project?project=${projectId}&card=conversation`;
    const app = page.locator("#app");
    const held = app.getByRole("heading", { name: "Storage hold: read-only" });
    const save = app.getByRole("button", { name: "Save answers", exact: true });
    await page.goto(url);
    await expect(save).toBeEnabled();
    await expect(held).toHaveCount(0);
    await app.locator("form[data-a4-answers] textarea").first().fill("Inspect the existing project while storage is held.");
    const [saved] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}${project}/stages/aspire/answers`), save.click()
    ]);
    expect(saved.status()).toBe(201);
    await expect(save).toBeEnabled();

    // The first refusal stops both timers. Install the hold at the chosen request and let Studio answer it.
    const endpoint = (url: URL) => url.origin === base && url.pathname === `${project}/${trigger}`;
    const refused: string[] = [];
    page.on("response", res => {
      if (res.status() === 403 && res.url().startsWith(base + project)) refused.push(new URL(res.url()).pathname);
    });
    const blocked = page.waitForResponse(res => endpoint(new URL(res.url())) && res.status() === 403);
    await routeOnce(page, endpoint, async route => {
      initDestinationRegistry(workspace, { schemaVersion: "amc.residency-destinations/v1", profile: null, destinations: [], rules: [] });
      await route.continue();
    });
    const response = await blocked;
    expect(response.request().method()).toBe(trigger === "events" ? "GET" : "POST");
    expect((await response.json()).code).toBe(refusal);
    const expectReadOnly = async () => {
      await expect(held).toBeVisible();
      await expect(app.getByRole("heading", { name, exact: true })).toBeVisible();
      await expect(app).toContainText("Version 1");
      await expect(app.getByRole("heading", { name: "Readiness", exact: true })).toBeVisible();
      await expect(app.getByRole("heading", { name: "Integrity report" })).toBeVisible();
      await expect(app).toContainText("Local integrity: pass");
      await expect(app).toContainText("storage_destination_missing");
      await expect(app).toContainText("Revision history");
      await expect(app.getByRole("button", { name: "Build", exact: true })).toBeDisabled();
      await expect(app.locator("[data-a4-action], form")).toHaveCount(0);
      await expect(app.getByText("This page did not load")).toHaveCount(0);
    };
    await expectReadOnly();
    expect(refused).toEqual([`${project}/${trigger}`]);

    const projectRequests: string[] = [];
    page.on("request", (req) => {
      if (req.url().startsWith(`${base}${project}`)) projectRequests.push(`${req.method()} ${req.url().slice(base.length)}`);
    });
    const [options] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${base}${api}/options`), page.reload()
    ]);
    expect(options.status()).toBe(403);
    expect((await options.json()).code).toBe(refusal);
    await expectReadOnly();
    expect(projectRequests.sort()).toEqual([`GET ${project}`, `GET ${project}/readiness`, `GET ${project}/verify`]);
    const screenshot = process.env.AMC_A4_HOLD_SCREENSHOT;
    if (screenshot && trigger === "events") await page.screenshot({ path: screenshot, fullPage: true });

    for (const action of ["aspire/answers", "assemble/build"]) {
      const response = await context.request.post(`${base}${project}/stages/${action}`, {
        headers, data: { clientRequestId: "a4-hold-refusal", expectedHeadSeq: 2 }
      });
      expect(response.status()).toBe(403);
      expect((await response.json()).code).toBe(refusal);
    }
    rmSync(destinationRegistryPath(workspace));
    rmSync(destinationRegistrySigPath(workspace));
    await page.reload();
    await expect(save).toBeEnabled();
    await expect(held).toHaveCount(0);
  } finally {
    await page.close();
    await server?.close();
    rmSync(root, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
