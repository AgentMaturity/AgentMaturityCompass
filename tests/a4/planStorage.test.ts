import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { setUserRoles } from "../../src/auth/authApi.js";
import { activeControlPlan } from "../../src/catalog/compiler/activate.js";
import { assertStorageAdmission, checkEgress, checkScopedEgress, EgressBlocked } from "../../src/residency/checkEgress.js";
import { initDestinationRegistry, loadDestinationRegistrySnapshot } from "../../src/residency/destinationRegistry.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { aspireAnswers } from "./a4Harness.js";
import { ADAPT_ANSWERS, ASSEMBLE_ANSWERS, Journey } from "./a4Journey.js";
import { routeOnce } from "../e2e/route-once.mjs";

vi.setConfig({ testTimeout: 220_000 });
afterEach(cleanupGovernanceFixtures);
const path = "/stages/adapt/storage";

async function financeProject(job: Record<string, unknown> = {}) {
  const j = await Journey.start();
  await j.throughAspire(aspireAnswers({ ...job, markets: ["US"], stations: ["wealth", "technology"] }));
  await j.stage("assemble", ASSEMBLE_ANSWERS);
  await j.propose("adapt", { ...ADAPT_ANSWERS, primaryStation: "wealth", domains: ["technology.platforms-data"],
    jurisdictions: ["US"], roles: ["deployer"], entityTypes: ["non_bank_financial_institution"],
    dataClasses: ["customer_financial"], useCases: ["reconciliation"] }, {}, []);
  await j.complete("adapt", await j.approve("adapt", "direction"));
  await j.build("adapt", []);
  return j;
}

test("Adapt reserves a vote for an eligible auditor before and during a request, keeping the other recorded approval", async () => {
  const j = await financeProject();
  const { workspace, alice, bob, audrey } = j.t;
  const check = async () => (await j.p.get(alice, "/readiness?stage=adapt")).body.data!;
  const auditor = (enabled: boolean) => setUserRoles({ workspace, username: "audrey", roles: enabled ? ["AUDITOR"] : ["APPROVER"] });
  auditor(false);
  const preview = await check();
  expect(preview.nextGate).toMatchObject({ required: 2, eligible: 2, roleVote: "AUDITOR", missingRoleVotes: ["AUDITOR"] });
  expect(JSON.stringify(preview)).not.toContain("localRoles");
  auditor(true);
  expect((await check()).nextGate).toMatchObject({ required: 2, eligible: 3 });
  expect((await check()).nextGate).not.toHaveProperty("missingRoleVotes");
  const gate = await j.p.openGate(alice, "adapt", "completion");
  expect((await j.p.decide(bob, gate)).status).toBe(201);
  auditor(false);
  expect((await j.item("sod", "adapt"))?.reasonCodes).toContain("ROLE_MISSING:AUDITOR");
  // Bob's approval is already recorded. Giving him a second role cannot supply a second vote.
  setUserRoles({ workspace, username: "bob", roles: ["OWNER", "AUDITOR"] });
  expect((await j.item("sod", "adapt"))?.reasonCodes).toContain("ROLE_MISSING:AUDITOR");
  auditor(true);
  expect((await j.item("sod", "adapt"))?.reasonCodes).not.toContain("QUORUM_UNREACHABLE");
  expect((await j.p.decide(audrey, gate)).status).toBe(201);
  expect((await j.p.gate(alice, gate.gateId)).status).toBe("QUORUM_MET");
});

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
  const submission = { ...confirm, clientRequestId: "storage-funds-0001" };
  const result = await j.p.ok(alice, path, submission);
  expect(result.body.data).toMatchObject({ status: "READY", jurisdiction: "US", providerAccess: false });
  const registered = loadDestinationRegistrySnapshot(workspace);
  expect(registered.state).toBe("verified");
  const replay = await j.p.post(alice, path, submission);
  expect(replay.status).toBe(200);
  expect(replay.body.data).toEqual({ ...result.body.data, replay: true });
  expect((await j.p.post(alice, path, { ...submission, jurisdiction: "DE" })).body.code).toBe("REQUEST_CONFLICT");
  expect((await j.p.post(audrey, path, submission)).status).toBe(403);
  expect((await j.p.post(bob, path, submission)).status).toBe(409);
  expect((await j.p.post(alice, path, confirm)).status).toBe(409);
  expect(loadDestinationRegistrySnapshot(workspace)).toEqual(registered);
  expect(() => checkScopedEgress(workspace, "provider", "https://vendor.example.test")).toThrow(EgressBlocked);
  expect(activeControlPlan(workspace)).toBeNull();
  await j.openEffect("adapt", "completion", gate);
  const view = (await j.p.get(audrey)).body.data!.planStorage;
  expect(view).toMatchObject({ status: "REVIEWED_SETTINGS", destinationId: "a4-local", jurisdiction: "US",
    registrySha256: result.body.data!.registrySha256, channels: ["storage"], providerAccess: false, matchesReview: true,
    destinations: [{ hosts: ["workspace.invalid"], pathPrefixes: ["/evidence"] }] });
  const completed = await j.complete("adapt", gate);
  expect(completed.status).toBeLessThan(300);
  expect((await j.transitions()).at(-1)?.kind).toBe("EFFECT_FINISHED");
  expect(activeControlPlan(workspace)?.profile.deployment?.deploymentId).toBe(j.p.projectId);
  expect(assertStorageAdmission(workspace)).toMatchObject({ verdict: "allowed", destinationId: "a4-local" });
  expect(() => checkScopedEgress(workspace, "provider", "https://vendor.example.test")).toThrow(EgressBlocked);
  expect((await j.p.get(alice, "/verify")).body.data).toMatchObject({ report: { integrity: { status: "pass" } } });
});

test("existing storage and provider names stay usable beside a reserved Mac destination", async () => {
  const { governanceFixture } = await import("../governor/governanceFixture.js");
  const { workspace } = governanceFixture();
  const { localExampleDestination } = await import("../../src/residency/deviceDestination.js");
  const { ON_DEVICE_ORIGIN, ON_DEVICE_PATH } = await import("../../src/llm/providers/onDevice.js");
  const prior = { ...localExampleDestination("US"), destinationId: "a4-device-" + "e".repeat(24) };
  initDestinationRegistry(workspace, { schemaVersion: "amc.residency-destinations/v1", profile: null, rules: [], destinations: [
    { destinationId: "a4-device-storage", match: { hosts: ["office.example"] }, channels: ["storage"],
      region: { jurisdiction: "US", code: "local-sqlite" }, transferBasis: null },
    { ...prior, destinationId: "a4-device-" + "d".repeat(24), match: { hosts: ["other.example"] } }, prior
  ] });
  expect(checkEgress({ workspace, channel: "storage", url: "https://office.example" }).destinationId).toBe("a4-device-storage");
  expect(checkEgress({ workspace, channel: "provider", url: "https://other.example" }).destinationId).toMatch(/^a4-device-dd/);
  expect(() => checkEgress({ workspace, channel: "provider", providerId: "ondevice", url: ON_DEVICE_ORIGIN + ON_DEVICE_PATH }))
    .toThrow(EgressBlocked);
});


const packagedApp = process.platform === "darwin" && process.env.AMC_PREVIEW_TRY_BUNDLED && process.env.AMC_PREVIEW_TEST_APP;
if (packagedApp && process.env.AMC_PREVIEW_TEST_INVITES === "1") test("the installed Mac app keeps the audit choice separate for each invitation", async () => {
  const { installedInvites } = await import("./installedInvite.js");
  await installedInvites(packagedApp);
}, 240_000);

if (packagedApp) test("the installed Mac app completes a reviewed local example with a signed run summary", async () => {
  const { installedExample } = await import("./approvedDevice.js");
  const agent = "Invoice helper. Write one sentence asking the reviewer to check a repeated item. Begin with Please check. Give the invoice ID and the item.";
  const j = await financeProject({
    agent,
    audience: ["The accounts reviewer"], problem: "A line item may be listed twice.",
    goals: ["Ask for the check and name the repeated item in the same sentence. Leave out headings and commentary."],
    successMetrics: ["The message identifies the repeated item and asks for human review."]
  });
  await j.approve("adapt", "completion");
  await installedExample(packagedApp, j, agent);
}, 410_000);

test("only the exact reviewed Mac route can use an approved project and storage changes stop it", async () => {
  const { randomUUID } = await import("node:crypto");
  const { a4 } = await import("./a4Harness.js");
  const device = await import("../../src/llm/providers/onDevice.js");
  const j = await financeProject();
  const { workspace, alice, bob } = j.t;
  const gate = await j.approve("adapt", "completion");
  const here = { action: "inspect", jurisdiction: "US", allowDeviceExample: true };
  expect((await j.p.post(alice, path, here)).body.code).toBe("A4_MODEL_UNAVAILABLE");
  const available = vi.spyOn(device, "onDeviceModel").mockReturnValue(device.ON_DEVICE_MODEL);
  try {
    const preview = (await j.p.ok(alice, path, here)).body.data!;
    expect(preview).toMatchObject({ allowDeviceExample: true, providerAccess: true, deviceModel: device.ON_DEVICE_MODEL });
    const confirmation = { action: "prepare", jurisdiction: "US", reviewDigest: preview.reviewDigest, confirmLocalStorage: true };
    expect((await j.p.post(alice, path, confirmation)).body.code).toBe("A4_STORAGE_CHANGED");
    const storage = (await j.p.ok(alice, path, { ...confirmation, allowDeviceExample: true })).body.data!;
    const registered = loadDestinationRegistrySnapshot(workspace);
    if (registered.state !== "verified") throw new Error("expected a signed local declaration");
    const approvalId = await j.openEffect("adapt", "completion", gate);
    const view = (await j.p.get(bob)).body.data!.planStorage;
    expect(view).toMatchObject({ deviceModel: device.ON_DEVICE_MODEL, matchesReview: true, offlineOnly: false });
    const body = async () => ({ clientRequestId: randomUUID(), expectedHeadSeq: (await j.p.get(alice)).body.data!.headSeq,
      provider: "ondevice", connection: "local", model: device.ON_DEVICE_MODEL, example: "Fictional visitor item 16. Please check my draft." });
    const { activeUserRecord, createSession, revokeSessionByToken } = await import("../../src/auth/authApi.js");
    const signIn = () => createSession({ workspace, user: activeUserRecord(workspace, alice.userId)! }).token;
    const token = signIn();
    const review = (who: typeof alice, input: object, cookie = "amc_session=" + token, mode = "") =>
      a4(workspace, who, "POST", j.p.path + "/trial/" + mode + "review", input, { local: true, cookie });
    expect((await review(alice, await body())).status).toBeGreaterThanOrEqual(400);
    expect((await j.complete("adapt", gate)).status).toBeLessThan(300);
    const current = await body();
    const result = await review(alice, current);
    expect(result.status, JSON.stringify(result.body).slice(0, 300)).toBe(200);
    const { example, ...connection } = current;
    const { provider, clientRequestId, model, expectedHeadSeq } = connection;
    const station = { provider, clientRequestId, model, expectedHeadSeq, variant: 2 };
    const pair = { ...connection, level: "separate", drafts: [{ file: "a.txt", example }, { file: "b.txt", example }] };
    for (const response of [await review(alice, pair, undefined, "drafts/"), await review(alice, station, undefined, "station/")])
      expect(response.body.code, String(response.status)).toBe("A4_APPROVED_EXAMPLE_HELD");
    const approval = { approvalRequestId: approvalId, registrySha256: storage.registrySha256, planDigest: activeControlPlan(workspace)?.digest };
    expect(result.body.data).toMatchObject({ approvedPlan: approval, tools: "none", maxSteps: 1, provider: "ondevice", model: device.ON_DEVICE_MODEL });
    const project = (await j.p.get(alice)).body.data!;
    expect(project).toMatchObject({ approvedExample: { ...approval, model: device.ON_DEVICE_MODEL } });
    // M-05: the first work Studio's timer does (forecast, then the prompt refresh) writes AMC's own notices and builds the
    // pack again. The reviewers approved neither, and the AI is told neither, so the approved example stays. It also stays
    // when somebody builds the agent's context pack again and nothing in it changed.
    const { schedulerTickAsync } = await import("../../src/forecast/forecastPublication.js");
    const { promptSchedulerRunNowForApiAsync } = await import("../../src/prompt/promptSchedulerAsync.js");
    const { listAdvisories } = await import("../../src/forecast/forecastStore.js");
    const { promptLatestPackPath } = await import("../../src/prompt/promptPolicyStore.js");
    const { cgxBuildForApiAsync } = await import("../../src/cgx/cgxApi.js");
    const packFile = promptLatestPackPath(workspace, String(project.agentId)), approvedPack = readFileSync(packFile);
    expect(await schedulerTickAsync({ workspace, workspaceReady: true })).toMatchObject({ ran: true });
    expect(listAdvisories(workspace).length).toBeGreaterThan(0);
    await cgxBuildForApiAsync({ workspace, scope: "agent", targetId: String(project.agentId) });
    expect(await promptSchedulerRunNowForApiAsync({ workspace, agent: String(project.agentId) })).toMatchObject({ built: [{ agentId: project.agentId }] });
    expect(readFileSync(packFile).equals(approvedPack)).toBe(false);
    expect((await j.p.get(alice)).body.data).toMatchObject({ approvedExample: { ...approval, model: device.ON_DEVICE_MODEL } });
    const { trialBinding } = await import("../../src/studio/nativeTrialBinding.js");
    const { verifyApprovedExample } = await import("../../src/a4/a4DeviceReview.js");
    const binding = trialBinding.strip().parse(result.body.data);
    const { bindDispatchSession } = await import("../../src/auth/dispatchSession.js");
    const creator = "LOCAL_USER:" + alice.userId;
    const session = (value: string) => bindDispatchSession(workspace, {
      headers: { cookie: "amc_session=" + value }, url: j.p.path + "/trial/run", method: "POST"
    } as import("node:http").IncomingMessage, creator, current.clientRequestId);
    const original = session(token)!;
    expect(original?.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(result.body)).not.toContain(original.digest);
    expect(JSON.stringify(original)).not.toContain(token);
    const verify = (key = alice.userId, auth = original, request = current.clientRequestId) =>
      verifyApprovedExample(workspace, String(project.agentId), "LOCAL_USER:" + key, binding, request, auth);
    expect(verify()).toBe(true);
    expect(verify(bob.userId)).toBe(false);
    expect(verify(alice.userId, original, randomUUID())).toBe(false);
    expect((await review(alice, current, "")).status).toBe(403);
    expect((await review(bob, current)).status).toBe(403);
    // The local plan is binding even on a Mac that has a separate Codex account.
    const changedProvider = await review(alice, { ...current, provider: "codex", model: "codex-default", connection: "codex" });
    expect(changedProvider.status).toBe(409);
    expect(changedProvider.body.code).toBe("A4_APPROVED_EXAMPLE_HELD");
    for (const override of [{ model: "different" }, { provider: "llamacpp" }, { provider: "openai-responses", connection: "key" },
      { provider: "chatgpt", connection: "chatgpt" }, { practice: true, example: undefined }]) {
      expect((await review(alice, { ...current, ...override })).status).toBeGreaterThanOrEqual(400);
    }
    const request = { workspace, channel: "provider" as const, url: device.ON_DEVICE_ORIGIN + "/v1/chat/completions", providerId: "ondevice" };
    const wrong = vi.fn<typeof device.onDeviceTransport>();
    for (const transport of [undefined, wrong, device.onDeviceTransport]) expect(() => checkEgress(request, transport)).toThrow(EgressBlocked);
    expect(wrong).not.toHaveBeenCalled();
    expect(() => checkScopedEgress(workspace, "provider", "http://127.0.0.1:9931/v1/chat/completions")).toThrow(EgressBlocked);
    const second = signIn();
    const live = session(second)!;
    expect(live.digest).not.toBe(original.digest);
    const switched = await a4(workspace, alice, "POST", j.p.path + "/trial/run", {
      ...current, confirmed: true, reviewDigest: result.body.data!.reviewDigest }, { local: true, cookie: "amc_session=" + second });
    expect(switched.body.code).toBe("A4_REVIEW_CHANGED");
    revokeSessionByToken({ workspace, token });
    expect(verify()).toBe(false);
    expect((await review(alice, current)).status).toBe(403);
    expect(verify(alice.userId, live)).toBe(true);
    const perm = registered.registry;
    initDestinationRegistry(workspace, { ...perm, rules: perm.rules.map(row => ({ ...row, ruleId: "different" })) });
    expect((await j.p.get(alice)).body.data?.approvedExample).toBeUndefined();
    expect(verify(alice.userId, live)).toBe(false);
    const stopped = await a4(workspace, alice, "POST", j.p.path + "/trial/run", {
      ...current, confirmed: true, reviewDigest: result.body.data!.reviewDigest }, { local: true });
    expect(stopped.body.code).toBe("A4_APPROVED_EXAMPLE_HELD");
  } finally { available.mockRestore(); }
}, 240_000);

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
  expect((await j.p.get(j.t.audrey)).body.data!.planStorage).toMatchObject({ status: "REVIEW_CHANGED", matchesReview: false });
  expect((await j.complete("adapt", gate)).status).toBe(409);
  expect(activeControlPlan(workspace)).toBeNull();
  expect((await j.transitions()).some(row => row.kind === "GATE_CONSUMED" && row.body.gateId === gate.gateId)).toBe(false);
  // After the proper second vote, simulate one write failure at the plan journal boundary.
  await j.openEffect("adapt", "completion", gate);
  const catalog = await import("../../src/catalog/compiler/activate.js");
  const fault = vi.spyOn(catalog, "activateControlPlan").mockImplementationOnce(() => { throw new Error("simulated persistence failure"); });
  try {
    expect((await j.complete("adapt", gate)).status).toBeLessThan(300);
    expect(fault).toHaveBeenCalledOnce();
  } finally { fault.mockRestore(); }
  expect((await j.transitions()).at(-1)?.kind).toBe("EFFECT_FAILED");
  expect(activeControlPlan(workspace)).toBeNull();
  const giveFreshVotes = async (firstVote?: () => Promise<void>) => {
    await j.p.sync();
    const opened = (await j.transitions()).filter(row => row.kind === "EFFECT_GATE_OPENED").at(-1)!.body;
    const visible = (await j.p.get(j.t.bob)).body.data!;
    expect(visible.planStorage).toMatchObject({ approvalRequestId: opened.approvalRequestId, matchesReview: true });
    expect((await j.engineDecide(j.t.bob, opened)).status).toBeLessThan(300);
    await firstVote?.();
    expect((await j.engineDecide(j.t.owner, opened)).status).toBeLessThan(300);
  };
  if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
    const { studioProject } = await import("./studioProject.js");
    await studioProject(j, "activation", async (page, check) => {
      const card = page.locator('[data-card="activation"]');
      const start = card.getByRole("button", { name: "Re-open the plan review" });
      await check(start, (await card.innerText()).slice(0, 660)).toBeEnabled();
      const opened = page.waitForResponse(response => response.url().endsWith("/effects/a4.adapt.activate_plan/open"));
      await start.click();
      const response = await opened;
      expect(response.status(), (await response.text()).slice(0, 260)).toBeLessThan(300);
      await check(card).not.toContainText("The previous activation failed", { timeout: 15_000 });
      await check(card.locator('[name="engine-reason"]'), (await card.innerText()).slice(-850)).toBeVisible({ timeout: 6_000 });
      const run = card.getByRole("button", { name: "Retry activation" });
      await check(run).toHaveCount(0);
      // The other two users make their decisions while the owner keeps this very tab open.
      const reviewers = page.locator("[data-a4-second][data-plan-status]");
      await giveFreshVotes(async () => {
        await check(reviewers).toContainText("bob", { timeout: 22_000 });
        await check(reviewers).toContainText("1 of 2 approvals");
        await check(run).toHaveCount(0);
      });
      await check(reviewers).toContainText("a4-owner", { timeout: 22_000 });
      await check(run, (await card.innerText()).slice(0, 660)).toBeEnabled({ timeout: 22_000 });
      const retryGuide = page.locator(".a4-start").getByRole("button", { name: "Retry activation" });
      const reviewUrl = "**/approvals/requests/" + await reviewers.getAttribute("data-a4-second") + "/view*";
      await page.route(reviewUrl, route => route.fulfill({ status: 503, json: { error: "Names unavailable" } }));
      await check(reviewers).toContainText("unavailable", { timeout: 24_000 });
      await check(run).toBeDisabled();
      await check(retryGuide).toBeDisabled();
      expect(activeControlPlan(workspace)).toBeNull();
      await page.unroute(reviewUrl);
      await check(reviewers).toContainText("a4-owner", { timeout: 24_000 });
      await check(run).toBeEnabled();
      await check(retryGuide).toBeEnabled();
      await run.click();
      await check.poll(() => activeControlPlan(workspace)?.profile.deployment?.deploymentId, { timeout: 15_000 }).toBe(j.p.projectId);
    });
    await j.p.sync();
  } else {
    await j.openEffect("adapt", "completion", gate, []);
    await giveFreshVotes();
    expect((await j.complete("adapt", gate)).status).toBeLessThan(300);
  }
  expect((await j.transitions()).at(-1)?.kind).toBe("EFFECT_FINISHED");
  expect((await j.transitions()).filter(row => row.kind === "GATE_CONSUMED" && row.body.gateId === gate.gateId)).toHaveLength(1);
  expect(activeControlPlan(workspace)?.profile.deployment?.deploymentId).toBe(j.p.projectId);
}, 240_000);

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
      const page = await browser.newPage({ viewport: { width: web && process.env.AMC_DESKTOP_BROWSER !== "1" ? 320 : 1280, height: 800 }, serviceWorkers: "block" });
      page.setDefaultTimeout(12_000);
      await page.context().addCookies([{ name: "amc_session", value: cookie.slice(cookie.indexOf("=") + 1), url: server.url }]);
      const actions: string[] = [], errors: string[] = [];
      const confirmationIds: string[] = [];
      let interruptAccount = false, resumedAccount = false;
      let switchWhileReading: (() => Promise<void>) | undefined;
      let cancelledNavigation = false;
      let finishMembers!: () => void;
      const waitForChoice = new Promise<void>(resolveChoice => { finishMembers = resolveChoice; });
      page.on("pageerror", err => errors.push(err.message));
      page.on("request", req => { if (req.url().endsWith(path)) actions.push(String(req.postDataJSON().action)); });
      await page.route("**/*", async req => {
        if (new URL(req.request().url()).origin !== server.url) return req.abort("blockedbyclient");
        if (req.request().url().endsWith("/auth/me")) {
          if (interruptAccount) {
            interruptAccount = false;
            // The new page never loads. The current page must finish the outstanding review.
            // The response belongs to the old page, even after the 1500 ms wait has elapsed.
            const stale = await req.fetch();
            await switchWhileReading?.();
            switchWhileReading = undefined;
            await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
            cancelledNavigation = true;
            await page.waitForFunction(start => Date.now() >= start + 1700, await page.evaluate(() => Date.now()));
            return req.fulfill({ response: stale });
          } else if (cancelledNavigation) resumedAccount = true;
        }
        if (req.request().url().endsWith("/members")) await waitForChoice;
        if (req.request().url().endsWith(path)) {
          const input = req.request().postDataJSON();
          if (input.action === "prepare") {
            confirmationIds.push(String(input.clientRequestId));
            // On Chromium, send the write to the real API but lose its acknowledgement once.
            if (!web && confirmationIds.length === 1) {
              const saved = await req.fetch();
              expect(saved.status()).toBe(200);
              return req.abort("failed");
            }
          }
        }
        return req.continue();
      });
      await page.goto(server.url + "/console/a4Project?project=" + encodeURIComponent(j.p.projectId) + "&card=activation");
      const card = page.locator('[data-card="activation"]');
      const choose = card.getByLabel("Where is this computer?");
      await check(card).toBeVisible({ timeout: 15_000 });
      const start = page.locator(".a4-start");
      await check(start).toContainText("Switch these rules on?");
      await start.getByRole("button", { name: "Answer three questions" }).click();
      await check(page.locator("#pop").getByRole("button", { name: "Not now" })).toBeVisible();
      await page.locator("#pop").getByRole("button", { name: "Close" }).click();
      await check(card).toContainText("Signed only");
      expect(await card.innerText()).not.toContain("switched on");
      const outline = page.locator(".a4-outline");
      await check(outline).toContainText("Customer financial information");
      expect(await outline.innerText()).not.toMatch(/customer_financial|\.amc\//);
      await check(choose, (await card.innerText()).slice(0, 750)).toHaveValue("", { timeout: 6_000 });
      await check(card.locator('[data-a4-action="open-effect"]')).toBeDisabled();
      const offline = card.locator("[data-allow-offline]");
      await check(offline).not.toBeChecked();
      await choose.selectOption("US");
      await offline.check();
      await offline.evaluate(element => element.setAttribute("data-before-members", ""));
      interruptAccount = true;
      finishMembers();
      await check(card.locator("[data-before-members]")).toHaveCount(0, { timeout: 12_000 });
      expect(cancelledNavigation).toBe(true);
      expect(resumedAccount).toBe(true);
      await check(offline).toBeChecked();
      await check(choose).toHaveValue("US");
      // A different workspace account signed in on another tab. A stale owner page must
      // discard this editor when it comes back into view, before any storage request.
      const other = await fixtureSessionCookie(workspace, server.url, "bob", "p235-bob-password");
      const setAccount = (sessionCookie: string) => page.context().addCookies([{ name: "amc_session",
        value: sessionCookie.slice(sessionCookie.indexOf("=") + 1), url: server.url }]);
      interruptAccount = true;
      switchWhileReading = () => setAccount(other);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await check(page.locator("#app")).toContainText("Sign in again or reload this project");
      expect(switchWhileReading).toBeUndefined();
      await check(offline).toHaveCount(0);
      expect(actions).toEqual([]);
      await setAccount(cookie);
      await page.reload();
      await check(offline).not.toBeChecked();
      await choose.selectOption("US");
      await offline.check();
      expect(actions).toEqual([]);
      await card.getByRole("button", { name: "Review local storage" }).click();
      await check(card).toContainText("Connections to real models still need a separate rule");
      expect(await card.locator(".a4-storage-review").innerText()).toContain("Customer financial information");
      expect(await card.locator(".a4-storage-review").innerText()).not.toContain("customer_financial");
      expect(actions).toEqual(["inspect"]);
      expect(loadDestinationRegistrySnapshot(workspace).state).toBe("missing");
      await card.getByRole("button", { name: "Change location" }).click();
      await check(offline).not.toBeChecked();
      await choose.selectOption("US");
      actions.length = 0;
      await card.getByRole("button", { name: "Review local storage" }).click();
      // Consent appears only after Studio has read the project details again.
      await card.locator("[data-storage-confirm]").waitFor();
      await check(card.locator(".a4-storage-review")).toContainText("No model provider is allowed by this rule.");
      expect(actions).toEqual(["inspect"]);
      expect(loadDestinationRegistrySnapshot(workspace).state).toBe("missing");
      const confirm = card.getByRole("button", { name: "Save local storage rule" });
      await check(confirm).toBeVisible();
      await check(card).toContainText("US");
      expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await card.getByRole("checkbox", { name: /allowed/ }).check();
      await confirm.click();
      if (!web) await page.locator("#a4Retry").click();
      await check(card.locator('[data-a4-action="open-effect"]')).toBeEnabled({ timeout: 12_000 });
      const expected = web ? ["inspect", "prepare"] : ["inspect", "prepare", "prepare"];
      expect(actions).toEqual(expected);
      expect(new Set(confirmationIds).size).toBe(1);
      expect(loadDestinationRegistrySnapshot(workspace).state).toBe("verified");
      expect(activeControlPlan(workspace)).toBeNull();
      await page.reload();
      await check(card.locator('[data-a4-action="open-effect"]')).toBeEnabled();
      await check(choose).toHaveCount(0);
      expect(actions).toEqual(expected);
      const view = card.locator("[data-storage-declaration]");
      await check(view).toContainText("a4-local");
      await check(view).toContainText("US");
      await check(view).toContainText("No model provider");
      await card.locator('[data-a4-action="open-effect"]').click();
      await check(view).toContainText("These settings match the review request");
      await check(page.locator('[data-a4-action="complete"]:enabled')).toHaveCount(0);
      await check(card).toContainText("Awaiting completion");
      const auditor = await fixtureSessionCookie(workspace, server.url, "audrey", "p235-audrey-password");
      await page.context().addCookies([{ name: "amc_session", value: auditor.slice(auditor.indexOf("=") + 1), url: server.url }]);
      await page.reload();
      await check(view).toContainText("These settings match the review request");
      await check(view).toContainText("a4-local");
      await check(view).toContainText("US");
      expect(await view.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      const project = (await j.p.get(j.t.audrey)).body.data!;
      const id = String((project.planStorage as { approvalRequestId: string }).approvalRequestId);
      const agent = encodeURIComponent(String(project.agentId));
      const voteCookie = await fixtureSessionCookie(workspace, server.url, "bob", "p235-bob-password");
      await page.context().addCookies([{ name: "amc_session", value: voteCookie.slice(voteCookie.indexOf("=") + 1), url: server.url }]);
      const who = await (await page.request.get(server.url + "/auth/me")).json();
      expect((who.data ?? who).userId).toBe(j.t.bob.userId);
      const csrf = (who.data ?? who).nativeCsrfToken;
      expect(csrf).toBeTruthy();
      const row = page.locator(`[data-appr="${id}"]`);
      const projectList = "**/api/v1/a4/projects";
      await page.route(projectList, route => route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
      await page.goto(server.url + `/console/approvals?agent=${agent}`);
      await check(row).toBeVisible({ timeout: 15_000 });
      await check(row.locator("[data-approve], [data-deny], [data-esign]")).toHaveCount(0);
      await check(row).toContainText("Check the current plan");
      await page.unroute(projectList);
      await page.reload();
      await check(row.getByRole("link", { name: "Review plan and storage" })).toBeVisible({ timeout: 15_000 });
      const detail = await (await page.request.get(server.url + `/approvals/requests/${encodeURIComponent(id)}`)).json();
      const denied = await page.request.post(server.url + `/approvals/requests/${encodeURIComponent(id)}/decide`, {
        headers: { Origin: server.url, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": csrf },
        data: { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: (detail.data ?? detail).requestDigestSha256 }
      });
      expect(denied.status()).toBe(403);
      expect(await denied.text()).toMatch(/plan and storage/i);
      await page.goto(server.url + `/console/approvals?agent=${agent}&approval=${encodeURIComponent(id)}`);
      await check(row).toBeVisible({ timeout: 15_000 });
      await check(row.locator("[data-approve], [data-deny]")).toHaveCount(0);
      await row.getByRole("link", { name: "Review plan and storage" }).click();
      await check(view).toContainText("These settings match the review request", { timeout: 15_000 });
      await view.locator("summary").click();
      await check(view).toContainText("workspace.invalid");
      await check(view).toContainText("/evidence");
      expect(activeControlPlan(workspace)).toBeNull();
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  } finally { await server.close(); }
}, 180_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a storage refusal while the first comment is in flight leaves the change unconfirmed", async () => {
  const { studioProject } = await import("./studioProject.js");
  const j = await financeProject();
  await studioProject(j, "activation", async (page, check) => {
    let sent!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => { sent = resolve; });
    const release = new Promise<void>(resolve => { finish = resolve; });
    const writes: string[] = [];
    await page.route("**/comments", async route => {
      if (route.request().method() !== "POST") return route.continue();
      writes.push(route.request().postDataJSON().clientRequestId);
      sent();
      await release;
      await route.fulfill({ status: 503, json: { error: "Lost acknowledgement" } });
    });
    await page.route("**/events?*", async route => {
      await started;
      await route.fulfill({ status: 403, json: { ok: false, code: "AMC_RESIDENCY_EGRESS_BLOCKED", error: "Storage needs review." } });
    });
    try {
      const discussion = page.locator('[data-card="activation"] .a4-comments');
      await discussion.locator("summary").click();
      await discussion.locator('textarea[name="comment"]').fill("Please check the example.");
      await discussion.locator('[data-a4-action="comment"]').click();
      await check(page.locator("#a4StorageHold")).toBeVisible({ timeout: 15_000 });
      await check(page.locator("#app")).toContainText("Studio did not confirm");
      expect(writes).toHaveLength(1);
      const response = page.waitForResponse(reply => reply.url().endsWith("/comments") && reply.status() === 503);
      finish();
      await (await response).finished();
      await check(page.locator("[data-a4-action], #a4Retry")).toHaveCount(0);
      await check(page.locator("#app")).toContainText("Studio did not confirm");
    } finally { finish(); }
  });
}, 120_000);


if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a storage refusal during Retry retires every write while keeping the original request unconfirmed", async () => {
  const { studioProject } = await import("./studioProject.js");
  const j = await financeProject();
  await studioProject(j, "activation", async (page, check) => {
    const submissions: string[] = [];
    await page.route("**/comments", async route => {
      if (route.request().method() !== "POST") return route.continue();
      submissions.push(route.request().postDataJSON().clientRequestId);
      if (submissions.length === 1) return route.fulfill({ status: 503, json: { error: "Lost acknowledgement" } });
      await route.fulfill({ status: 403, json: { code: "AMC_RESIDENCY_EGRESS_BLOCKED", error: "Storage needs review." } });
    });
    const discussion = page.locator('[data-card="activation"] .a4-comments');
    await discussion.locator("summary").click();
    await discussion.locator('textarea[name="comment"]').fill("Please check the example.");
    await discussion.locator('[data-a4-action="comment"]').click();
    await page.locator("#a4Retry").click({ timeout: 12_000 });
    await check(page.locator("#a4StorageHold")).toBeVisible({ timeout: 10_000 });
    await check(page.locator("#app")).toContainText("Studio did not confirm");
    await check(page.locator("[data-a4-action], #a4Retry")).toHaveCount(0);
    expect(submissions).toHaveLength(2);
    expect(submissions[1]).toBe(submissions[0]);
    expect(submissions[0]).toBeTruthy();
  });
}, 120_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a storage refusal from details or presence retires project actions before the next poll", async () => {
  const { studioProject } = await import("./studioProject.js");
  // Both requests start with the first editable page of a project.
  const j = await Journey.start();
  await studioProject(j, "conversation", async (page, check) => {
    await check(page.locator('[data-card="conversation"] [data-a4-action="answers"]')).toBeEnabled();
    const url = page.url();
    const hidden = (value: boolean) => page.evaluate(next => {
      Object.defineProperty(document, "hidden", { configurable: true, value: next });
      document.dispatchEvent(new Event("visibilitychange"));
    }, value);
    for (const endpoint of ["members", "presence"]) {
      await page.goto("about:blank");
      // Keep interception active while Studio starts the three storage reads.
      let answered = false;
      await page.route("**/" + endpoint, async route => {
        if (answered) return route.continue();
        answered = true;
        await hidden(true);
        await route.fulfill({ status: 403, json: { code: "AMC_RESIDENCY_EGRESS_BLOCKED", error: "Storage review on " + endpoint } });
      });
      const refused = page.waitForResponse(reply => reply.url().endsWith("/" + endpoint) && reply.status() === 403);
      await page.goto(url);
      await refused;
      const hold = page.locator("#a4StorageHold");
      await check(hold).toHaveCount(1, { timeout: 12_000 });
      await check(hold).toBeHidden();
      await check(page.locator("[data-a4-action]")).toHaveCount(0);
      await hidden(false);
      await check(hold).toBeVisible();
      await check(page.locator("#app")).toContainText("Storage review on " + endpoint);
      await check(page.locator("#a4HoldIntegrity")).toBeVisible();
    }
  });
}, 120_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a storage hold explains a late integrity check and keeps project actions closed", async () => {
  const { studioProject } = await import("./studioProject.js");
  await studioProject(await Journey.start(), "conversation", async (page, check) => {
    const url = page.url();
    await page.goto("about:blank");
    let release!: () => void;
    const waiting = new Promise<void>(done => { release = done; });
    await page.route("**/members", route => route.fulfill({
      status: 403, json: { code: "AMC_RESIDENCY_EGRESS_BLOCKED", error: "Storage needs review." }
    }));
    await page.route("**/verify", async route => { await waiting; await route.abort(); });
    try {
      const requested = page.waitForRequest("**/verify");
      await page.goto(url);
      await requested;
      const actions = page.locator("[data-a4-action]");
      await check(actions).toHaveCount(0);
      await check(page.locator("#app")).toContainText("Studio could not load the storage details.", { timeout: 15_000 });
      await check(page.locator("#a4StorageHold")).toBeVisible();
      await check(page.locator("#app")).not.toHaveAttribute("aria-busy", "true");
      await check(actions).toHaveCount(0);
    } finally { release(); }
  });
}, 120_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a visible signed-only choice cannot consume a newer plan approval while refreshing", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const { pathToFileURL } = await import("node:url");
  const { resolve } = await import("node:path");
  const { randomUUID } = await import("node:crypto");
  const { fixtureSessionCookie } = await import("../helpers/ownerFactor.js");
  const built = await import(pathToFileURL(resolve("dist/studio/studioServer.js")).href) as typeof import("../../src/studio/studioServer.js");
  const j = await financeProject();
  const gate = await j.approve("adapt", "completion");
  const { workspace, alice } = j.t;
  const preview = await j.p.ok(alice, path, { action: "inspect", jurisdiction: "US" });
  await j.p.ok(alice, path, { action: "prepare", jurisdiction: "US", reviewDigest: preview.body.data!.reviewDigest, confirmLocalStorage: true });
  const server = await built.startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: randomUUID() });
  try {
    const browser = await (process.env.AMC_SOURCE_WEBKIT === "1" ? webkit : chromium).launch({ headless: true });
    let resumeEvents!: () => void, resumeAccount!: () => void;
    const votes = new Promise<void>(done => { resumeEvents = done; });
    const account = new Promise<void>(done => { resumeAccount = done; });
    try {
      const page = await browser.newPage({ serviceWorkers: "block" });
      const cookie = await fixtureSessionCookie(workspace, server.url, "alice", "p235-alice-password");
      await page.context().addCookies([{ name: "amc_session", value: cookie.slice(cookie.indexOf("=") + 1), url: server.url }]);
      let poll = false, refreshing = false, held = false;
      const attempts: number[] = [];
      await page.route("**/*", async route => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== server.url) return route.abort("blockedbyclient");
        if (url.pathname.endsWith("/events")) { poll = true; await votes; }
        if (refreshing && url.pathname.endsWith("/auth/me") && !held) { held = true; await account; }
        if (url.pathname.endsWith("/adapt/complete")) {
          attempts.push(Number(req.postDataJSON().expectedHeadSeq));
          return route.abort("blockedbyclient");
        }
        return route.continue();
      });
      await page.goto(server.url + "/console/a4Project?project=" + encodeURIComponent(j.p.projectId) + "&card=activation");
      const guide = page.locator(".a4-start");
      await guide.getByRole("button", { name: "Read and confirm" }).click({ timeout: 18_000 });
      const finish = page.locator("#pop").getByRole("button", { name: "Not now" });
      await check(finish).toBeVisible();
      await check.poll(() => poll, { timeout: 15_000 }).toBe(true);
      // A second tab opens the request, then two distinct workspace accounts approve it.
      await j.openEffect("adapt", "completion", gate);
      refreshing = true;
      resumeEvents();
      await check.poll(() => held, { timeout: 15_000 }).toBe(true);
      await check(finish).toBeVisible();
      await finish.click();
      resumeAccount();
      await check(guide.getByRole("button", { name: "Switch the rules on for every agent" })).toBeVisible({ timeout: 15_000 });
      expect(attempts).toEqual([]);
      const voters = guide.locator("[data-a4-second]");
      const signedRequest = await voters.getAttribute("data-a4-second");
      const detailRead = await page.request.get(server.url + "/approvals/requests/" + encodeURIComponent(signedRequest!) + "/view");
      expect(detailRead.status()).toBe(200);
      const details = await detailRead.json();
      expect(details.request?.approvalRequestId).toBe(signedRequest);
      const digest = await voters.getAttribute("data-plan-digest");
      expect(details.requestIntegrity.valid && details.chainIntegrity.valid).toBe(true);
      for (const decision of details.decisions) expect(decision.requestDigestSha256).toBe(digest);
      expect(details.status).toBe("QUORUM_MET");
      expect(details.decisions.map((row: { username: string }) => row.username)).toContain("a4-owner");

      await check(voters).toContainText("a4-owner");
      await check(voters).toContainText("bob");
      await check(voters).not.toContainText("audrey");
      const snapshot = loadDestinationRegistrySnapshot(workspace);
      if (snapshot.state !== "verified") throw new Error("missing signed storage");
      // An approved request must stop being offered even when a newer signed rule causes no project event.
      initDestinationRegistry(workspace, { ...snapshot.registry, rules: snapshot.registry.rules.map(rule => ({ ...rule, ruleId: "updated" })) });
      await check(guide).toContainText("The same people say yes once more", { timeout: 18_000 });
      await check(guide.getByRole("button", { name: "Ask them once more" })).toBeVisible();
      await check(page.locator('[data-a4-action="complete"]:enabled')).toHaveCount(0);
      await check(voters).toHaveCount(0);

      // The server refuses storage after a poll starts. The resulting read-only
      // page must stay hidden until this account is confirmed again.
      const visibility = (hidden: boolean) => page.evaluate(value => {
        Object.defineProperty(document, "hidden", { configurable: true, value });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
      await routeOnce(page, /\/events\?cursor=/, async route => {
        await visibility(true);
        await route.fulfill({ status: 403, json: { code: "AMC_RESIDENCY_EGRESS_BLOCKED", error: "Storage needs review." } });
      });
      const hold = page.locator("#a4StorageHold");
      await check(hold).toHaveCount(1, { timeout: 18_000 });
      await check(hold).toBeHidden();
      await visibility(false);
      await check(hold).toBeVisible();
      await check(page.locator('[data-a4-action="complete"]')).toHaveCount(0);
      await visibility(true);
      const bob = await fixtureSessionCookie(workspace, server.url, "bob", "p235-bob-password");
      await page.context().addCookies([{ name: "amc_session", value: bob.slice(bob.indexOf("=") + 1), url: server.url }]);
      await visibility(false);
      await check(page.locator("#app")).toContainText("Check your account");
      await check(hold).toHaveCount(0);
      expect(activeControlPlan(workspace)).toBeNull();
    } finally { resumeEvents(); resumeAccount(); await browser.close(); }
  } finally { await server.close(); }
}, 180_000);

test("a new revision keeps the active profile usable until a separate vote switches it", async () => {
  const j = await financeProject();
  const { workspace, alice, audrey } = j.t;
  const first = await j.approve("adapt", "completion");
  const here = { action: "inspect", jurisdiction: "US" };
  const trial = { ...here, allowOfflineProbe: true };
  const ready = (await j.p.ok(alice, path, trial)).body.data!;
  expect(ready).toMatchObject({ allowOfflineProbe: true, providerAccess: true });
  const confirm = { ...here, action: "prepare", reviewDigest: ready.reviewDigest, confirmLocalStorage: true };
  expect((await j.p.post(alice, path, confirm)).status).toBe(409);
  await j.p.ok(alice, path, { ...confirm, allowOfflineProbe: true });
  const request = { workspace, channel: "provider" as const, providerId: "stub", url: "http://stub.invalid/v1/messages" };
  // A forged provider label, arbitrary transport or URL alone can never claim the bounded rehearsal.
  expect(() => checkEgress(request)).toThrow(EgressBlocked);
  expect(() => checkScopedEgress(workspace, request.channel, request.url, request)).toThrow(EgressBlocked);
  const { stubProviderTransport } = await import("../../src/agent/stubProvider.js");
  const transport = stubProviderTransport();
  expect(() => checkEgress(request, async req => transport(req))).toThrow(EgressBlocked);
  expect(() => checkEgress({ ...request, providerId: "other" }, transport)).toThrow(EgressBlocked);
  expect(() => checkEgress({ ...request, url: request.url + "/other" }, transport)).toThrow(EgressBlocked);
  expect(checkEgress(request, transport)).toMatchObject({ verdict: "allowed", destinationId: "a4-offline-check" });

  await j.openEffect("adapt", "completion", first);
  expect((await j.complete("adapt", first)).status).toBeLessThan(300);
  const original = activeControlPlan(workspace)!;
  const registry = loadDestinationRegistrySnapshot(workspace);
  await j.p.ok(alice, "/reopen", { toStage: "adapt", reason: "also operate as a provider" });
  await j.propose("adapt", { ...ADAPT_ANSWERS, primaryStation: "wealth", domains: ["technology.platforms-data"],
    jurisdictions: ["US"], roles: ["provider", "deployer"], entityTypes: ["non_bank_financial_institution"],
    dataClasses: ["customer_financial"], useCases: ["reconciliation"] }, {}, []);
  await j.p.ok(alice, "/acknowledge", { itemId: "sod.self_provisioned", stage: "adapt",
    reason: "This local test uses different workspace accounts. They cannot show independent control." });
  await j.complete("adapt", await j.approve("adapt", "direction"));
  await j.build("adapt", []);
  const probe = await j.item("context_reaches_runtime_frame", "adapt");
  expect(probe, JSON.stringify(probe).slice(0, 530)).toMatchObject({ status: "READY" });
  const next = await j.approve("adapt", "completion");
  expect((await j.p.get(audrey)).body.data!.planStorage).toMatchObject({ status: "PROFILE_REQUIRED" });
  expect((await j.p.post(alice, "/stages/adapt/effects/a4.adapt.activate_plan/open", { gateId: next.gateId })).body.code).toBe("A4_PLAN_STORAGE_HELD");
  expect((await j.p.post(alice, path, { ...here, action: "prepare", reviewDigest: ready.reviewDigest, confirmLocalStorage: true })).status).toBe(409);
  const preview = (await j.p.ok(alice, path, here)).body.data!;
  expect(preview).toMatchObject({ status: "REVIEW", previousPlan: original.digest, providerAccess: true, action: "stage" });
  const staged = { ...here, action: "stage", reviewDigest: preview.reviewDigest, confirmProfileUpdate: true };
  expect((await j.p.post(audrey, path, staged)).status).toBe(403);
  expect((await j.p.post(alice, path, { ...staged, reviewDigest: ready.reviewDigest })).status).toBe(409);
  if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
    const { studioProject } = await import("./studioProject.js");
    await studioProject(j, "activation", async (page, check) => {
      const card = page.locator('[data-card="activation"]');
      await check(card).toContainText("Only the built-in offline rehearsal");
      await check(card.locator('[data-a4-action="open-effect"]')).toBeDisabled();
      await card.getByRole("button", { name: "Review this version" }).click();
      await check(card).toContainText("The current plan stays active", { timeout: 15_000 });
      await check(card).toContainText("US");
      expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await card.locator("[data-storage-confirm]").check();
      const updated = page.waitForResponse(response => response.url().endsWith(path) && response.request().method() === "POST");
      await card.getByRole("button", { name: "Prepare signed copy" }).click();
      expect((await (await updated).json()).data).toMatchObject({ status: "STAGED" });
      await check(card.locator('[data-a4-action="open-effect"]')).toBeEnabled({ timeout: 12_000 });
    });
  } else {
    const receipt = (await j.p.ok(alice, path, staged)).body.data!;
    expect(receipt).toMatchObject({ status: "STAGED" });
  }
  expect(activeControlPlan(workspace)?.digest).toBe(original.digest);
  expect(loadDestinationRegistrySnapshot(workspace)).toEqual(registry);
  expect(assertStorageAdmission(workspace)).toMatchObject({ destinationId: "a4-local" });
  expect(() => checkScopedEgress(workspace, "provider", "https://vendor.example.test")).toThrow(EgressBlocked);
  const versions = join(workspace, ".amc/residency/versions");
  expect(readdirSync(versions)).toHaveLength(1);
  const stagedFile = join(versions, readdirSync(versions)[0]!);
  const copy = readFileSync(stagedFile);
  const record = JSON.parse(copy.toString());
  writeFileSync(stagedFile, JSON.stringify({ ...record, signature: "AAAA" }));
  expect((await j.p.get(audrey)).body.data!.planStorage).toMatchObject({ status: "PROFILE_REQUIRED" });
  expect(assertStorageAdmission(workspace)).toMatchObject({ destinationId: "a4-local" });
  writeFileSync(stagedFile, copy);
  await j.openEffect("adapt", "completion", next);
  expect(activeControlPlan(workspace)?.digest).toBe(original.digest);
  expect((await j.complete("adapt", next)).status).toBeLessThan(300);
  const updated = activeControlPlan(workspace)!;
  expect(updated.digest).not.toBe(original.digest);
  expect(updated.profile.sha256).not.toBe(original.profile.sha256);
  writeFileSync(stagedFile, JSON.stringify({ ...record, profile: { ...record.profile, profileId: "changed" } }));
  expect(() => assertStorageAdmission(workspace)).toThrow(EgressBlocked);
  writeFileSync(stagedFile, copy);
  expect(loadDestinationRegistrySnapshot(workspace)).toEqual(registry);
  expect(assertStorageAdmission(workspace)).toMatchObject({ destinationId: "a4-local" });
  expect(() => checkScopedEgress(workspace, "provider", "https://vendor.example.test")).toThrow(EgressBlocked);
}, 900_000);

async function storageForVote() {
  const j = await financeProject();
  const { alice } = j.t;
  const gate = await j.approve("adapt", "completion");
  const here = { action: "inspect", jurisdiction: "US" };
  const preview = (await j.p.ok(alice, path, here)).body.data!;
  await j.p.ok(alice, path, { ...here, action: "prepare", reviewDigest: preview.reviewDigest, confirmLocalStorage: true });
  return { j, gate };
}

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("applying a plan waits for the checked names and withdraws on role loss without a project edit", async () => {
  const { studioProject } = await import("./studioProject.js");
  const { setUserRoles } = await import("../../src/auth/authApi.js");
  const { j, gate } = await storageForVote();
  const { workspace, alice } = j.t;
  const id = await j.openEffect("adapt", "completion", gate);
  const project = async () => (await j.p.get(alice)).body.data!;
  const before = await project();
  expect(before.planStorage).toMatchObject({ approvalRequestId: id, canRenew: false, matchesReview: true });
  await studioProject(j, "activation", async (page, check) => {
    let blocked = true, reads = 0;
    await page.route("**/approvals/requests/" + id + "/view*", async route => {
      reads++;
      if (blocked) return route.fulfill({ status: 503, json: { error: "Reviewer details unavailable" } });
      return route.continue();
    });
    await page.reload();
    const names = page.locator("[data-a4-second][data-plan-status]");
    const apply = page.locator('[data-a4-action="complete"]');
    const guide = page.locator(".a4-start").getByRole("button", { name: "Switch the rules on for every agent" });
    await check.poll(() => reads, { timeout: 18_000 }).toBeGreaterThan(0);
    await check(names).toContainText("unavailable");
    await check(apply).toBeDisabled();
    await check(guide).toBeDisabled();
    blocked = false;
    await check(names).toContainText("a4-owner", { timeout: 24_000 });
    await check(guide).toBeEnabled();
    await check(apply).toBeEnabled();

    // This changes the workspace role only. It does not append an A4 project transition or replace the request.
    setUserRoles({ workspace, username: "a4-owner", roles: ["VIEWER"] });
    const after = await project();
    expect(after.headSeq).toBe(before.headSeq);
    expect(after.planStorage).toMatchObject({ approvalRequestId: id, canRenew: true, matchesReview: true });
    await check(names).toHaveCount(0, { timeout: 24_000 });
    await check(page.locator('[data-a4-action="complete"]:enabled')).toHaveCount(0);
    await check(guide).toHaveCount(0);
    expect(activeControlPlan(workspace)).toBeNull();
  });
}, 180_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a stopped navigation without a browser cancellation event offers a sign-in check before resuming", async () => {
  const { studioProject } = await import("./studioProject.js");
  const j = await Journey.start();
  await studioProject(j, "conversation", async (page, check) => {
    await page.addInitScript(() => Object.defineProperty(window, "navigation", { configurable: true, value: undefined }));
    await page.reload();
    await check(page.locator("#app")).toBeVisible();
    const current = page.url();
    let finish!: () => void, requested = false;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    await page.route("**/console/waiting-destination", async route => {
      requested = true;
      await pending;
      await route.abort().catch(() => {});
    });
    try {
      await page.evaluate(() => {
        window.addEventListener("beforeunload", () => setTimeout(() => window.stop(), 350), { once: true });
        location.assign("/console/waiting-destination");
      });
      await check.poll(() => requested).toBe(true);
      await check(page.locator("#app")).toBeHidden();
      const resume = page.getByRole("button", { name: "Stay on this page" });
      await check(resume).toBeVisible({ timeout: 10_000 });
      const identity = page.waitForResponse("**/auth/me");
      await resume.click();
      expect((await identity).status()).toBe(200);
      await check(page.locator("#app")).toBeVisible({ timeout: 12_000 });
      await check(resume).toHaveCount(0);
      expect(page.url()).toBe(current);
    } finally { finish(); }
  });
}, 90_000);


if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a slow navigation cannot start account reads on the departing project", async () => {
  const { studioProject } = await import("./studioProject.js");
  const j = await Journey.start();
  await studioProject(j, "conversation", async page => {
    const observations: string[] = [];
    page.on("console", line => { if (line.text().startsWith("departure:")) observations.push(line.text()); });
    await page.evaluate(() => {
      const request = window.fetch.bind(window);
      let departing = false;
      window.addEventListener("beforeunload", () => {
        departing = true;
        console.info("departure:started");
        setTimeout(() => window.dispatchEvent(new Event("focus")), 1800);
      });
      window.fetch = (input, init) => {
        if (departing && String(input).includes("/auth/me")) console.info("departure:account read");
        return request(input, init);
      };
    });
    await page.route("**/console/slow-destination", async route => {
      // A normal link can leave the old context alive while the next response is being built.
      await new Promise(resolve => setTimeout(resolve, 3200));
      await route.fulfill({ contentType: "text/html", body: "<h1>Next page</h1>" });
    });
    await page.goto(new URL("/console/slow-destination", page.url()).href);
    expect(observations).toEqual(["departure:started"]);
  });
}, 90_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("leaving the project cancels the four optional reads and a cancelled navigation recovers", async () => {
  const { studioProject } = await import("./studioProject.js");
  const { j } = await storageForVote();
  await studioProject(j, "activation", async (page, check) => {
    await page.addInitScript(() => {
      const request = window.fetch.bind(window);
      const seen = new Set<string>();
      const stopped = new Set<string>();
      const done = new Set<string>();
      const mark = (tag: string, count: number) => document.documentElement.setAttribute(tag, String(count));
      window.fetch = async (input, init) => {
        const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
        if (!/\/api\/v1\/a4\/projects\/[^/]+\/(comments|evidence|members|revisions\/diff)$/.test(path)) return request(input, init);
        if (seen.has(path)) {
          const result = await request(input, init);
          if (result.ok) { done.add(path); mark("data-refreshed", done.size); }
          return result;
        }
        seen.add(path);
        mark("data-started", seen.size);
        // Keep the first four detail reads in flight until navigation. Do not touch any write.
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 7500);
          const stop = () => {
            clearTimeout(timer);
            stopped.add(path);
            mark("data-stopped", stopped.size);
            resolve();
          };
          if (init?.signal?.aborted) stop();
          else init?.signal?.addEventListener("abort", stop, { once: true });
        });
        return request(input, init);
      };
    });
    await page.reload();
    await check(page.locator("html")).toHaveAttribute("data-started", "4", { timeout: 15_000 });
    await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
    await check(page.locator("html")).toHaveAttribute("data-stopped", "4", { timeout: 2000 });
    await check(page.locator("html")).toHaveAttribute("data-refreshed", "4", { timeout: 15_000 });
    await check(page.locator('[data-card="activation"]')).toBeVisible();
  });
}, 180_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test.each(["change owner", "fail comments"])(
  "the Aspire detail reads cannot keep the previous session or hang after a failure (%s)", async scenario => {
    const { studioProject } = await import("./studioProject.js");
    const { fixtureSessionCookie } = await import("../helpers/ownerFactor.js");
    const j = await Journey.start();
    await studioProject(j, "conversation", async (page, check) => {
      const origin = new URL(page.url()).origin;
      const other = await fixtureSessionCookie(j.t.workspace, origin, "bob", "p235-bob-password");
      await page.addInitScript(mode => {
        const request = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
          if (mode === "fail comments" && path.endsWith("/comments")) {
            return new Response(JSON.stringify({ error: "Could not load comments" }), { status: 503 });
          }
          if (path.endsWith("/evidence")) {
            const root = document.documentElement;
            root.setAttribute("data-evidence", "waiting");
            await new Promise<void>(resolve => {
              const timer = setTimeout(resolve, 12000);
              const stop = () => {
                clearTimeout(timer);
                root.setAttribute("data-evidence", "stopped");
                resolve();
              };
              if (init?.signal?.aborted) stop();
              else init?.signal?.addEventListener("abort", stop, { once: true });
            });
          }
          return request(input, init);
        };
      }, scenario);
      await page.reload();
      const html = page.locator("html");
      if (scenario === "fail comments") {
        await check(html).toHaveAttribute("data-evidence", "stopped", { timeout: 12_000 });
        return;
      }
      await check(html).toHaveAttribute("data-evidence", "waiting", { timeout: 12_000 });
      await check(page.locator(".a4-storage-review")).toHaveCount(0);
      const draft = page.locator('.a4-approvals [name="reason"]');
      await draft.evaluate(input => { (input as HTMLTextAreaElement).value = "Draft for the original account"; });
      await page.context().addCookies([{ name: "amc_session", value: other.slice(other.indexOf("=") + 1), url: origin }]);
      await page.evaluate(() => window.dispatchEvent(new Event("beforeunload")));
      await check(html).toHaveAttribute("data-evidence", "stopped");
      await check(page.getByRole("heading", { name: "Check your account" })).toBeVisible({ timeout: 8_000 });
      await check(draft).toHaveCount(0);
    });
  }, 90_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test.each(["loaded draft", "first read", "cancelled after load"])(
  "returning to Aspire must check the original account (%s)", async scenario => {
    const { studioProject } = await import("./studioProject.js");
    const { fixtureSessionCookie } = await import("../helpers/ownerFactor.js");
    const j = await Journey.start();
    await studioProject(j, "conversation", async (page, check) => {
      const origin = new URL(page.url()).origin;
      const other = await fixtureSessionCookie(j.t.workspace, origin, "bob", "p235-bob-password");
      const draft = page.locator('.a4-approvals [name="reason"]');
      if (scenario === "first read") {
        await page.addInitScript(() => {
          const request = window.fetch.bind(window);
          window.fetch = async (input, init) => {
            const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
            const response = await request(input, init);
            if (/\/api\/v1\/a4\/projects\/[^/]+\/gates$/.test(path)) {
              document.documentElement.dataset.gates = "received";
              await new Promise<void>(resolve => window.addEventListener("beforeunload", () => resolve(), {once:true}));
            }
            return response;
          };
        });
        await page.reload();
        await check(page.locator("html")).toHaveAttribute("data-gates", "received", { timeout: 15_000 });
      } else {
        const loaded = page.waitForResponse(r => r.url().endsWith("/presence") && r.request().method() === "POST");
        await page.reload();
        await loaded;
        await check(page.locator(".a4-storage-review")).toHaveCount(0);
        await draft.evaluate(input => {
          (input as HTMLTextAreaElement).value = "Private draft";
          input.dispatchEvent(new Event("input", { bubbles:true }));
        });
      }
      await page.context().addCookies([{ name: "amc_session", value: other.slice(other.indexOf("=") + 1), url: origin }]);
      await page.evaluate(mode => {
        if (mode === "loaded draft") document.dispatchEvent(new Event("visibilitychange"));
        else window.dispatchEvent(new Event("beforeunload"));
      },scenario);
      await check(page.getByRole("heading", { name: "Check your account" })).toBeVisible({ timeout: 8_000 });
      await check(draft).toHaveCount(0);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await check(page.getByRole("heading", { name: "Check your account" })).toBeVisible();
    });
  }, 90_000);

async function movePolicy(workspace: string) {
  const { loadOpsPolicy, opsPolicyPath, signOpsPolicy } = await import("../../src/ops/policy.js");
  const policy = loadOpsPolicy(workspace);
  policy.opsPolicy.backups.excludePaths.push("a4-projects/example/private");
  writeFileSync(opsPolicyPath(workspace), JSON.stringify(policy));
  signOpsPolicy(workspace);
}

test("before opening a review a policy change still leads to editing the Adapt answers", async () => {
  const { j } = await storageForVote();
  const { workspace, alice } = j.t;
  await movePolicy(workspace);
  const project = (await j.p.get(alice)).body.data!;
  const readiness = (await j.p.get(alice, "/readiness?stage=adapt")).body.data!;
  const { nextMove } = await import("../../src/console/assets/a4Start.js");
  const move = nextMove({ project, readiness, stage: "adapt", me: { roles: ["OWNER"], username: "alice" } } as never);
  expect.soft(project.planStorage).not.toMatchObject({ status: "RESOURCE_DRIFTED" });
  expect(move).toMatchObject({ act: { label: "Change an answer" } });
}, 180_000);

test("a change to an operating policy withdraws the plan and stops approval and denial", async () => {
  const { j, gate } = await storageForVote();
  const { workspace, alice, bob, owner } = j.t;
  const id = await j.openEffect("adapt", "completion", gate, []);
  const pending = (await j.transitions()).filter(link => link.kind === "EFFECT_GATE_OPENED").at(-1)!.body;
  expect((await j.p.get(alice)).body.data!.planStorage).toMatchObject({ approvalRequestId: id, matchesReview: true });
  if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
    const { studioProject } = await import("./studioProject.js");
    await studioProject(j, "activation", async (page, check) => {
      const card = page.locator('section[data-card="activation"]');
      const offer = page.locator("[data-m-approvals]").getByRole("button", { name: "Sign decision" });
      await offer.click();
      const form = page.getByRole("form", { name: "Sign this decision" });
      await form.locator('input[name="reason"]').fill("I checked the signed settings.");
      let passwordOffered = false;
      await page.exposeFunction("recordPasswordStep", () => { passwordOffered = true; });
      await page.evaluate(() => {
        const added = new MutationObserver(() => {
          if (document.querySelector('[name="esign-password"]')) void (window as unknown as { recordPasswordStep(): void }).recordPasswordStep();
        });
        added.observe(document.body, { childList: true, subtree: true });
      });
      // The policy changes while the reviewer holds the original signed statement.
      await page.route("**/signing-statement?*", async route => {
        const original = await route.fetch();
        await movePolicy(workspace);
        await route.fulfill({ response: original });
      });
      await form.getByRole("button", { name: "Show what I will sign" }).click();
      await check(card).toContainText("A policy or resource changed", { timeout: 12_000 });
      await check(offer).toHaveCount(0);
      expect(passwordOffered).toBe(false);
    }, "bob");
  } else await movePolicy(workspace);
  const project = (await j.p.get(alice)).body.data!;
  expect.soft(project.planStorage).toMatchObject({ approvalRequestId: null, matchesReview: false, status: "RESOURCE_DRIFTED" });
  const readiness = (await j.p.get(alice, "/readiness?stage=adapt")).body.data!;
  expect.soft(readiness.items).toContainEqual(expect.objectContaining({ id: "plan_review_opened", reasonCodes: ["RESOURCE_DRIFTED"] }));
  expect.soft((await j.engineDecide(bob, pending)).body.code).toBe("RESOURCE_DRIFTED");
  expect.soft((await j.engineDecide(owner, pending, "deny")).body.code).toBe("RESOURCE_DRIFTED");
  expect(activeControlPlan(workspace)).toBeNull();
}, 180_000);

test("both accepted and malformed signing bodies discard the credential before leaving the project route", async () => {
  const { a4Workspace, a4, A4Project } = await import("./a4Harness.js");
  const { workspace, owner } = a4Workspace();
  const project = await A4Project.create(workspace, owner);
  const url = project.path + "/approvals/apprreq_" + "0".repeat(32) + "/approve";
  const esign = { meaning: "approval", statementSha256: "0".repeat(64), password: "fixture-never-retained" };
  const data = { esign, reason: "check", expectedRequestDigestSha256: "0".repeat(64) };
  const raw = vi.spyOn(JSON, "parse");
  try {
    expect((await a4(workspace, owner, "POST", url, { ...data, clientRequestId: "not-used" })).status).toBe(400);
    expect((await a4(workspace, owner, "POST", url, data)).status).toBe(404);
    const bodies = raw.mock.results.map(row => row.value as { esign?: { password?: unknown; statementSha256?: unknown } })
      .filter(value => value?.esign?.statementSha256 === esign.statementSha256);
    expect(bodies.length).toBeGreaterThanOrEqual(2);
    expect(bodies.every(body => body.esign?.password === "")).toBe(true);
  } finally { raw.mockRestore(); }
}, 60_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test.each(["approve", "deny"] as const)(
  "a plan requiring electronic signatures can be decided only by the signed-in project reviewers (%s)", async (verb) => {
  const { j, gate } = await storageForVote();
  const { workspace, alice, bob } = j.t;
  const operator = await import("../../src/vault/operatorContext.js");
  const { listUsers, createSession } = await import("../../src/auth/authApi.js");
  const { installEsignPolicy } = await import("../../src/esign/esignPolicyAdmin.js");
  const { policyYaml } = await import("../esign/esignHarness.js");
  const { checkApprovalSignatures, esignReport } = await import("../../src/esign/esignVerify.js");
  const { studioProject } = await import("./studioProject.js");
  const sessionTokenFile = join(workspace, "..", "owner-esign-fixture.session");
  const user = listUsers(workspace).find(row => row.userId === alice.userId)!;
  const { token } = createSession({ workspace, user });
  writeFileSync(sessionTokenFile, token, { mode: 0o600, flag: "wx" });
  for (const name of operator.AGENT_ENV_MARKERS) vi.stubEnv(name, "");
  const witness = vi.spyOn(operator, "interactiveOperator").mockReturnValue({ ok: true });
  try {
    await installEsignPolicy({ workspace, sessionTokenFile, bytes: policyYaml([{ select: "approval:class:SECURITY", meanings: ["approval"] }]) });
  } finally { witness.mockRestore(); }
  const approvalId = await j.openEffect("adapt", "completion", gate, []);
  const pending = (await j.transitions()).filter(link => link.kind === "EFFECT_GATE_OPENED").at(-1)!.body;
  const agent = String((await j.p.get(alice)).body.data!.agentId);
  const events = vi.spyOn(await import("../../src/ops/audit.js"), "appendOpsAuditEvent");
  const people = vi.spyOn(await import("../../src/auth/humanLog.js"), "appendHumanActionEvent");
  try {
    const unsigned = await j.engineDecide(bob, pending);
    expect(unsigned.status).toBe(409);
    expect(JSON.stringify(unsigned.body)).toMatch(/signature/i);
    expect.soft(events.mock.calls.map(([e]) => e.auditType).filter(type => type.includes("APPROVAL"))).toEqual([]);
    expect.soft(people.mock.calls.filter(([e]) => e.type === "HUMAN_APPROVAL_DECISION")).toHaveLength(0);
  } finally { events.mockRestore(); people.mockRestore(); }
  const verify = () => checkApprovalSignatures(workspace, agent, approvalId);
  expect(verify().signatures).toHaveLength(0);
  const signers = verb === "deny" ? ["bob"] as const : ["bob", "a4-owner"] as const;
  for (const login of signers) {
    await studioProject(j, "activation", async (page, check) => {
      const card = page.locator('section[data-card="activation"]');
      const button = page.locator("[data-m-approvals]").getByRole("button", { name: "Sign decision" });
      await check(button).toBeEnabled({ timeout: 15_000 });
      await button.click();
      const sign = page.getByRole("form", { name: "Sign this decision" });
      expect(await sign.locator('select[name="decision"] option').allTextContents()).toEqual(["Approve", "Deny"]);
      if (verb === "deny") await sign.locator('select[name="decision"]').selectOption("DENY");
      await sign.locator('input[name="reason"]').fill("I checked the storage location and this plan.");
      await sign.getByRole("button", { name: "Show what I will sign" }).click();
      const password = sign.locator('input[type="password"]');
      await check(password).toBeVisible({ timeout: 15_000 });
      const submit = sign.getByRole("button", { name: "Sign and record the decision" });
      const vote = async (value: string) => {
        await password.fill(value);
        const sent = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/approvals/" + approvalId + "/" + verb));
        await submit.click();
        const response = await sent;
        const parsed = response.request().postDataJSON();
        expect(parsed.clientRequestId).toBeUndefined();
        expect(parsed.esign.password === value).toBe(true);
        expect((await response.text()).includes(value)).toBe(false);
        return response.status();
      };
      if (login === "bob" && verb === "approve") {
        expect(await vote("not-the-right-password")).toBe(403);
        await check(password).toHaveValue("");
        expect(verify().signatures).toHaveLength(0);
        const origin = new URL(page.url()).origin;
        const who = await (await page.request.get(origin + "/auth/me")).json();
        const headers = { origin, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": (who.data ?? who).nativeCsrfToken };
        const reason = "I checked the storage location and this plan.";
        const query = new URLSearchParams({ decision: "APPROVE_EXECUTE", reason, meaning: "approval" });
        const statement = await (await page.request.get(origin + "/api/approvals/" + agent + "/" + approvalId + "/signing-statement?" + query)).json();
        const url = origin + "/api/v1/a4/projects/" + j.p.projectId + "/approvals/" + approvalId + "/approve";
        const esign = { password: "p235-bob-password", meaning: "approval", statementSha256: statement.statementSha256 };
        const data = { reason, expectedRequestDigestSha256: statement.requestBindingDigest, esign };
        const tryDecision = (change: Record<string, unknown>) => page.request.post(url, { headers, data: { ...data, ...change } });
        expect((await tryDecision({ clientRequestId: "must-not-record-a-hash" })).status()).toBe(400);
        expect((await tryDecision({ expectedRequestDigestSha256: "0".repeat(64) })).status()).toBe(409);
        expect((await tryDecision({ reason: "A different reason" })).status()).toBe(409);
        expect(verify().signatures).toHaveLength(0);
      }
      expect(await vote(login === "bob" ? "p235-bob-password" : "p235-owner-password")).toBe(201);
      await check(page.getByText(/Signed and recorded/).first()).toBeVisible();
      if (verb === "deny") await check(card).toContainText("A reviewer declined this plan", { timeout: 10_000 });
    }, login);
  }
  if (verb === "deny") {
    expect(verify().signatures).toHaveLength(1);
    expect(esignReport([verify()]).exitCode).toBe(0);
    const { approvalStatusPayload } = await import("../../src/approvals/approvalEngine.js");
    expect(approvalStatusPayload({ workspace, agentId: agent, approvalId }).status).toBe("DENIED");
    const stopped = await j.complete("adapt", gate);
    expect(stopped.status, JSON.stringify(stopped.body).slice(0, 240)).toBe(409);
    expect(stopped.body.code).toBe("EFFECT_QUORUM_INSUFFICIENT");
    expect(activeControlPlan(workspace)).toBeNull();
    return;
  }
  expect(verify().signatures).toHaveLength(2);
  expect(esignReport([verify()]).exitCode).toBe(0);
  await j.complete("adapt", gate);
  expect(activeControlPlan(workspace)).not.toBeNull();
}, 240_000);

test("a changed membership withdraws the old plan request before either decision", async () => {
  const { j, gate } = await storageForVote();
  const { workspace, alice, bob, owner } = j.t;
  const id = await j.openEffect("adapt", "completion", gate, []);
  const pending = (await j.transitions()).filter(link => link.kind === "EFFECT_GATE_OPENED").at(-1)!.body;
  const project = async () => (await j.p.get(alice)).body.data!;
  expect((await project()).planStorage).toMatchObject({ approvalRequestId: id, matchesReview: true });
  const { addUser } = await import("../../src/auth/authApi.js");
  const member = addUser({ workspace, username: "new-reader", roles: ["AUDITOR"], password: "test-reader-password" });
  await j.p.addMember(alice, member, ["reviewer"]);
  expect((await project()).gates).toMatchObject({ completion: { status: "STALE" } });
  expect((await project()).planStorage).toMatchObject({ approvalRequestId: null, matchesReview: false });
  expect((await j.engineDecide(bob, pending)).body.code).toBe("A4_PLAN_STORAGE_HELD");
  expect((await j.engineDecide(owner, pending, "deny")).body.code).toBe("A4_PLAN_STORAGE_HELD");
  expect(activeControlPlan(workspace)).toBeNull();
}, 180_000);

test("a storage edit between votes needs a new review but cannot erase a member’s denial", async () => {
  const j = await financeProject();
  const { workspace, alice, owner, bob } = j.t;
  const gate = await j.approve("adapt", "completion");
  const preview = await j.p.ok(alice, path, { action: "inspect", jurisdiction: "US" });
  await j.p.ok(alice, path, { action: "prepare", jurisdiction: "US", reviewDigest: preview.body.data!.reviewDigest, confirmLocalStorage: true });
  const old = loadDestinationRegistrySnapshot(workspace);
  if (old.state !== "verified") throw new Error("missing signed storage");
  const update = (id: string) => initDestinationRegistry(workspace, { ...old.registry,
    rules: old.registry.rules.map(row => ({ ...row, ruleId: id })) });
  const id = await j.openEffect("adapt", "completion", gate, [bob]);
  const opened = async () => (await j.transitions()).filter(link => link.kind === "EFFECT_GATE_OPENED").at(-1)!.body;
  const pending = await opened();
  const { decideApprovalInStudio } = await import("../../src/approvals/approvalStudioService.js");
  const { decideApprovalForIntent } = await import("../../src/approvals/approvalEngine.js");
  const identity = { username: "a4-owner", userId: owner.userId };
  const intent = { workspace, agentId: String((await j.p.get(owner)).body.data!.agentId) };
  const expectedRequestDigestSha256 = String(pending.requestDigestSha256);
  for (const decision of ["APPROVE_EXECUTE", "DENY"] as const) {
    await expect(decideApprovalInStudio({ ...intent, approvalRequestId: id,
      actor: { ...identity, roles: ["OWNER"], isAdmin: false, authSource: "LOCAL_USER" },
      input: { expectedRequestDigestSha256, decision }, requireExplicitDecision: true,
      writeAudit: () => { throw new Error("generic route reached vote logging"); }
    })).rejects.toThrow(/plan and storage/i);
  }
  expect(() => decideApprovalForIntent({ ...intent, ...identity, approvalId: id, decision: "APPROVED", mode: "EXECUTE",
    reason: "Reviewed the inbox", userRoles: ["OWNER"], reviewerAuthentication: "authenticated", expectedRequestDigestSha256
  })).toThrow(/plan and storage/i);
  const { approvalEsignFields } = await import("../../src/esign/esignApproval.js");
  await expect(approvalEsignFields({ ...intent, approvalId: id, reviewer: { ...identity, authentication: "authenticated",
    boundDigest: expectedRequestDigestSha256 }, decision: "APPROVE_EXECUTE", reason: "Reviewed the inbox",
    sessionTokenFile: "must-never-be-opened", sign: "approval" })).rejects.toThrow(/plan and storage/i);
  update("rechecked");
  expect((await j.engineDecide(owner, pending)).body.code).toBe("A4_PLAN_STORAGE_HELD");
  expect((await j.engineDecide(owner, pending, "deny")).body.code).toBe("A4_PLAN_STORAGE_HELD");
  const freshId = await j.openEffect("adapt", "completion", gate, []);
  expect(freshId).not.toBe(id);
  expect((await j.engineDecide(owner, pending, "deny")).body.code).toBe("A4_PLAN_STORAGE_HELD");
  expect((await j.engineDecide(bob, await opened(), "deny")).status).toBeLessThan(300);
  expect((await j.p.get(alice)).body.data!.planStorage).toMatchObject({ canRenew: false });
  update("same-place");
  const reopen = await j.p.post(alice, "/stages/adapt/effects/a4.adapt.activate_plan/open", { gateId: gate.gateId });
  expect(reopen.body.code, JSON.stringify(reopen.body).slice(0, 175)).toBe("EFFECT_GATE_OPEN");
  expect((await opened()).approvalRequestId).toBe(freshId);
  expect(activeControlPlan(workspace)).toBeNull();
}, 180_000);

test("the project can replace a nonmember decision and an unusable grant but a changed Activate revision stops retry", async () => {
  const { recordApprovalDecision } = await import("../../src/approvals/approvalChainStore.js");
  const j = await financeProject();
  const { workspace, alice, bob, owner } = j.t;
  const { addUser } = await import("../../src/auth/authApi.js");
  const outsider = addUser({ workspace, username: "outside-reviewer", roles: ["AUDITOR"], password: "test-outside-password" });
  const gate = await j.approve("adapt", "completion");
  const here = { action: "inspect", jurisdiction: "US" };
  const preview = (await j.p.ok(alice, path, here)).body.data!;
  await j.p.ok(alice, path, { ...here, action: "prepare", reviewDigest: preview.reviewDigest, confirmLocalStorage: true });
  const project = async () => (await j.p.get(alice)).body.data!;
  const agentId = String((await project()).agentId);
  // Represent signed votes left by an older inbox. The generic decision route no longer accepts this plan.
  const historical = (approvalRequestId: string, userId: string, decision: "DENY" | "APPROVE_EXECUTE") =>
    recordApprovalDecision({ workspace, agentId, approvalRequestId, userId, username: userId, roles: userId === outsider.userId ? ["AUDITOR"] : ["OWNER"],
      decision, reason: "Historical decision", authentication: "authenticated" });
  const { approvalStatusPayload } = await import("../../src/approvals/approvalEngine.js");
  const refused = await j.openEffect("adapt", "completion", gate, []);
  historical(refused, outsider.userId, "DENY");
  expect(approvalStatusPayload({ workspace, agentId, approvalId: refused }).status).toBe("DENIED");
  expect((await project()).planStorage).toMatchObject({ canRenew: true });
  const invalid = await j.openEffect("adapt", "completion", gate, []);
  for (const user of [bob, owner]) historical(invalid, user.userId, "APPROVE_EXECUTE");
  expect(approvalStatusPayload({ workspace, agentId, approvalId: invalid }).status).toBe("QUORUM_MET");
  expect((await project()).planStorage).toMatchObject({ canRenew: true });
  await j.openEffect("adapt", "completion", gate);
  expect((await project()).planStorage).toMatchObject({ canRenew: false });
  const catalog = await import("../../src/catalog/compiler/activate.js");
  const fault = vi.spyOn(catalog, "activateControlPlan").mockImplementationOnce(() => { throw new Error("simulated persistence failure"); });
  try {
    expect((await j.complete("adapt", gate)).status).toBeLessThan(300);
    expect(fault).toHaveBeenCalledOnce();
  } finally { fault.mockRestore(); }
  expect((await project()).planStorage).toMatchObject({ retryGateId: gate.gateId });
  await j.p.ok(alice, "/stages/activate/answers", { answers: [{ questionId: "target", value: "compose" }] });
  expect((await project()).planStorage).toMatchObject({ status: "REVISION_CHANGED", matchesReview: false });
  const opened = (await j.transitions()).filter(row => row.kind === "EFFECT_GATE_OPENED").length;
  const rejected = await j.p.post(alice, "/stages/adapt/effects/a4.adapt.activate_plan/open", { gateId: gate.gateId });
  expect(rejected.body.code).toBe("A4_GATE_STALE");
  expect((await j.transitions()).filter(row => row.kind === "EFFECT_GATE_OPENED")).toHaveLength(opened);
  if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
    const { studioProject } = await import("./studioProject.js");
    await studioProject(j, "activation", async (page, check) => {
      const card = page.locator('[data-card="activation"]');
      await check(card).toContainText("project changed after the failed activation");
      await check(card.locator('[data-a4-action="open-effect"], [data-a4-action="retry-activation"]')).toHaveCount(0);
      const reason = "An Activate answer changed. Check the updated plan.";
      await card.getByRole("textbox", { name: "Reason for reopening Adapt" }).fill(reason);
      const reopening = page.waitForResponse(row => row.url().endsWith("/reopen"));
      await card.getByRole("button", { name: "Reopen Adapt" }).click();
      const reply = await reopening;
      expect(reply.status(), (await reply.text()).slice(0, 260)).toBeLessThan(300);
      expect(reply.request().postDataJSON()).toMatchObject({ toStage: "adapt", reason });
      await check(card).not.toContainText("project changed after the failed activation", { timeout: 10_000 });
    });
    expect((await project()).stage).toBe("adapt");
  }
  expect(activeControlPlan(workspace)).toBeNull();
}, 240_000);
