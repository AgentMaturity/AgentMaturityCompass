import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { activeControlPlan } from "../../src/catalog/compiler/activate.js";
import { assertStorageAdmission, checkScopedEgress, EgressBlocked } from "../../src/residency/checkEgress.js";
import { initDestinationRegistry, loadDestinationRegistrySnapshot } from "../../src/residency/destinationRegistry.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { aspireAnswers } from "./a4Harness.js";
import { ADAPT_ANSWERS, ASSEMBLE_ANSWERS, Journey } from "./a4Journey.js";

vi.setConfig({ testTimeout: 220_000 });
afterEach(cleanupGovernanceFixtures);
const path = "/stages/adapt/storage";

async function financeProject() {
  const j = await Journey.start();
  await j.throughAspire(aspireAnswers({ markets: ["US"], stations: ["wealth", "technology"] }));
  await j.stage("assemble", ASSEMBLE_ANSWERS);
  await j.propose("adapt", { ...ADAPT_ANSWERS, primaryStation: "wealth", domains: ["technology.platforms-data"],
    jurisdictions: ["US"], roles: ["deployer"], entityTypes: ["non_bank_financial_institution"],
    dataClasses: ["customer_financial"], useCases: ["reconciliation"] }, {}, []);
  await j.complete("adapt", await j.approve("adapt", "direction"));
  await j.build("adapt", []);
  return j;
}

test("the owner can set up the first local destination and the normal completion still needs two other reviewers", async () => {
  const j = await financeProject();
  const { workspace, alice, bob, audrey } = j.t;
  const gate = await j.approve("adapt", "completion");
  const open = await j.p.post(alice, "/stages/adapt/effects/a4.adapt.activate_plan/open", { gateId: gate.gateId });
  expect(open.body.code, JSON.stringify(open.body).slice(0, 260)).toBe("A4_PLAN_STORAGE_HELD");
  expect(activeControlPlan(workspace)).toBeNull();
  expect(loadDestinationRegistrySnapshot(workspace).state).toBe("missing");
  const prepare = { action: "inspect", jurisdiction: "US" };
  const currentBackend = process.env.AMC_SESSION_STORE;
  vi.stubEnv("AMC_SESSION_STORE", "unknown-backend");
  try {
    expect((await j.p.post(alice, path, prepare)).body.code).toBe("A4_LOCAL_STORAGE_REQUIRED");
  } finally { vi.stubEnv("AMC_SESSION_STORE", currentBackend); }
  expect((await j.p.post(audrey, path, prepare)).status).toBe(403);
  expect((await j.p.post(alice, path, { ...prepare, jurisdiction: "DE" })).status).toBe(400);
  expect((await j.p.post(alice, path, { ...prepare, storageUrl: "https://outside.invalid" })).status).toBe(400);
  const preview = await j.p.ok(alice, path, prepare);
  expect(preview.body.data).toMatchObject({ status: "REVIEW", jurisdiction: "US", providerAccess: false });
  expect(loadDestinationRegistrySnapshot(workspace).state).toBe("missing");
  const confirm = { action: "prepare", jurisdiction: "US", reviewDigest: preview.body.data!.reviewDigest, confirmLocalStorage: true };
  expect((await j.p.post(alice, path, { ...confirm, confirmLocalStorage: false })).status).toBe(400);
  expect((await j.p.post(alice, path, { ...confirm, reviewDigest: "0".repeat(64) })).status).toBe(409);
  expect((await j.p.post(bob, path, confirm)).status).toBe(409);
  expect(loadDestinationRegistrySnapshot(workspace).state).toBe("missing");
  const result = await j.p.ok(alice, path, confirm);
  expect(result.body.data).toMatchObject({ status: "READY", jurisdiction: "US", providerAccess: false });
  const registered = loadDestinationRegistrySnapshot(workspace);
  expect(registered.state).toBe("verified");
  expect((await j.p.post(alice, path, confirm)).status).toBe(409);
  expect(loadDestinationRegistrySnapshot(workspace)).toEqual(registered);
  expect(() => checkScopedEgress(workspace, "provider", "https://vendor.example.test")).toThrow(EgressBlocked);
  expect(activeControlPlan(workspace)).toBeNull();
  await j.openEffect("adapt", "completion", gate);
  const completed = await j.complete("adapt", gate);
  expect(completed.status).toBeLessThan(300);
  expect((await j.transitions()).at(-1)?.kind).toBe("EFFECT_FINISHED");
  expect(activeControlPlan(workspace)?.profile.deployment?.deploymentId).toBe(j.p.projectId);
  expect(assertStorageAdmission(workspace)).toMatchObject({ verdict: "allowed", destinationId: "a4-local" });
  expect(() => checkScopedEgress(workspace, "provider", "https://vendor.example.test")).toThrow(EgressBlocked);
  expect((await j.p.get(alice, "/verify")).body.data).toMatchObject({ report: { integrity: { status: "pass" } } });
});

test("changes to approved storage or to its profile are checked again before consuming the gate", async () => {
  const j = await financeProject();
  const { workspace, alice } = j.t;
  const gate = await j.approve("adapt", "completion");
  const preview = await j.p.ok(alice, path, { action: "inspect", jurisdiction: "US" });
  await j.p.ok(alice, path, { action: "prepare", jurisdiction: "US", reviewDigest: preview.body.data!.reviewDigest, confirmLocalStorage: true });
  await j.openEffect("adapt", "completion", gate);
  const old = loadDestinationRegistrySnapshot(workspace);
  if (old.state !== "verified" || !old.registry.profile) throw new Error("missing signed storage");
  const file = join(workspace, old.registry.profile.path);
  const original = readFileSync(file);
  writeFileSync(file, "{}");
  expect((await j.complete("adapt", gate)).body.code).toBe("A4_PLAN_STORAGE_HELD");
  expect(activeControlPlan(workspace)).toBeNull();
  writeFileSync(file, original);
  // Even a signed change that still admits this destination needs a new vote.
  initDestinationRegistry(workspace, { ...old.registry, rules: old.registry.rules.map(row => ({ ...row, ruleId: "updated" })) });
  expect((await j.complete("adapt", gate)).status).toBe(409);
  expect(activeControlPlan(workspace)).toBeNull();
  expect((await j.transitions()).some(row => row.kind === "GATE_CONSUMED" && row.body.gateId === gate.gateId)).toBe(false);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("an owner reviews the real storage location before enabling plan review in Studio", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const { pathToFileURL } = await import("node:url");
  const { resolve } = await import("node:path");
  const { randomUUID } = await import("node:crypto");
  const { fixtureSessionCookie } = await import("../helpers/ownerFactor.js");
  const built = await import(pathToFileURL(resolve("dist/studio/studioServer.js")).href) as typeof import("../../src/studio/studioServer.js");
  const j = await financeProject();
  await j.approve("adapt", "completion");
  const { workspace } = j.t;
  const web = process.env.AMC_SOURCE_WEBKIT === "1";
  const server = await built.startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: randomUUID() });
  try {
    const browser = await (web ? webkit : chromium).launch({ headless: true });
    try {
      const cookie = await fixtureSessionCookie(workspace, server.url, "alice", "p235-alice-password");
      const page = await browser.newPage({ viewport: { width: web ? 320 : 1280, height: 800 }, serviceWorkers: "block" });
      page.setDefaultTimeout(12_000);
      await page.context().addCookies([{ name: "amc_session", value: cookie.slice(cookie.indexOf("=") + 1), url: server.url }]);
      const actions: string[] = [], errors: string[] = [];
      page.on("pageerror", err => errors.push(err.message));
      page.on("request", req => { if (req.url().endsWith(path)) actions.push(String(req.postDataJSON().action)); });
      await page.route("**/*", req => new URL(req.request().url()).origin === server.url ? req.continue() : req.abort("blockedbyclient"));
      await page.goto(server.url + "/console/a4Project?project=" + encodeURIComponent(j.p.projectId) + "&card=activation");
      const card = page.locator('[data-card="activation"]');
      const choose = card.getByLabel("Where is this computer?");
      await check(card).toBeVisible({ timeout: 15_000 });
      await check(choose, (await card.innerText()).slice(0, 750)).toHaveValue("", { timeout: 6_000 });
      await check(card.locator('[data-a4-action="open-effect"]')).toBeDisabled();
      await choose.selectOption("US");
      expect(actions).toEqual([]);
      await card.getByRole("button", { name: "Review local storage" }).click();
      await check(card).toContainText("No model provider");
      expect(actions).toEqual(["inspect"]);
      expect(loadDestinationRegistrySnapshot(workspace).state).toBe("missing");
      const confirm = card.getByRole("button", { name: "Save local storage rule" });
      await check(confirm).toBeVisible();
      await check(card).toContainText("US");
      expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await card.getByRole("checkbox", { name: /allowed/ }).check();
      await confirm.click();
      await check(card.locator('[data-a4-action="open-effect"]')).toBeEnabled({ timeout: 12_000 });
      expect(actions).toEqual(["inspect", "prepare"]);
      expect(loadDestinationRegistrySnapshot(workspace).state).toBe("verified");
      expect(activeControlPlan(workspace)).toBeNull();
      await page.reload();
      await check(card.locator('[data-a4-action="open-effect"]')).toBeEnabled();
      await check(choose).toHaveCount(0);
      expect(actions).toEqual(["inspect", "prepare"]);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 180_000);
