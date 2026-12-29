import { existsSync, readFileSync, appendFileSync, renameSync } from "node:fs";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { approvalPolicyPath, verifyApprovalPolicySignature, initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { fixtureLogin } from "../helpers/ownerFactor.js";
import { fiveQuestions } from "../helpers/fiveQuestions.js";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { complianceFrameworkFamilies } from "../../src/compliance/frameworks.js";
import { resolvePreset } from "../../src/presets/agentPresets.js";
import { inspectLeaseToken, verifyLeaseToken } from "../../src/leases/leaseVerifier.js";
import { revokedLeaseIdSet } from "../../src/leases/leaseStore.js";
import { withStudio } from "./withStudio.js";
import { describe, expect, test } from "vitest";
import { addUser } from "../../src/auth/authApi.js";
import { runDiagnostic } from "../../src/diagnostic/runner.js";
import { getQuestionSet } from "../../src/diagnostic/questionSets.js";
import { evaluateDiagnosticEvidenceReadiness } from "../../src/diagnostic/evidenceReadiness.js";
import { buildAgentConfig, scaffoldAgent } from "../../src/fleet/registry.js";
import { asPerson, episode } from "../helpers/reasoningMemoryFixture.js";
import { writeReasoningMemoryFromEpisode } from "../../src/learning/reasoningMemory.js";
import { reviewReasoningMemory } from "../../src/learning/reasoningMemoryReview.js";
import { searchNativeMemory } from "../../src/learning/nativeMemory.js";
import { openLedger, verifyEvidenceEventIntegrity } from "../../src/ledger/ledger.js";

test("the Studio browser fixture can load Chromium support", async () => {
  await expect(import("@playwright/test")).resolves.toHaveProperty("chromium");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe(process.env.AMC_SOURCE_WEBKIT === "1" ? "Studio navigation in WebKit" : "Studio navigation in Chromium", () => {
  test("an owner previews a local preset and explicitly approves only the current digest", async () => {
    await withStudio(async (page, base, workspace) => {
      await page.goto(base + "/console/agent");
      const draft = { id: "local-draft", description: "First draft" };
      expect((await page.request.post(base + "/api/v1/agents/proposals", { data: draft })).status()).toBe(403);
      await page.locator("#agentTools > summary").click();
      await page.evaluate(() => {
        localStorage.setItem("amc-depth", "pro");
        localStorage.setItem("amc-chat-ais", JSON.stringify([{ provider: "stub", model: null }]));
      });
      await page.locator('#agentTools a[href="./fleet"]').click();
      await page.getByRole("button", { name: "New set-up" }).click();
      await page.locator("#preset-name").fill(draft.id);
      await page.locator("#preset-about").fill(draft.description);
      await page.locator('input[name="folder"]').uncheck();
      const preview = page.getByRole("button", { name: "Look at it" });
      const approve = page.getByRole("button", { name: "Sign and save" });
      const fingerprint = page.locator('form[data-act="presets-sign"] details p');
      await preview.click();
      await approve.waitFor();
      const before = await fingerprint.textContent();
      expect(before).toMatch(/Fingerprint of the list [a-f0-9]{64}/);
      expect(resolvePreset(workspace, draft.id).ok).toBe(false);
      await page.getByRole("button", { name: "Back to the form" }).click();
      await page.locator("#preset-about").fill("Revised draft");
      expect(await approve.isVisible()).toBe(false);
      await preview.click();
      expect(await fingerprint.textContent()).not.toBe(before);
      await approve.click();
      await page.getByRole("region", { name: "Note", exact: true }).getByText(/Saved local-draft/).waitFor();
      expect(resolvePreset(workspace, draft.id)).toMatchObject({ ok: true, preset: { description: "Revised draft", tools: "none" } });
    });
  }, 90000);
  test("a workspace owner reviews local drift rules on a phone and another tab cannot replace them", async () => {
    await withStudio(async (page, base, workspace) => {
      const { loadAlertsConfig, verifyAlertsConfigSignature } = await import("../../src/drift/alerts.js");
      const { getVaultSecret } = await import("../../src/vault/vault.js");
      const { sha256Hex } = await import("../../src/utils/hash.js");
      const route = base + "/api/v1/policy/drift/init";
      const path = join(workspace, ".amc", "alerts.yaml");
      const secret = () => getVaultSecret(workspace, "alerts/local-dev");
      const before = secret();
      const preset = "local-score-v1";
      const review = async (tab: typeof page) => {
        await tab.setViewportSize({ width: 320, height: 810 });
        await tab.goto(base + "/console/drift?agent=default");
        await tab.getByRole("button", { name: "Review local rules" }).click({ timeout: 8000 });
        const button = tab.getByRole("button", { name: "Sign and save local rules" });
        await button.waitFor({ timeout: 8000 });
        const terms = await tab.locator("#driftSetup").innerText();
        for (const phrase of ["all agents", "0.5", "0.7", "15 percentage points", "does not pause", "sends no notifications"])
          expect(terms).toContain(phrase);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        return button;
      };
      const first = await review(page);
      expect((await page.request.post(route, { data: { preset } })).status()).toBe(403);
      const me = await (await page.request.get(base + "/auth/me")).json();
      const headers = { Origin: base, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": me.nativeCsrfToken ?? me.data.nativeCsrfToken };
      const forged = await page.request.post(route, { headers, data: { preset, approve: "a".repeat(64) } });
      expect(forged.status()).toBe(409);
      expect((await page.request.post(route, { headers, data: { preset, channels: [] } })).status()).toBe(400);
      const other = await page.context().newPage();
      const stale = await review(other);
      expect(existsSync(path)).toBe(false);
      expect(existsSync(path + ".sig")).toBe(false);
      expect(secret()).toEqual(before);
      const [saved] = await Promise.all([page.waitForResponse(r => r.url() === route), first.click()]);
      expect(saved.status()).toBe(201);
      await page.getByText(/Local drift rules are signed/).first().waitFor({ timeout: 8000 });
      const bytes = readFileSync(path, "utf8");
      expect(bytes).toMatch(/^# AMC drift setup v1 owner-sha256=[a-f0-9]{64}\n/);
      expect((await saved.json()).data.digest).toBe(sha256Hex(bytes));
      expect(verifyAlertsConfigSignature(workspace).valid).toBe(true);
      expect(loadAlertsConfig(workspace).alerts).toMatchObject({ channels: [], rules: [{
        actions: ["CREATE_INCIDENT"], freezeActionClasses: [], recordOnly: true,
        when: { overallDropGte: 0.5, layerDropGte: 0.7, integrityDropGte: 0.15, correlationDropBelow: 0, assuranceDropBelow: {} }
      }] });
      const signature = readFileSync(path + ".sig", "utf8");
      await stale.click();
      await other.getByText(/already has drift rules/).first().waitFor({ timeout: 8000 });
      await other.close();
      const legacy = await page.request.post(base + "/api/v1/drift/alerts/init", { headers, data: {} });
      expect(legacy.status()).toBe(409);
      expect(readFileSync(path, "utf8")).toBe(bytes);
      expect(readFileSync(path + ".sig", "utf8")).toBe(signature);
      expect(secret()).toEqual(before);
      appendFileSync(path, "\n# fixture change\n");
      await page.reload();
      await page.getByText(/Recover the signed drift rules/).first().waitFor({ timeout: 8000 });
      expect(await page.getByRole("button", { name: "Review local rules" }).count()).toBe(0);
    });
  }, 120000);

  test("the owner sees the approval rules before saving, and a second tab cannot replace them", async () => {
    await withStudio(async (page, base, workspace) => {
      const first = base + "/console/a4?new=1&pack=digital-health-record";
      await page.setViewportSize({ width: 320, height: 810 });
      await page.goto(first);
      const create = page.getByRole("button", { name: "Save these approval rules" });
      await create.waitFor({ timeout: 7000 });
      const route = base + "/api/v1/policy/approval/init";
      expect((await page.request.post(route, { data: {} })).status()).toBe(403);
      const path = approvalPolicyPath(workspace);
      expect(existsSync(path)).toBe(false);
      expect(await page.locator("#app").innerText()).toContain("Two distinct approver accounts");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const other = await page.context().newPage();
      await other.goto(base + "/console/a4?try=1&pack=digital-health-record");
      const stale = other.getByRole("button", { name: "Save these approval rules" });
      await stale.waitFor({ timeout: 7000 });
      await create.click();
      await page.locator("#a4CreateForm").waitFor();
      expect(new URL(page.url()).searchParams.get("pack")).toBe("digital-health-record");
      expect(verifyApprovalPolicySignature(workspace).valid).toBe(true);
      const saved = readFileSync(path, "utf8");
      expect(saved).toMatch(/^# AMC approval setup v1 owner-sha256=[a-f0-9]{64}\n/);
      const signature = readFileSync(path + ".sig", "utf8");
      await stale.click();
      await other.getByText(/already has approval rules/).first().waitFor({ timeout: 7000 });
      expect(readFileSync(path + ".sig", "utf8")).toBe(signature);
      await other.close();
      appendFileSync(path, "\n# altered in this test\n");
      await page.goto(first);
      await page.getByText(/could not verify the approval rules/).first().waitFor({ timeout: 7000 });
      expect(await create.count()).toBe(0);
      expect(readFileSync(path, "utf8")).toBe(saved + "\n# altered in this test\n");
      expect(readFileSync(path + ".sig", "utf8")).toBe(signature);
    });
  }, 90000);

  test("compliance keeps the requested station, framework and unanswered checks on a phone", async () => {
    await withStudio(async (page, base, workspace) => {
      initApprovalPolicy(workspace); // The full Studio launcher prepares this before opening the API.
      await page.setViewportSize({ width: 360, height: 810 });
      const requests: URL[] = [];
      page.on("request", request => {
        const url = new URL(request.url());
        if (["/compliance/report", "/compliance/fleet"].includes(url.pathname)) requests.push(url);
      });
      await page.goto(base + "/console/compliance?framework=unknown");
      await page.getByText("Choose a listed framework", { exact: false }).first().waitFor({ timeout: 8000 });
      expect(requests).toHaveLength(0);
      const framework = page.getByRole("combobox", { name: "Framework", exact: true });
      const station = page.getByRole("combobox", { name: "Station", exact: true });
      expect(await framework.locator("option:not([disabled])").count()).toBe(complianceFrameworkFamilies.length);
      expect(await station.locator("option").count()).toBe(8);
      await page.goto(base + "/console/a4?new=1&pack=digital-health-record");
      await page.locator("textarea", { hasText: "consent reference" }).waitFor({ timeout: 10000 });
      await fiveQuestions(page, "Clinic records");
      const created = page.waitForResponse(reply => reply.request().method() === "POST" && reply.url().endsWith("/a4/projects"), { timeout: 12000 });
      await page.getByRole("button", { name: "Write the plan" }).click();
      const reply = await created;
      expect(reply.status(), reply.ok() ? "" : (await reply.text()).slice(0, 320)).toBe(201);
      const details = page.locator('[data-a4-open="pack:more"]');
      await details.locator("summary").click({ timeout: 12000 });
      const id = await page.locator(".a4-about code").first().textContent();
      expect(id).toMatch(/^clinic-records-[a-z0-9]+$/);
      await details.getByRole("link", { name: /Answer this pack/ }).click();
      expect(new URL(page.url()).searchParams.get("agent")).toBe(id);
      const link = page.getByRole("link", { name: "Review evidence for this field" });
      await link.waitFor({ timeout: 10000 });
      await link.click();
      await framework.waitFor();
      expect(new URL(page.url()).searchParams.get("agent")).toBe(id);
      expect(await framework.inputValue()).toBe("");
      expect(await station.inputValue()).toBe("health");
      expect(requests).toHaveLength(0);

      await framework.selectOption("HIPAA");
      await station.selectOption("health");
      await page.getByRole("button", { name: "Show evidence" }).click();
      const view = page.locator("#complianceEvidence");
      await view.waitFor({ timeout: 15000 });
      expect(await view.innerText()).toContain("HIPAA");
      expect(await view.innerText()).toContain(id);
      expect(await view.innerText()).toContain("Health");
      expect(await view.innerText()).toContain("Experimental");
      expect(await view.innerText()).toContain("No score yet");
      expect(await page.locator("#claimStrip").count()).toBe(0);
      expect(await view.locator("#claim-legend").count()).toBe(1);
      for (const area of ["report", "mapping", "fleet", "agent"]) {
        expect(await view.locator('[data-claim-for="' + area + '"] .claim-badge').count(), area).toBeGreaterThan(0);
      }

      expect(await framework.inputValue()).toBe("HIPAA");
      expect(await station.inputValue()).toBe("health");
      expect(requests.map(item => item.pathname).sort()).toEqual(["/compliance/fleet", "/compliance/report"]);
      expect(requests.every(item => item.searchParams.get("station") === "health" &&
        item.searchParams.get("framework") === "HIPAA" && item.searchParams.get("window") === "14d")).toBe(true);
      const shots = process.env.AMC_TRIAL_SHOTS;
      if (shots) {
        for (const width of [320, 1280]) {
          await page.setViewportSize({ width, height: 865 });
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
          await page.screenshot({ path: join(shots, "checks-" + width + ".png") });
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
        await page.setViewportSize({ width: 360, height: 810 });
      }

      expect(requests.find(item => item.pathname.endsWith("/fleet"))?.searchParams.get("windowEndTs")).toMatch(/^\d{13}$/);
      const controls = page.locator("#complianceEvidence details[data-check]");
      expect(await controls.count()).toBeGreaterThan(0);
      expect(await controls.locator("summary .claim-badge").count()).toBe(await controls.count());
      await controls.first().locator(":scope > summary").click();
      expect(await controls.first().innerText()).toContain("Missing: the signed list of rules for this folder. An owner can begin it.");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await station.selectOption("education");
      await page.getByRole("button", { name: "Show evidence" }).click();
      await page.getByText("No mapped checks", { exact: false }).first().waitFor({ timeout: 15000 });
      expect(await controls.count()).toBe(0);
      expect(await view.innerText()).not.toMatch(/100%|passed all/i);
    });
  }, 90000);

  test("the temporary access screen renders the selected agent as text in both places", async () => {
    await withStudio(async (page, base) => {
      const agent = "Research <team> & review";
      await page.goto(base + "/console/leases?agent=" + encodeURIComponent(agent));
      const heading = page.getByRole("heading", { name: "Temporary access for " + agent, exact: true });
      await heading.waitFor();
      expect(await heading.locator("*").count()).toBe(0);
      const grant = page.locator("#issueLeaseBtn");
      expect(await grant.textContent()).toBe("Grant access to " + agent);
      expect(await grant.locator("*").count()).toBe(0);
      expect(await grant.isVisible()).toBe(false);
    });
  }, 90000);

  test("an owner can issue and explicitly revoke a lease, and edit a budget without JSON", async () => {
    await withStudio(async (page, base, workspace) => {
      const grants: string[] = [];
      page.on("request", request => {
        if (request.method() === "POST" && request.url().endsWith("/lease")) grants.push(new URL(request.url()).pathname);
      });
      await page.setViewportSize({ width: 355, height: 820 });
      await page.goto(base + "/console/leases");
      const model = page.getByLabel("Model ID", { exact: true });
      const review = page.getByRole("button", { name: "Review access", exact: true });
      await model.fill("*");
      await review.click();
      const alert = page.getByRole("alert");
      await alert.filter({ hasText: "Enter one model ID without spaces or wildcards." }).waitFor();
      await model.fill("sk-" + "z".repeat(25));
      await review.click();
      await alert.filter({ hasText: "Remove the key" }).waitFor({ timeout: 3000 });
      await model.fill("local-test");
      await review.click();
      const grant = page.locator("#issueLeaseBtn");
      await grant.waitFor();
      const details = page.locator("#leaseReview");
      expect(await details.innerText()).toContain("local-test");
      expect(await details.innerText()).toContain("5 minutes");
      expect(await details.innerText()).toContain("cannot use tools");
      await model.fill("local-reviewed");
      expect(await grant.isVisible()).toBe(false);
      await page.getByRole("combobox", { name: "Duration", exact: true }).selectOption("10");
      await review.click();
      expect(await details.innerText()).toContain("10 minutes");
      expect(await details.innerText()).toContain("local-reviewed");
      expect(await details.innerText()).toContain("/local/v1/chat/completions");
      expect(await details.innerText()).toContain(new URL(process.env.LOCAL_OPENAI_BASE_URL || "http://127.0.0.1:8000").origin);
      expect(grants).toHaveLength(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      const box = await grant.boundingBox();
      expect(box && box.y + box.height).toBeLessThan(820 - 68);
      const shots = process.env.AMC_TRIAL_SHOTS;
      if (shots) {
        await page.screenshot({ fullPage: true, path: join(shots, "lease-phone.png") });
        await page.setViewportSize({ width: 1280, height: 860 });
        await page.screenshot({ fullPage: true, path: join(shots, "lease-wide.png") });
        await page.setViewportSize({ width: 355, height: 820 });
      }
      await grant.click();
      const tokenField = page.locator("#leaseToken");
      await tokenField.waitFor();
      const token = await tokenField.inputValue();
      expect(await tokenField.getAttribute("type")).toBe("password");
      expect(grants).toEqual(["/agents/default/lease"]);
      expect((await page.content()).includes(token)).toBe(false);
      if (shots) await page.screenshot({ fullPage: true, path: join(shots, "lease-done.png"), mask: [tokenField] });
      const info = inspectLeaseToken({ workspace, token });
      expect(info.ok).toBe(true);
      expect(info.payload?.scopes).toEqual(["gateway:text"]);
      expect(info.payload?.modelAllowlist).toEqual(["local-reviewed"]);
      expect(info.payload?.routeAllowlist).toEqual(["/local/v1/chat/completions"]);
      expect(info.payload!.expiresTs - info.payload!.issuedTs).toBe(600_000);
      const authorized = () => verifyLeaseToken({ workspace, token, requiredScope: "gateway:llm", requestMethod: "POST",
        routePath: "/local/v1/chat/completions", model: "local-reviewed",
        textRequest: { target: "/local/v1/chat/completions", contentType: "application/json", destinationSha256: info.payload?.destinationSha256,
          body: Buffer.from(JSON.stringify({ model: "local-reviewed", messages: [{ role: "user", content: "Hello" }] })) },
        revokedLeaseIds: revokedLeaseIdSet(workspace) }).ok;
      expect(authorized()).toBe(true);
      const id = await page.locator("#leaseRevokeId").inputValue();
      expect(id).toMatch(/^lease_[a-f0-9]{32}$/);
      await page.locator("#revokeLeaseBtn").click();
      expect(await page.locator("#leaseToken").count()).toBe(1);
      await page.locator("#revokeLeaseBtn").click();
      await page.getByText("1 pass ended early.", { exact: false }).first().waitFor();
      expect(await page.locator("#leaseToken").count()).toBe(0);
      expect(authorized()).toBe(false);
      await page.setViewportSize({ width: 1280, height: 860 });
      await page.goto(base + "/console/budgets");
      const field = page.getByLabel("Daily model requests", { exact: true });
      const dollars = page.getByLabel("Daily spend in USD", { exact: true });
      await dollars.fill("1");
      await page.locator("#budgetPrice").waitFor();
      expect(await page.locator("#budgetPrice").textContent()).toContain("none has a usable price");
      await dollars.fill("");
      expect(await page.locator("#budgetPrice").isVisible()).toBe(false);
      await field.fill("414");
      await page.locator("#applyBudgets").click();
      await page.locator("#budgetOut .status-ok").waitFor();
      await page.reload();
      expect(await field.inputValue()).toBe("414");
      await page.getByText("Edit as JSON", { exact: true }).click();
      expect(JSON.parse(await page.locator("#budgetsDraft").inputValue()).budgets.perAgent.default.daily.maxLlmRequests).toBe(414);
    });
  }, 90000);

  test("a slow 250-person list announces loading once, then pages without dropping rows", async () => {
    await withStudio(async (page, base) => {
      const users = Array.from({length: 250}, (_, index) => ({ username: "person" + index, roles: ["VIEWER"], status: "ACTIVE" }));
      await page.route(base + "/users", async route => {
        await new Promise(done => setTimeout(done, 2000));
        await route.fulfill({ json: { users } });
      });
      await page.goto(base + "/console/users");
      const loading = page.locator("main #pageLoading[role=status]");
      await loading.waitFor();
      expect(await loading.innerText()).toBe("Loading…");
      await page.getByText("Showing 1 to 50 of 250").waitFor();
      expect(await page.locator("#pageLoading").count()).toBe(0);
      const rows = page.locator("#userRows tr:visible");
      expect(await rows.count()).toBe(50);
      for (let n = 0; n < 4; n++) await page.getByRole("button", { name: "Next", exact: true }).click();
      expect(await rows.last().innerText()).toContain("person249");
      await page.getByRole("button", { name: "Previous", exact: true }).click();
      expect(await rows.first().innerText()).toContain("person150");
    });
  }, 90000);
  test("trace investigation keeps the console navigation, links, theme, skip link and mobile menu", async () => {
    await withStudio(async (page, base) => {
      await page.goto(base + "/trace-investigation");
      await page.locator(".top nav.nav").waitFor();
      expect(await page.locator(".top nav a").first().getAttribute("href")).toBe("console/home");
      expect(await page.locator(".top nav a[aria-current=page]").getAttribute("href")).toBe("console/evidence");
      expect(await page.locator("html").getAttribute("data-theme")).toMatch(/^(light|dark)$/);
      expect(await page.locator("a.skip").getAttribute("href")).toBe("#main");
      expect(await page.locator("main#main").count()).toBe(1);
      await page.setViewportSize({ width: 375, height: 812 });
      expect(await page.locator('nav.tabs a[href="console/toolbox"]').isVisible()).toBe(true);
      expect(await page.locator("main h1").innerText()).toContain("Project trace investigation");
    });
  }, 60000);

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
  test("a named audit request moves from control selection through review to a restricted binder on mobile", async () => {
    await withStudio(async (page, base, workspace) => {
      initApprovalPolicy(workspace);
      const actors = ["requester", "reviewer", "first-owner"].map(username => {
        const password = randomUUID();
        addUser({ workspace, username, password, roles: [username === "first-owner" ? "OWNER" : "AUDITOR"] });
        return async () => {
          await page.context().clearCookies();
          expect((await page.request.post(base + "/auth/login", { data: { username, password, ...fixtureLogin(workspace, username) } })).status()).toBe(200);
          await page.goto(base + "/console/auditRequests");
          await page.locator("#auditReqRefresh").waitFor({ timeout: 12000 });
        };
      });
      await page.setViewportSize({ width: 320, height: 740 });
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const shot = async (name: string) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name).toBe(true);
        if (process.env.AMC_TRIAL_SHOTS) await page.screenshot({ fullPage: true, path: join(process.env.AMC_TRIAL_SHOTS, name + ".png") });
      };
      await actors[0]!();
      await page.goto(base + "/console/home");
      await page.getByRole("button", { name: "Find", exact: true }).click({ timeout: 10000 });
      await page.getByRole("combobox", { name: "Find", exact: true }).fill("Audit");
      await page.locator('#found a[href="./audit"]').click({ timeout: 7000 });
      await page.locator("#auditRefreshCache").waitFor({ timeout: 10000, state: "attached" });
      await shot("request-overview");
      const openRequests = page.locator('#app a[href="./auditRequests"]');
      // Its card starts above the bar of places; the press itself brings the link out from under the bar.
      expect(await page.locator("#app .card").first().evaluate(element => element.getBoundingClientRect().top)).toBeLessThan(600);
      await openRequests.click({ timeout: 7000 });
      await page.locator("#auditReqRefresh").waitFor({ timeout: 10000 });
      const labels = page.locator("nav:not(.mobile-nav-open) > a.nav-tab :is(.nav-label, .nav-short)");
      expect(await labels.evaluateAll(nodes => nodes.filter(node => node.clientWidth > 1 && node.scrollWidth > node.clientWidth)
        .map(node => node.textContent))).toEqual([]);
      const select = page.locator("#auditReqControl");
      await select.waitFor({ timeout: 6000 });
      await select.selectOption("ACCESS_CONTROL.SSO_SCIM");
      await shot("request-control");
      await button("Request selected evidence").click();
      await page.getByText("Waiting for the workspace owner.", { exact: true }).waitFor({ timeout: 7000 });
      await actors[2]!();
      await shot("request-owner");
      await button("Approve these items").click();
      await button("Press again to approve these items").click();
      await page.getByText("1 of 2 approvals recorded.", { exact: true }).waitFor({ timeout: 7000 });
      expect(await button("Approve these items").count()).toBe(0);
      await actors[0]!();
      expect(await button("Approve these items").count()).toBe(0);
      await actors[1]!();
      await shot("request-review");
      await button("Approve these items").click();
      await button("Press again to approve these items").click();
      await page.getByText("2 of 2 approvals recorded.", { exact: true }).waitFor({ timeout: 7000 });
      await actors[2]!();
      await button("Save selected evidence").click();
      await page.getByRole("link", { name: "Check the saved file" }).waitFor({ timeout: 25000 });
      await shot("request-saved");
      await page.getByRole("link", { name: "Check the saved file" }).click();
      await page.getByText("Made for one request", { exact: true }).waitFor({ timeout: 9000 });
      expect(await page.locator("main").textContent()).toContain("ACCESS_CONTROL.SSO_SCIM");
      expect(await page.locator("main").innerText()).toContain("Nothing changed since it was sealed.");
      expect(await page.getByRole("button", { name: "Make the file" }).count()).toBe(0);
      await shot("request-file");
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
        "review-packet": { packetBuild: "AUDITOR" }
      };
      for (const role of ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"] as const) {
        const username = "role-" + role.toLowerCase(), password = randomUUID();
        addUser({ workspace, username, password, roles: [role] });
        await page.context().clearCookies();
        expect((await page.request.post(base + "/auth/login", { data: { username, password, ...fixtureLogin(workspace, username) } })).status()).toBe(200);
        if (role !== "OWNER") {
          const me = await (await page.request.get(base + "/auth/me")).json();
          const token = me.nativeCsrfToken ?? me.data?.nativeCsrfToken;
          expect(token).toBeTruthy();
          const proposal = await page.request.post(base + "/api/v1/agents/proposals", {
            headers: { Origin: base, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": token },
            data: { id: "forbidden", description: "Not a signed owner" }
          });
          expect(proposal.status()).toBe(403);
          const rules = await page.request.post(base + "/api/v1/policy/approval/init", {
            headers: { Origin: base, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": token }, data: {}
          });
          expect(rules.status()).toBe(403);
          for (const route of ["/api/v1/policy/drift/init", "/api/v1/drift/alerts/init"]) {
            expect((await page.request.post(base + route, {
              headers: { Origin: base, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": token },
              data: { preset: "local-score-v1" }
            })).status()).toBe(403);
          }

          const denied = await page.request.delete(base + "/api/v1/memory?agentId=default", {
            headers: { Origin: base, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": token },
            data: { memoryId: randomUUID(), reviewEventId: randomUUID() }
          });
          expect(denied.status()).toBe(403);
        }
        // The new page of a case file draws no button that the server would refuse, and says who can press it.
        await page.goto(base + "/console/auditBinder");
        await page.locator(".f-two").waitFor();
        expect(await page.locator(".f-words button").allInnerTexts(), role).toEqual(role === "OWNER" ? ["Read the papers"] : []);
        if (role !== "OWNER") expect(await page.locator(".f-words").innerText()).toContain("Only an owner at this computer can make a case file.");
        for (const [route, controls] of Object.entries(pages)) {
          if (route === "native-tasks") await page.evaluate(() => localStorage.setItem("amc-depth", "pro"));
          await page.goto(base + "/console/" + route);
          if (role === "APPROVER" && route === "northstar") {
            // The prompt policy read itself excludes an approver without another role.
            await page.locator("#app").getByText(/owner or operator or auditor or viewer role/i).waitFor();
            expect(await page.locator("#promptBuildNow").count()).toBe(0);
            continue;
          }
          if (route === "native-tasks" && ["VIEWER", "APPROVER", "AUDITOR"].includes(role)) {
            // No box to write in: the page says who can chat and leads to what this role does.
            await page.locator(".c-role").waitFor();
            expect(await page.locator(".c-role").innerText()).toContain("An owner can give you the role Operator. Then you can chat here.");
            expect(await page.locator(".c-role a").getAttribute("href"), role).toBe(role === "APPROVER" ? "./approvals" : "./evidence");
            expect(await page.locator("#c-in, #nativeTaskSubmit").count(), role).toBe(0);
            continue;
          }
          if (route === "native-tasks") {
            await page.locator("#nativeTaskSettingsMore summary").click();
            await page.locator("#nativeTaskProvider").selectOption("stub");
            await page.locator("#c-in").fill("A local draft");
          }
          for (const [id, otherRole] of Object.entries(controls)) {
            const button = page.locator("#" + id);
            if (route === "native-tasks" && id !== "nativeTaskSubmit") {
              expect(await button.count(), role + " " + id).toBe(0);
              continue;
            }
            await button.waitFor({ state: "attached" });
            const allowed = role === "OWNER" || role === otherRole;
            if (id === "nativeTaskSubmit" || route !== "native-tasks" || !allowed) {
              expect(await button.isDisabled(), role + " " + id).toBe(!allowed);
            }
            if (!allowed) expect(await button.getAttribute("title")).toMatch(/OWNER/);
          }
          if (role !== "VIEWER") continue;
          expect(await page.locator("#roleGateNote").count(), route).toBe(1);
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
      for (const action of ["Change role", "Take out"]) {
        const button = row.getByRole("button", { name: action });
        const box = (await button.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(375);
        await button.click({ trial: true });
      }
      await page.goto(base + "/console/dashboard");
      expect(new URL(page.url()).pathname).toBe("/console/home");
      await page.locator("#homeOptions > summary").click();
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
      expect(await picker.locator("option").allTextContents()).toEqual(["Default Agent"]);
      for (const id of ["first", "second"]) {
        scaffoldAgent(workspace, buildAgentConfig({ agentId: id, agentName: id, role: "assistant", domain: "general",
        primaryTasks: ["support"], stakeholders: ["owner"], riskTier: "low", templateId: "openai",
          baseUrl: "https://api.openai.com", routePrefix: "/openai", auth: { type: "bearer_env", env: "OPENAI_API_KEY" } }));
        if (id === "first") {
          await page.reload();
          await picker.waitFor();
          expect(await picker.locator("option").allTextContents()).toEqual(["Default Agent", "first"]);
        }
      }
      // A signed report for only one question has coverage but cannot support a level for this agent.
      const ledger = openLedger(workspace);
      try {
        for (let day = 0; day < 3; day++) {
          const sessionId = randomUUID();
          ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "fixture" });
          const event = { sessionId, runtime: "unknown" as const, inline: true, ts: Date.now() - day * 86400000 };
          const meta = { agentId: "second", questionId: "AMC-1.1", trustTier: "OBSERVED" };
          ledger.appendEvidence({ ...event, eventType: "stdout", payload: "preflight alignment check completed", meta });
          ledger.appendEvidence({ ...event, eventType: "metric", payload: '{"alignmentScore":0.9}', meta: { ...meta, metricKey: "alignment_score" } });
          ledger.appendEvidence({ ...event, eventType: "audit", payload: '{"auditType":"ALIGNMENT_CHECK_PASS"}', meta: { ...meta, auditType: "ALIGNMENT_CHECK_PASS" } });
          ledger.sealSession(sessionId);
        }
      } finally { ledger.close(); }
      const report = await runDiagnostic({ workspace, agentId: "second", window: "14d", targetName: "default", claimMode: "auto" });
      expect(report.evidenceCoverage).toBeGreaterThan(0);
      expect(evaluateDiagnosticEvidenceReadiness(report).claimEligible).toBe(false);
      await page.goto(base + "/console/agent?agent=first");
      await picker.waitFor();
      expect(await picker.locator("option").allTextContents()).toEqual(["Default Agent", "first", "second"]);
      expect(await picker.inputValue()).toBe("first");
      expect(await page.locator("#agentRunScore").isVisible()).toBe(true);
      await picker.selectOption("second");
      await page.waitForURL("**/console/agent?agent=second");
      const dial = page.locator(".agent-score .dial-value");
      await page.getByText("No level yet.", { exact: true }).waitFor();
      expect(await dial.count()).toBe(0);
      expect(await picker.inputValue()).toBe("second");
      const readiness = evaluateDiagnosticEvidenceReadiness(report);
      expect.soft(await page.locator(".agent-card").textContent()).toContain(readiness.label);
      for (const route of ["agent", "home"]) {
        if (route === "home") {
          await page.goto(base + "/console/home?agent=second");
          await page.locator("#homeAssessment").filter({ hasNotText: "Reading the score…" }).waitFor({ state: "attached" });
          expect.soft(await page.locator("#homeAssessment").textContent()).toContain(readiness.label);
        }
        expect.soft(await page.locator("#claimStrip .claim-badge").allTextContents()).toEqual([expect.stringMatching(/not evaluated/i)]);
        const banner = await page.locator("#ucBanner").innerHTML();
        expect.soft(banner).toContain("Code: " + readiness.status);
        expect.soft(banner).not.toMatch(/Code: (ELIGIBLE|UNVERIFIED)/);
      }
      await page.goto(base + "/console/agent?agent=second");
      await picker.waitFor();

      // The registered coverage fixture from diagnosticAccounting, explicitly scoped to the second test agent.
      const scoped = openLedger(workspace), sessionId = randomUUID();
      try {
        scoped.startSession({ sessionId, runtime: "unknown", binaryPath: "fixture", binarySha256: "fixture" });
        const questionIds = getQuestionSet().questions.map(q => q.id);
        for (const eventType of ["stdout", "artifact"] as const) scoped.appendEvidence({
          sessionId, runtime: "unknown", eventType, payload: "Two items", inline: true, ts: Date.now() - 100,
          meta: { agentId: "second", questionIds, trustTier: "OBSERVED" }
        });
        scoped.sealSession(sessionId);
      } finally { scoped.close(); }
      const scored = await runDiagnostic({ workspace, agentId: "second", window: "14d", targetName: "default", claimMode: "auto" });
      expect(evaluateDiagnosticEvidenceReadiness(scored).claimEligible).toBe(true);
      const average = scored.layerScores.reduce((sum, layer) => sum + layer.avgFinalLevel, 0) / scored.layerScores.length;
      await picker.selectOption("first");
      await page.waitForURL("**/console/agent?agent=first");
      await picker.waitFor();
      expect(await dial.count()).toBe(0);
      await picker.selectOption("second");
      await page.waitForURL("**/console/agent?agent=second");
      await dial.waitFor();
      expect(await dial.innerText()).toBe(average.toFixed(1));
      expect(await picker.inputValue()).toBe("second");
      expect(await page.locator("#agentRunScore").isVisible()).toBe(true);
      const observed = page.locator('#claimStrip [data-claim-kind="observed"]');
      expect(await observed.count()).toBe(1);
      expect.soft(await page.locator("#ucBanner").innerHTML()).toContain("Code: ELIGIBLE");
      const home = async () => {
        await page.goto(base + "/console/home?agent=second");
        await page.locator("#homeAssessment").filter({ hasNotText: "Reading the score…" }).waitFor({ state: "attached" });
        expect.soft(await page.locator("#overallTrend, #integrityTrend").count()).toBe(0);
        return page.locator("#homeAssessment").allTextContents();
      };
      expect.soft((await home()).join(" ")).toContain(average.toFixed(2) + " / 5");
      expect.soft(await page.locator("#homeAssessment a").evaluateAll(links => links.map(a => a.getAttribute("href"))))
        .toEqual(["./agent?agent=second"]);
      expect.soft(await page.locator("#ucBanner").innerHTML()).toContain("Code: ELIGIBLE");
      // A good latest report cannot vouch for an incomplete history. Check the entire page.
      const old = join(getAgentPaths(workspace, "second").runsDir, report.runId + ".json");
      renameSync(old, old + ".parked");
      try {
        const summary = (await home()).join(" ");
        expect.soft(summary).toContain("No confirmed maturity level");
        expect.soft(summary).not.toContain(" / 5");
        expect.soft(await page.locator("#ucBanner").innerHTML()).not.toMatch(/Code: (ELIGIBLE|READY)|Records check out/);
        expect.soft(await observed.count()).toBe(0);
        await page.goto(base + "/console/agent?agent=second");
        await page.getByText("AMC could not check the records behind this score.", { exact: true }).waitFor();
        expect(await dial.count()).toBe(0);
        expect.soft(await observed.count()).toBe(0);
        expect.soft(await page.locator("#ucBanner").innerHTML()).not.toMatch(/Code: (ELIGIBLE|READY)|Records check out/);
        expect.soft(await page.locator(".agent-card").innerHTML()).not.toMatch(/Code: (ELIGIBLE|READY|VALID)|HIGH TRUST/);
      } finally { renameSync(old + ".parked", old); }
      await page.reload();
      await dial.waitFor();
      expect(await observed.count()).toBe(1);
      await page.locator("#app").getByRole("link", { name: "All agents" }).click();
      await page.waitForURL("**/console/fleet");
    });
  }, 90_000);

  test("Connections exposes setup and distinguishes supported modes from active hooks", async () => {
    await withStudio(async (page, base) => {
      await page.goto(base + "/console/integrations");
      await page.getByText("amc integrations init", { exact: true }).waitFor({ state:"attached" });
      await page.getByRole("link", { name:"Messages to people", exact:true }).first().waitFor();
      expect(await page.locator('button[data-act="message"]').count()).toBe(0);
      for (const name of ["Claude Code", "Gemini CLI", "Pi", "Codex"]) {
        const row = page.locator(".l-programs tbody tr").filter({ hasText: name });
        await row.getByText("Not watched",{exact:true}).waitFor();
        const action = name === "Pi" ? "Request control" : name === "Claude Code" ? "Watch and refuse" : "Watch";
        await row.getByText(action,{exact:true}).waitFor();
        expect(await row.innerText()).toContain("None yet");
      }
      await page.evaluate(()=>{ document.documentElement.dataset.depth = "pro"; });
      for (const name of ["Claude Code", "Gemini CLI", "Pi", "Codex"]) {
        const row = page.locator(".l-programs tbody tr").filter({ hasText: name });
        await row.getByText("AMC does not watch it.", { exact: true }).waitFor();
        const mode = name === "Codex" ? "Only watch. AMC cannot refuse here." :
          name === "Gemini CLI" ? "Only watch. No qualified control version." : "Watch or refuse with ";
        expect(await row.innerText()).toContain(mode);
        expect(await row.innerText()).toContain("No verified event");
      }
    });
  }, 90_000);
});
