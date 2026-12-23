import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, test } from "vitest";
import { getAgentPaths } from "../../src/fleet/paths.js";
import { latestRunId, loadRunReport } from "../../src/diagnostic/runReportResolution.js";
import { tamperReport, writeAnchoredRun } from "../helpers/sealedRun.js";
import { publicTaskHttpFixture, type PublicTaskFixture } from "../helpers/publicTaskHttpFixture.js";
import { submitFixtureLogin } from "../e2e/fixture-login.mjs";

// Use the same signed-in HTTP routes as Studio. Test-only owners sign off on a
// fictional direction. Tool approval and deployment are separate decisions.
async function approveDirection(fixture: PublicTaskFixture, projectId: string) {
  const base = "/api/v1/a4/projects/" + projectId;
  const post = async (path: string, body: Record<string, unknown> = {}) => {
    const { headSeq } = (await fixture.request(base)).body.data;
    const reply = await fixture.request(base + path, { body: { expectedHeadSeq: headSeq, clientRequestId: randomUUID(), ...body } });
    expect([200, 201], path + " " + (reply.body.error ?? "")).toContain(reply.status);
    return reply.body.data;
  };
  const stage = "/stages/aspire/";
  await post(stage + "understand");
  await post(stage + "confirm-understanding", { confirmed: true });
  await post(stage + "explain", { level: "practitioner" });
  await post(stage + "propose", { spec: {} });
  // This regulated project needs an explicit approver before the request, even for another workspace owner.
  const { candidates } = (await fixture.request(base + "/members")).body.data;
  const reviewer = candidates.find((user: { username: string }) => user.username === fixture.identities.other!.username);
  expect(reviewer?.principalKey).toMatch(/^LOCAL_USER:/);
  await post("/members", { principalKey: reviewer.principalKey, projectRoles: ["approver"] });
  await post("/acknowledge", { itemId: "sod.self_provisioned", stage: "aspire", reason: "Fictional local test reviewers." });
  const request = await post(stage + "gates/direction/request");
  const { gates } = (await fixture.request(base + "/gates")).body.data;
  expect(gates).toMatchObject([{ gate: "direction", stage: "aspire", status: "PENDING" }]);
  const [{ gateId, bindingDigest }] = gates;
  const vote = await fixture.request(base + "/gates/" + gateId + "/approve", {
    identity: "other", body: { reason: "Approve this fictional direction only.", clientRequestId: randomUUID(),
      expectedRequestDigestSha256: bindingDigest, expectedGateSeq: request.seq }
  });
  expect(vote.status, vote.body.error).toBe(201);
  await post(stage + "complete", { gateId });
}

test("uses the built Studio service for project tools", () => {
  expect(typeof publicTaskHttpFixture).toBe("function");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("the A4 project scopes tests, assessments, tuning and release review to the selected agent", async () => {
  const { webkit, chromium, expect: check } = await import("@playwright/test");
  const { AxeBuilder } = await import("@axe-core/playwright");
  const fixture = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, fileCheck: true });
  let browser: import("@playwright/test").Browser | undefined;
  try {
    const engine = process.env.AMC_PREVIEW_WEBKIT === "1" ? webkit : chromium;
    browser = await engine.launch({ ...(engine === chromium ? { executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE } : {}) });
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, serviceWorkers: "block", userAgent: "Mozilla/5.0 AMCStudio/1" });
    const page = await context.newPage(), problems: string[] = [], scores: unknown[] = [];
    page.setDefaultTimeout(12_000);
    const shot = async (name: string) => {
      const dir = process.env.AMC_A4_WORKSPACE_SHOTS;
      if (dir) await page.screenshot({ path: join(dir, name + ".png"), animations: "disabled" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    };
    page.on("pageerror", error => problems.push(error.message));
    await page.route("**/*", route => {
      const req = route.request(), { origin, pathname } = new URL(req.url());
      if (origin !== fixture.base || /\/(?:trial\/run|release|activate\/build)$/.test(pathname)) {
        problems.push(req.method() + " " + pathname);
        return route.abort("blockedbyclient");
      }
      if (pathname === "/api/v1/score/run") scores.push(req.postDataJSON());
      return route.continue();
    });
    const go = (path: string) => page.goto(fixture.base + "/console/" + path, { waitUntil: "domcontentloaded" });
    await go("a4?try=1");
    await page.locator('a[href*="login?next="]').click();
    await submitFixtureLogin(page, fixture.identities.owner!);
    await page.waitForURL(url => !url.pathname.endsWith("login"));
    // Finish the preceding A4 request before intercepting Home's next options read.
    await page.locator("#trialSearch").waitFor({ state: "attached" });
    await page.route("**/api/v1/a4/options", async route => {
      const response = await route.fetch();
      const json = await response.json();
      json.data.workspace.readOnly = true;
      await route.fulfill({ response, json });
    }, { times: 1 });
    await go("home");
    await check(page.locator("#a4NavLink")).toHaveAttribute("href", "./a4", { timeout: 3500 });
    await check(page.locator("#homeBuildTile")).toHaveCount(0);
    await check(page.locator("#homePackStart")).toHaveCount(0);
    await page.route("**/api/v1/a4/options", route =>
      route.fulfill({ status: 404, contentType: "application/json", body: "{}" }), { times: 1 });
    await go("home");
    await check(page.locator("#a4NavLink")).toBeHidden();
    await check(page.locator("#homeRunTile")).toBeVisible();
    await check(page.locator("#homeBuildTile, #homePackStart, #a4FindButton")).toHaveCount(0);
    await go("home");
    await page.locator("#homeOptions > summary").click();
    await page.locator("#homeTrial").click();
    await page.locator('[data-trial-station="health"]').click();
    await page.locator("#trialPack").selectOption("digital-health-record");
    await page.getByRole("button", { name: "Use this example", exact: true }).click();
    const job = await page.locator("#trialJob").inputValue();
    await page.getByRole("button", { name: "Save and choose a model", exact: true }).click();
    await page.locator("#trialProvider").waitFor();
    const id = new URL(page.url()).searchParams.get("project");
    expect(id).toMatch(/^a4p_[a-f0-9]{32}$/);
    const project = (await fixture.request("/api/v1/a4/projects/" + id)).body.data;
    const agentId: string = project.agentId;
    expect(agentId).toMatch(/^digital-health-record-/);
    const panel = page.locator("#a4ToolPanel");
    const tool = (name: string) => page.getByRole("group", { name: "Agent actions" }).getByRole("button", { name, exact: true });
    const projectUrl = "a4Project?project=" + id;
    await go(projectUrl);
    await check(page.locator(".a4-scope")).toContainText(agentId);
    await page.locator("#a4FindButton").click();
    await page.locator("#a4FindInput").fill(agentId);
    await check(page.locator("#a4FindOptions a").first()).toHaveAttribute("href", "./a4Project?project=" + id);
    await shot("finder");
    await page.keyboard.press("Escape");
    await check(page.locator("#a4Finder")).toHaveCount(0);
    await check(page.locator("#a4FindButton")).toBeFocused();
    // A slow project list must not trap focus or take it back after dismissal.
    const projects = "**/api/v1/a4/projects";
    let releaseProjects!: () => void;
    const held = new Promise<void>(resolve => { releaseProjects = resolve; });
    await page.route(projects, async route => { await held; await route.fallback(); }, { times: 1 });
    try {
      await Promise.all([page.waitForRequest(projects), page.locator("#a4FindButton").click()]);
      const input = page.locator("#a4FindInput");
      await input.fill(agentId);
      await check(page.locator("#a4FindCount")).toHaveText("Loading…");
      await input.evaluate(el => el.addEventListener("keydown", event => event.preventDefault(), { capture: true, once: true }));
      await page.keyboard.press("Escape");
      await check(input).toBeFocused();
      await check(input).toHaveValue(agentId);
      await page.keyboard.press("Escape");
      await check(page.locator("#a4Finder")).toHaveCount(0);
      await check(page.locator("#a4FindButton")).toBeFocused();
      const response = page.waitForResponse(projects);
      releaseProjects();
      await (await response).finished();
      await check(page.locator("#a4FindButton")).toBeFocused();
    } finally { releaseProjects(); }
    await shot("project");
    const writes: string[] = [];
    const recordWrites = (req: import("@playwright/test").Request) => {
      if (req.method() === "POST" && !req.url().endsWith("/presence")) writes.push(new URL(req.url()).pathname);
    };
    page.on("request", recordWrites);
    for (const button of ["Test", "Tune", "Deploy", "Score"]) {
      const target = "./" + projectUrl + "&tool=" + button.toLowerCase();
      // Cmd K belongs to the Find of the new frame, so the finder for agents opens by its button.
      await page.locator("#a4FindButton").click();
      const search = page.locator("#a4FindInput");
      await search.fill(button + " " + agentId);
      await check(page.locator("#a4FindOptions a").first()).toHaveAttribute("href", target, { timeout: 5000 });
      await check(page.locator("#a4FindOptions a")).toHaveCount(1);
      if (button === "Score") await shot("find-score");
      await search.press("Enter");
      await check(tool(button)).toHaveAttribute("aria-expanded", "true");
      await check(page.locator(".a4-scope")).toContainText(agentId);
    }
    await check(panel).toContainText("Build the agent profile first");
    page.off("request", recordWrites);
    expect(writes).toEqual([]);
    await check(panel.locator("[data-assess=run]")).toHaveCount(0);
    await shot("before-build");
    await approveDirection(fixture, id!);
    await go(projectUrl);
    const build = page.locator(".a4-step-panel").getByRole("button", { name: "Carry out the plan", exact: true });
    await check(build).toBeEnabled();
    const [response] = await Promise.all([
      page.waitForResponse(reply => reply.request().method() === "POST" &&
        new URL(reply.url()).pathname === "/api/v1/a4/projects/" + id + "/stages/aspire/build"),
      build.click()
    ]);
    expect(response.status()).toBe(201);
    const built = await fixture.request("/api/v1/a4/projects/" + id);
    expect(built.body.data).toMatchObject({ agentId, step: "built" });
    await check(page.locator(".a4-step-panel").getByRole("button", { name: "Ask for the sign-off", exact: true })).toBeVisible();
    await tool("Score").click();
    await check(panel).toContainText("No assessment yet");
    const history = "**/agents/" + agentId + "/status?view=assessment";
    await page.route(history, route => route.fulfill({ json: { agentId: "foreign", state: "empty" } }), { times: 1 });
    await panel.locator("[data-assess=refresh]").click();
    await check(panel).toContainText("Assessment unavailable");
    await check(panel.locator("[data-assess=run]")).toHaveCount(0);
    await page.route("**/api/v1/score/question-sets", route => route.fulfill({ json: { data: { questionSets: [] } } }), { times: 1 });
    await panel.locator("[data-assess=refresh]").click();
    await check(panel).toContainText("Questions unavailable");
    await check(panel.locator("[data-assess=run]")).toHaveCount(0);
    await panel.locator("[data-assess=refresh]").click();
    await check(panel).toContainText("No assessment yet");
    await panel.locator("#a4ScoreWindow").selectOption("7d");
    const questions = panel.getByLabel("Question set", { exact: true });
    const more = panel.locator("summary").filter({ hasText: "Assessment settings" });
    await more.click();
    await check(questions).toHaveValue("amc-legacy-240-v1");
    await check(questions.locator("option")).toHaveCount(2);
    const guide = panel.locator("#a4LevelGuide");
    const limits = guide.locator("summary");
    await check(limits).toHaveText("Level 2 checks · 4 of 244 questions");
    await limits.press("Enter");
    await check(guide.getByText("Tool Use Efficiency", { exact: true })).toBeVisible();
    await questions.selectOption("amc-lifecycle-2026-v1");
    await check(limits).toHaveText("Level 2 checks · 4 of 264 questions");
    await check(guide.locator("li")).toHaveCount(4);
    await check(guide.locator("li").filter({ hasText: "AMC-5.29" })).toContainText("Full set maximum · Level 5");
    await check(guide.getByText("Per-Step Tool Least-Privilege", { exact: true })).toBeVisible();
    await check(guide).toContainText("successful allowed tool calls and denied tool calls");
    await check(guide.getByText("TOOL_CALL_DENIED", { exact: true })).toBeVisible();
    await check(guide.locator("li").filter({ hasText: "AMC-5.29" })).toContainText("A reviewer’s decision alone does not count.");
    await check(guide).toContainText("delegations closed with a restricted scope");
    await check(guide).toContainText("4 events · 2 sessions · 2 distinct UTC dates");
    await check(guide).toContainText("16 events · 8 sessions · 10 distinct UTC dates");
    await check(guide).toContainText("independent attestation");
    const warning = guide.getByText("Level 5 requires 10 distinct UTC dates. The 7-day window is too short.");
    await check(warning).toBeVisible();
    await panel.locator("#a4ScoreWindow").selectOption("14d");
    await check(warning).toHaveCount(0);
    await check(guide.getByText("Tool Use Efficiency", { exact: true })).toBeVisible();
    await panel.locator("#a4ScoreWindow").selectOption("7d");
    await check(warning).toBeVisible();
    // The section slides into place. Chromium can round a moving 44px box to 43.99997px.
    await check(questions).toHaveCSS("transform", "none");
    expect(await questions.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    await check(panel).toContainText("Lifecycle Governance");
    await check(more).toContainText("Lifecycle");
    await more.click();
    await guide.evaluate(el => el.scrollIntoView({ block: "start" }));
    await shot("level-checks");
    const guideAudit = await new AxeBuilder({ page }).include("#a4LevelGuide").analyze();
    expect(guideAudit.violations.map(v => v.id)).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await guide.evaluate(el => el.scrollIntoView({ block: "start" }));
    await shot("compact-checks");
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1360, height: 900 });
    await limits.press("Enter");
    await more.click();
    await shot("question-sets");
    await more.click();
    expect(scores).toEqual([]);
    let started = false, send!: () => void;
    const holdAssessment = new Promise<void>(done => { send = done; });
    await page.route("**/api/v1/score/run", async route => {
      started = true;
      await holdAssessment;
      await route.fallback();
    }, { times: 1 });
    try {
      await panel.getByRole("button", { name: "Run assessment" }).press("Enter");
      await check.poll(() => started).toBe(true);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await check(page.locator("body[data-a4-checking]")).toHaveCount(0);
      await check(panel).toContainText("Assessing recorded evidence");
      await check(panel.locator("[data-assess=run]")).toHaveCount(0);
      expect(scores).toEqual([]);
    } finally { send(); }
    await check(panel).toContainText("No maturity level", { timeout: 25_000 });
    await check(panel).toContainText("No accepted evidence");
    await check(panel).toContainText("0 of 264 questions matched evidence");
    await panel.getByText("Explore an evidence gap", { exact: true }).click();
    await check(panel).toContainText("Agent Charter & Scope");
    await check(panel.locator(".a4-gap-hint")).not.toContainText("Target L1");
    await check(panel.getByText("Full recorded guidance", { exact: true })).toBeVisible();
    await shot("gap");
    await panel.getByText("Explore an evidence gap", { exact: true }).click();
    await check(panel).not.toContainText("0.00");
    const request = { agentId, window: "7d", claimMode: "auto", questionSetVersion: "amc-lifecycle-2026-v1" };
    expect(scores).toEqual([request]);
    await shot("assessment");
    await panel.getByText("How AMC assessed this agent", { exact: true }).click();
    await check(panel).toContainText("amc-lifecycle-2026-v1");
    await check(panel).toContainText("Agent activity excludes audit entries");
    await check(panel).toContainText("All records including audit entries");
    await check(panel).toContainText("Run ");
    await shot("evidence");
    const { violations } = await new AxeBuilder({ page }).include(".a4-tools").analyze();
    for (const v of violations) if (["serious", "critical"].includes(v.impact ?? "")) problems.push(v.id + " " + v.nodes.map(n => n.target.join(" ")).join(", "));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await shot("compact-assessment");
    await page.setViewportSize({ width: 1360, height: 900 });
    // A successful POST with an unconfirmed history must never cause a retry or redisplay the previous result.
    await page.route(history, route => route.fulfill({ json: { agentId, state: "reported", latest: { runId: "different" } } }), { times: 1 });
    await panel.getByRole("button", { name: "Run assessment" }).press("Enter");
    await check(panel).toContainText("It may have been saved");
    await check(panel.locator("[data-assess=run]")).toHaveCount(0);
    await check(panel).not.toContainText("No accepted evidence");
    await panel.getByRole("button", { name: "Check history" }).click();
    await check(panel).toContainText("No accepted evidence");
    expect(scores).toEqual([request, request]);
    // The slower project read must not interrupt a keyboard user reading the guide.
    let finishComments!: () => void;
    const reading = new Promise<void>(resolve => { finishComments = resolve; });
    await page.route("**/projects/" + id + "/comments", async route => {
      await reading;
      await route.fallback();
    }, { times: 1 });
    try {
      await go(projectUrl + "&tool=score");
      await check(panel).toContainText("No accepted evidence");
      await limits.press("Enter");
      await check(guide.getByText("Tool Use Efficiency", { exact: true })).toBeVisible();
      await check(page.locator(".a4-members")).toHaveCount(0);
    } finally { finishComments(); }
    await check(page.locator(".a4-members")).toHaveCount(1);
    await check(guide.getByText("Tool Use Efficiency", { exact: true })).toBeVisible();
    await check(limits).toBeFocused();
    expect(scores).toEqual([request, request]);
    // Keep a project load in flight. A passing score POST is not a project claim
    // and must disappear when Studio cannot confirm its run in this agent's history.
    let resume!: () => void;
    const waiting = new Promise<void>(resolve => { resume = resolve; });
    await page.route("**/projects/" + id + "/comments", async route => {
      await waiting;
      await route.continue();
    }, { times: 1 });
    try {
      await go(projectUrl + "&tool=score");
      await check(panel).toContainText("No accepted evidence");
      await check(page.locator(".a4-members")).toHaveCount(0);
      await page.route("**/api/v1/score/run", route => route.fulfill({ json: {
        ok: true, data: { agentId, runId: "unconfirmed" },
        claimKind: "observed", claimLabel: "Claim: Unconfirmed fixture · Result: pass", statusDimensions: { result: "pass" }
      } }), { times: 1 });
      await panel.getByRole("button", { name: "Run assessment" }).click();
      await check(panel).toContainText("It may have been saved");
    } finally { resume(); }
    await check(page.locator(".a4-members")).toHaveCount(1);
    const stray = page.locator('#claimStrip [title*="Unconfirmed fixture"]');
    expect.soft(await stray.count()).toBe(0);
    await tool("Test").click();
    expect.soft(await stray.count()).toBe(0);
    await tool("Score").click();
    await check(panel).toContainText("No accepted evidence");
    await page.evaluate(() => localStorage.setItem("amc-depth", "pro"));
    await panel.getByRole("link", { name: "Record a task for this agent" }).click();
    await check(page.locator("#nativeTaskAgent")).toHaveValue(agentId);
    await page.locator("#nativeTaskSettingsMore > summary").click();
    await page.locator("#nativeTaskAgent").fill("default");
    await page.getByRole("button", { name: "Check setup" }).click();
    await page.waitForURL(url => url.searchParams.get("agent") === "default");
    expect(new URL(page.url()).searchParams.has("project")).toBe(false);
    await check(page.locator("#a4BackLink")).toHaveCount(0);
    await go(projectUrl + "&tool=score");
    await panel.getByRole("link", { name: "Record a task for this agent" }).click();
    await check(page.locator("#nativeTaskAgent")).toHaveValue(agentId);
    // The built-in stub asks for a real signed workspace tool in this isolated fixture.
    // This supplies observed events. It is nowhere near a supported maturity claim.
    const { NativeTasksPage } = await import("../e2e/native-tasks-page.mjs");
    const taskPage = new NativeTasksPage(page, check, fixture.base, agentId);
    await taskPage.create(JSON.stringify({ tool: "fs.read", arguments: { path: "workspace/receipt.txt" } }), "workspace");
    await check(page.locator("#nativeTaskState")).toHaveText("Waiting for approval", { timeout: 35_000 });
    const [pending] = (await taskPage.task()).approvals;
    expect(pending).toMatchObject({ required: 2, toolName: "fs.read" });
    for (const identity of ["ada", "grace"]) {
      const decision = await fixture.request("/approvals/" + pending.approvalRequestId + "/approve?agentId=" + agentId,
        { identity, body: { decision: "APPROVE_EXECUTE", reason: "Fixture reviewer for fictional receipt only." } });
      expect(decision.status, JSON.stringify(decision.body)).toBe(200);
    }
    const observed = await taskPage.ready();
    expect(observed.turnEndReason).toBe("complete");
    expect(observed.toolNames).toEqual(["fs.read"]);
    expect((await taskPage.control("verify")).state).toBe("closed");
    const returnToScore = page.getByRole("link", { name: "Back to A4 score" });
    await check(returnToScore).toHaveAttribute("href", "./" + projectUrl + "&tool=score");
    await returnToScore.press("Enter");
    await check(panel).toContainText("0 of 264 questions matched evidence");
    await check(panel.locator("#a4ScoreWindow")).toHaveValue("7d");
    await check(panel.locator("#a4QuestionSet")).toHaveValue("amc-lifecycle-2026-v1");
    expect(scores).toEqual([request, request]);
    await panel.getByRole("button", { name: "Run assessment" }).click();
    await check(panel).toContainText("No maturity level", { timeout: 25_000 });
    await check(panel).toContainText(/[1-9]\d* of 264 questions matched evidence/);
    await check(panel).toContainText("Previous coverage was 0 of 264");
    await check(panel).not.toContainText(" / 5");
    const changed = panel.locator("details").filter({ has: page.getByText(/What changed.*[1-9]\d* gained · 0 lost/) });
    await changed.locator("summary").click();
    await check(changed).toContainText("Per-Step Tool Least-Privilege");
    await check(changed).toContainText("Evidence can age out");
    await shot("coverage-change");
    const matched = panel.locator("details").filter({ has: page.getByText("What matched", { exact: true }) });
    await matched.locator("summary").press("Enter");
    await check(matched).toContainText("Per-Step Tool Least-Privilege");
    const counters = matched.getByText("1 of 4 events · 1 of 2 sessions · 1 of 2 UTC dates", { exact: true });
    await check(counters).toHaveCount(3);
    await check(counters.first()).toBeVisible();
    await check(matched).toContainText("The check also needs a denied tool call.");
    await check(matched.getByText("TOOL_CALL_DENIED", { exact: true })).toBeVisible();
    await check(matched).toContainText("A reviewer’s decision alone does not count.");
    await check(changed).not.toContainText("TOOL_CALL_DENIED");
    await check(changed).not.toContainText("UTC dates");
    await panel.locator("#a4ScoreWindow").selectOption("30d");
    await check(matched).toContainText("In the saved assessment");
    await check(counters.first()).toBeVisible();
    await check(panel).toContainText("No maturity level");
    await check(panel).not.toContainText(" / 5");
    await matched.evaluate(el => el.scrollIntoView({ block: "center" }));
    await shot("observed-coverage");
    expect((await new AxeBuilder({ page }).include(".a4-tools").analyze()).violations.map(v => v.id)).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    await matched.evaluate(el => el.scrollIntoView({ block: "start" }));
    await check(matched.getByText("TOOL_CALL_DENIED", { exact: true })).toBeVisible();
    await shot("compact-matches");
    await page.setViewportSize({ width: 1360, height: 900 });
    let finishMatches!: () => void;
    const readingMatches = new Promise<void>(resolve => { finishMatches = resolve; });
    await page.route("**/projects/" + id + "/comments", async route => {
      await readingMatches;
      await route.fallback();
    }, { times: 1 });
    try {
      await go(projectUrl + "&tool=score");
      await check(matched.locator("summary")).toBeVisible();
      await matched.locator("summary").press("Enter");
      await check(counters.first()).toBeVisible();
      await check(page.locator(".a4-members")).toHaveCount(0);
    } finally { finishMatches(); }
    await check(page.locator(".a4-members")).toHaveCount(1);
    await check(counters.first()).toBeVisible();
    await check(matched.locator("summary")).toBeFocused();
    expect(scores).toEqual([request, request, request]);
    await go(projectUrl);
    await check(page.locator(".a4-scope")).toContainText(agentId);
    await tool("Test").click();
    await check(panel.locator("a")).toHaveAttribute("href", "./a4?try=1&project=" + id);
    await tool("Tune").click();
    await shot("tune");
    await panel.getByRole("link", { name: "Edit the job and retest" }).click();
    await check(page.locator("#trialJob")).toHaveValue(job);
    await go(projectUrl);
    await tool("Deploy").click();
    await check(panel).toContainText("Compose or Helm");
    await check(panel).toContainText("Deployment unavailable here");
    await shot("deploy");
    await panel.getByRole("link", { name: "Review Activate and its requirements" }).click();
    await page.waitForURL(url => url.searchParams.get("stage") === "activate" && url.searchParams.get("project") === id);
    await check(page.locator(".a4-scope")).toContainText(agentId);
    await check(panel).toContainText("Review deployment");
    await check(panel).toContainText("This Studio cannot deploy to a different host");
    await panel.getByText("Deployment checks", { exact: true }).click();
    await check(panel).toContainText("image tag");
    await check(panel).toContainText("digest");
    await check(panel.locator("[data-a4-action], [data-a4-press]")).toHaveCount(0);
    await check(page.locator("#a4StartTitle")).toContainText(/Viewing|Stopped/);
    await shot("activate");
    // Only the runs above were assessed from a task workspace. Controlled, sealed test
    // fixtures below exercise the grading UI. They never attest a real agent's maturity.
    const workspace = fixture.workspace, directory = getAgentPaths(workspace, agentId).runsDir;
    const original = loadRunReport(workspace, latestRunId(workspace, agentId)!, agentId);
    const stamp = Date.now() - 100;
    function record(n: number, level: number) {
      const ts = stamp + n;
      return writeAnchoredRun(workspace, directory, {
        ...original, ts, runId: "ui_fixture_" + n, windowStartTs: ts - 604_800_000, windowEndTs: ts,
        levelInputs: { ...original.levelInputs!, reported: level }, status: "VALID", verificationPassed: true,
        trustBoundaryViolated: false, trustBoundaryMessage: null, trustLabel: "HIGH TRUST", integrityIndex: 0.92,
        layerScores: original.layerScores.map(layer => ({ ...layer, avgFinalLevel: level, confidenceWeightedFinalLevel: level })),
        evidenceCoverage: 0.9, evidenceTrustCoverage: { observed: 1, attested: 0, selfReported: 0 },
        evidenceTierCounts: { observed: 7, attested: 0, selfReported: 0 }, recordedActivity: { events: 7, sessions: 2 },
        prioritizedUpgradeActions: ["Fixture improvement"], evidenceToCollectNext: []
      });
    }
    record(1, 3);
    record(2, 3.5);
    await tool("Score").click();
    await check(panel).toContainText("Up 0.50 from 3.00");
    // Expanding deployment checks must not change the Score controls.
    await check(questions).toBeHidden();
    await check(panel).toContainText("Observed");
    const badge = page.locator('#claimStrip [data-claim-kind="observed"]');
    await check(badge).toHaveText(/Observed · pass/i);
    // Treat an inconsistent label from an older or partially upgraded service as withheld.
    await page.route(history, async route => {
      const response = await route.fetch();
      const json = await response.json();
      json.latest.level = null;
      await route.fulfill({ response, json });
    }, { times: 1 });
    await panel.getByRole("button", { name: "Check history" }).click();
    await check(panel).toContainText("No maturity level");
    expect.soft(await badge.count()).toBe(0);
    expect.soft(await panel.innerText()).not.toContain("Result: pass");
    await panel.getByRole("button", { name: "Check history" }).click();
    await check(badge).toHaveText(/Observed · pass/i);
    await panel.getByText("How AMC assessed this agent", { exact: true }).click();
    await check(badge).toHaveAttribute("title", await panel.locator("details").filter({ hasText: "How AMC assessed" }).locator("p").first().innerText());
    await tool("Tune").click();
    await check(badge).toHaveCount(0);
    await tool("Score").click();
    await check(badge).toHaveText(/Observed · pass/i);
    await check(panel.locator("#a4ScoreWindow")).toHaveValue("7d");
    await more.click();
    await check(questions).toHaveValue("amc-lifecycle-2026-v1");
    await questions.selectOption("amc-legacy-240-v1");
    await check(panel).toContainText("different question set");
    await questions.selectOption("amc-lifecycle-2026-v1");
    await check(panel).not.toContainText("different question set");
    await more.click();
    await panel.locator("#a4ScoreWindow").selectOption("30d");
    await check(panel).toContainText("different window");
    await panel.locator("#a4ScoreWindow").selectOption("7d");
    await check(panel).not.toContainText("different window");
    await panel.getByText("Compare by area", { exact: true }).click();
    await check(panel.locator("tbody tr").filter({ hasText: "Skills" })).toContainText("3.50");
    await shot("fixture-rise");
    await panel.getByRole("link", { name: "Review layers and gaps" }).click();
    await check(page.locator(".agent-score")).toBeVisible();
    await check(page.locator(".agent-card")).toContainText("3.500");
    await check(page.locator("#agentPicker")).toHaveValue(agentId);
    await shot("fixture-layers");
    const latest = record(3, 2.5);
    await returnToScore.click();
    expect(scores).toEqual([request, request, request]);
    await check(panel).toContainText("Down 1.00 from 3.50");
    await check(badge).toHaveText(/Observed · pass/i);
    await shot("fixture-decline");
    // A stale read that predates an account check cannot restore a prior pass.
    // Even when an assessment changes in a second window, the A4 project head stays fixed.
    let captured = false, releaseHistory!: () => void;
    const holdSnapshot = new Promise<void>(done => { releaseHistory = done; });
    await page.route(history, async route => {
      const response = await route.fetch();
      captured = true;
      await holdSnapshot;
      await route.fulfill({ response });
    }, { times: 1 });
    try {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await check.poll(() => captured).toBe(true);
      await check(badge).toHaveCount(0);
      await check(panel).not.toContainText("2.50");
      tamperReport(latest, row => { row.integrityIndex = 1; });
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await check(panel).toContainText("Assessment unavailable");
      const late = page.waitForResponse(history);
      releaseHistory();
      await (await late).finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await check(panel).toContainText("Assessment unavailable");
      await check(badge).toHaveCount(0);
    } finally { releaseHistory(); }
    await check(page.locator("body[data-a4-checking]")).toHaveCount(0);
    await panel.getByRole("button", { name: "Check history" }).click();
    await check(panel).toContainText("Assessment unavailable");
    expect(scores).toEqual([request, request, request]);
    await check(panel).not.toContainText("3.50");
    await check(badge).toHaveCount(0);
    await check(panel).not.toContainText("2.50");
    await check(panel.locator("[data-assess=run]")).toHaveCount(0);
    await shot("fixture-altered");
    await go("agent?agent=" + agentId);
    await check(page.locator(".agent-card")).toContainText("does not pass its seal check");
    await check(page.locator(".agent-score")).toHaveCount(0);
    await go(projectUrl);
    await check(page.locator(".a4-scope")).toContainText(agentId);
    // Switching accounts in a second window can move focus without hiding this page.
    await page.locator("#a4FindButton").click();
    await page.locator("#a4FindInput").fill(agentId);
    await check(page.locator("#a4FindOptions a").first()).toHaveAttribute("href", "./a4Project?project=" + id);
    await page.route("**/auth/me", async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), roles: ["VIEWER"] } });
    });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await check(page.locator("#a4Finder")).toHaveCount(0);
    await check(page.getByRole("heading", { name: "Check your account" })).toBeVisible();
    await check(page.locator(".a4-tools")).toHaveCount(0);
    await check(page.locator("#a4FindButton")).toHaveCount(0);
    await page.keyboard.press("Control+k");
    await check(page.locator("#a4Finder")).toHaveCount(0);
    expect(await page.locator("body").innerText()).not.toContain(agentId);
    await page.unroute("**/auth/me");
    await go(projectUrl);
    await check(page.locator(".a4-scope")).toContainText(agentId);
    // Finish the optional detail reads and their session check before changing roles.
    await check(page.locator(".a4-members")).toHaveCount(1);
    await page.route("**/auth/me", async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), roles: ["VIEWER"] } });
    });
    await tool("Score").click();
    await check(page.getByRole("heading", { name: "Check your account" })).toBeVisible();
    await check(page.locator(".a4-tools, #a4FindButton, #claimStrip")).toHaveCount(0);
    expect(scores).toHaveLength(3);
    expect(problems).toEqual([]);
  } finally {
    await browser?.close();
    await fixture.close();
  }
}, 120_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1" && process.env.AMC_REPEAT_BROWSER === "1") test("retuning the inbox compares only identical tickets after a fresh review and leaves the first assessment alone", async () => {
  const { once } = await import("node:events");
  const { localTaskModel } = await import("../helpers/localTaskModel.js");
  const { replayChoices } = await import("../../src/diagnostic/practice/profile.js");
  const { webkit, chromium, expect: check } = await import("@playwright/test");
  const fixture = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: true });
  const model = "inbox-retest-fixture", change = "Read each rule separately.", batches: string[] = [], problems: string[] = [];
  const tickets = (batch: string) => replayChoices(batch, "AAAAAAAAAA", { route: true, operator: true, noTools: true }).checks;
  const server = localTaskModel(model, prompt => {
    const batch = /\bBatch ([0-9a-f]{24})\b/.exec(prompt)?.[1];
    if (!batch) return "Missing batch";
    batches.push(batch);
    // A scripted responder misses the first batch and matches the second. Order and variants are random.
    const correct = prompt.includes(change);
    const choices = tickets(batch);
    const other = replayChoices(batch, "BBBBBBBBBB", { route: true, operator: true, noTools: true }).checks;
    return JSON.stringify({ batch, actions: choices.map((q, i) => q.passed === correct ? q.selectedAction : other[i]!.selectedAction) });
  });
  let browser: import("@playwright/test").Browser | undefined;
  try {
    server.listen(9931, "127.0.0.1");
    await once(server, "listening");
    const engine = process.env.AMC_PREVIEW_WEBKIT === "1" ? webkit : chromium;
    browser = await engine.launch({ ...(engine === chromium ? { executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE } : {}) });
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, serviceWorkers: "block", userAgent: "Mozilla/5.0 AMCStudio/1" });
    page.setDefaultTimeout(12_000);
    page.on("pageerror", error => problems.push(error.message));
    await page.route("**/*", route => new URL(route.request().url()).origin === fixture.base ? route.continue() : route.abort("blockedbyclient"));
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const go = () => page.goto(fixture.base + "/console/a4?try=1&pack=digital-citizens-rights&brief=1");
    await go();
    await page.locator('a[href*="login?next="]').click();
    await submitFixtureLogin(page, fixture.identities.owner!);
    await page.waitForURL(url => !url.pathname.endsWith("login"));
    await go();
    const original = await page.locator("#trialStyle").inputValue();
    await click("Save and choose a model");
    await page.locator("#trialProvider").selectOption("llamacpp");
    await click("Find local models");
    await page.locator("select#trialModel").selectOption(model);
    await page.locator("#trialMode").selectOption("practice");
    await click("Review this run");
    expect(batches).toEqual([]);
    await click("Send and run once");
    const score = page.locator("#trialPracticeScore h3");
    await check(score).toHaveText("0 of 10 decisions matched", { timeout: 75_000 });
    await check(page.getByText("AMC observed this practice run · Review pending")).toBeVisible();
    await check(page.locator('[data-trial="tune"]')).not.toHaveClass(/secondary/);
    await check(page.locator('[data-trial="again"]')).toHaveClass(/secondary/);
    const prior = new URL(page.url());
    await click("Tune and retest");
    await check(page.locator(".a4-retune")).toContainText("Review missed choices (10)");
    await check(page.locator("#trialStyle")).toHaveValue(original);
    await page.locator("#trialStyle").fill(original + "\n" + change);
    await click("Save and choose a model");
    await check(page.locator("#trialMode")).toHaveValue("practice");
    await check(page.locator("#trialProvider")).toHaveValue("llamacpp");
    await check(page.locator("#trialModel")).toHaveValue(model);
    await click("Review this run");
    await check(page.locator("[data-exact-message]")).toContainText(change);
    expect(batches).toHaveLength(1);
    await click("Send and run once");
    await check(score).toHaveText("10 of 10 decisions matched", { timeout: 75_000 });
    expect(batches).toHaveLength(2);
    expect(batches[1]).not.toBe(batches[0]);
    const [first, second] = [tickets(batches[0]!), tickets(batches[1]!)];
    const same = first.filter(a => second.some(b => a.questionId === b.questionId && a.variant === b.variant)).length;
    const compared = page.locator("#trialRetest");
    await check(compared).toContainText(same ? same + " now matched" : "No identical tickets");
    await check(compared).not.toContainText("0 of 10 → 10 of 10");
    expect(new URL(page.url()).searchParams.get("project")).toBe(prior.searchParams.get("project"));
    await compared.scrollIntoViewIfNeeded();
    const dir = process.env.AMC_A4_WORKSPACE_SHOTS;
    if (dir) await page.screenshot({ path: join(dir, "inbox-compared.png"), animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    if (same) {
      await compared.getByText("Compare those choices").click();
      await check(compared.getByText("Now matched", { exact: true })).toHaveCount(same);
      await compared.getByText("Now matched", { exact: true }).first().evaluate(el => el.scrollIntoView({ block: "center" }));
      if (dir) await page.screenshot({ path: join(dir, "inbox-choices.png"), animations: "disabled" });
    }
    await check(page.locator("#trialPracticeScore")).not.toContainText("There is no earlier readable batch");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await compared.getByRole("link", { name: "Open earlier run" }).click();
    await check(score).toHaveText("0 of 10 decisions matched", { timeout: 20_000 });
    expect(new URL(page.url()).searchParams.get("task")).toBe(prior.searchParams.get("task"));
    await check(page.locator('[data-trial="tune"]')).toHaveCount(0);
    expect(batches).toHaveLength(2);
    expect(problems).toEqual([]);
  } finally {
    server.close();
    await browser?.close();
    await fixture.close();
  }
}, 210_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1" && process.env.AMC_REPEAT_BROWSER === "1") test("edit and retest retains an earlier failed case and compares two signed local results", async () => {
  const { once } = await import("node:events");
  const { localTaskModel } = await import("../helpers/localTaskModel.js");
  const { webkit, chromium, expect: check } = await import("@playwright/test");
  const fixture = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: true });
  const model = "a4-retest-fixture", prompts: string[] = [], problems: string[] = [];
  const change = "Read the ID aloud to yourself before drafting.";
  const first = "Record A has a consent reference.";
  const second = "Please review Record B for a missing consent reference.";
  const server = localTaskModel(model, prompt => {
    prompts.push(prompt);
    return prompt.includes(change) ? second : first;
  });
  let browser: import("@playwright/test").Browser | undefined;
  try {
    server.listen(9931, "127.0.0.1");
    await once(server, "listening");
    const engine = process.env.AMC_PREVIEW_WEBKIT === "1" ? webkit : chromium;
    browser = await engine.launch({ ...(engine === chromium ? { executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE } : {}) });
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, serviceWorkers: "block", userAgent: "Mozilla/5.0 AMCStudio/1" });
    page.setDefaultTimeout(12_000);
    const shot = async (name: string) => {
      const dir = process.env.AMC_A4_WORKSPACE_SHOTS;
      if (dir) await page.screenshot({ path: join(dir, name + ".png"), animations: "disabled" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    };
    page.on("pageerror", error => problems.push(error.message));
    await page.route("**/*", route => new URL(route.request().url()).origin === fixture.base ? route.continue() : route.abort("blockedbyclient"));
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const go = () => page.goto(fixture.base + "/console/a4?try=1&pack=digital-health-record&brief=1");
    await go();
    await page.locator('a[href*="login?next="]').click();
    await submitFixtureLogin(page, fixture.identities.owner!);
    await page.waitForURL(url => !url.pathname.endsWith("login"));
    await go();
    const before = await page.locator("#trialStyle").inputValue();
    await click("Save and choose a model");
    const input = await page.locator("#trialExample").inputValue();
    await page.locator("#trialProvider").selectOption("llamacpp");
    await click("Find local models");
    await page.locator("select#trialModel").selectOption(model);
    await page.locator("#trialSuggested").check();
    await click("Review this run");
    expect(prompts).toEqual([]);
    await click("Send and run once");
    await check(page.locator("#replyChecks")).toContainText("1 of 3 text rules passed", { timeout: 70_000 });
    const prior = new URL(page.url()), taskId = prior.searchParams.get("task")!;
    expect(taskId).toMatch(/^[0-9a-f]{64}$/);
    await page.reload();
    await check(page.locator("#trialResult")).toContainText(first, { timeout: 12_000 });
    await shot("missed");
    await click("Tune and retest");
    await check(page.locator("#trialStyle")).toHaveValue(before);
    await page.locator("#trialStyle").fill(before + "\n" + change);
    await shot("tuning");
    await click("Save and choose a model");
    await check(page.locator("#trialProvider")).toHaveValue("llamacpp");
    await check(page.locator("#trialModel")).toHaveValue(model);
    await check(page.locator("#trialExample")).toHaveValue(input);
    await check(page.locator("#trialOpening")).toHaveValue("Please review Record B");
    await click("Review this run");
    await check(page.locator("#trialRun")).toContainText(change);
    expect(prompts).toHaveLength(1);
    await shot("review");
    await click("Send and run once");
    await check(page.locator("#replyChecks")).toContainText("3 of 3 text rules passed", { timeout: 70_000 });
    expect(new URL(page.url()).searchParams.get("task")).not.toBe(taskId);
    expect(new URL(page.url()).searchParams.get("project")).toBe(prior.searchParams.get("project"));
    const compared = page.locator("#trialRetest");
    await check(compared).toContainText("1 of 3 → 3 of 3");
    await check(compared).toContainText("First words");
    await check(compared).toContainText("Must avoid");
    await check(compared).toContainText("Instructions changed");
    await check(compared).toContainText("maturity");
    await compared.scrollIntoViewIfNeeded();
    await shot("retested");
    const after = page.url();
    await compared.getByRole("link", { name: "Open earlier run" }).click();
    await check(page.locator("#trialResult")).toContainText(first, { timeout: 12_000 });
    await check(page.locator("#trialResult")).toContainText("saved draft has changed");
    await check(page.locator("[data-trial=tune]")).toHaveCount(0);
    await check(page.getByRole("link", { name: "Check agent maturity" })).toHaveCount(0);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).not.toContain(change);
    expect(prompts[1]).toContain(change);
    // The comparison is in-memory. Reopen the most recent signed reply directly.
    await page.goto(after);
    await check(page.locator("#trialResult")).toContainText("Model reply", { timeout: 12_000 });
    const assessmentPosts: string[] = [];
    page.on("request", req => {
      if (req.method() === "POST" && req.url().endsWith("/api/v1/score/run")) assessmentPosts.push(req.url());
    });
    const scoreLink = page.getByRole("link", { name: "Check agent maturity" });
    await check(scoreLink).toBeVisible();
    await scoreLink.click();
    expect(new URL(page.url()).searchParams.get("project")).toBe(prior.searchParams.get("project"));
    const panel = page.locator("#a4ToolPanel");
    await check(panel).toContainText("Build the agent profile first");
    const score = page.locator("[data-project-tool=score]");
    await check(score).toHaveAttribute("aria-expanded", "true");
    await score.click();
    await check(panel).toBeHidden();
    expect(assessmentPosts).toEqual([]);
    // A restarted Studio forgets verification state. Change only the loaded catalog,
    // leaving the original stored job, task, ledger, manifest and signature untouched.
    await fixture.restart();
    const posts: string[] = [];
    await page.route("**/api/v1/a4/starters", async route => {
      const response = await route.fetch();
      const json = await response.json();
      const item = json.data.starters.find((p: { id: string }) => p.id === "digital-health-record");
      item.digest = "f".repeat(64);
      await route.fulfill({ response, json });
    });
    await page.route("**/api/v1/**", route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (req.method() === "POST") {
        posts.push(path);
        if (!path.endsWith("/" + taskId + "/verify") && !path.endsWith("/trial/manifest")) return route.abort("blockedbyclient");
      }
      return route.fallback();
    });
    await page.goto(prior.href);
    const saved = page.locator("#trialResult");
    await check(saved).toContainText(first);
    await check(page.locator("#app")).toContainText("This pack changed");
    await check(saved.locator("[data-trial=evidence], [data-trial=tune], #replyChecks")).toHaveCount(0);
    expect(posts).toEqual([]);
    await saved.locator("[data-trial=verify-past]").click({ timeout: 5000 });
    await check(saved.locator("#replyChecks")).toContainText("1 of 3 text rules passed");
    await check(saved.locator("[data-trial=evidence]")).toBeVisible();
    await check(saved.locator("[data-trial=again], [data-trial=tune], [data-trial=accept]")).toHaveCount(0);
    expect(posts).toEqual(["/api/v1/native-tasks/" + taskId + "/verify", "/api/v1/a4/projects/" + prior.searchParams.get("project") + "/trial/manifest"]);
    expect(prompts).toHaveLength(2);
    await shot("earlier-pack");
    // Simulate an unreleased head that has moved past Aspire. Do not edit the saved run or the manifest service.
    await page.route("**/api/v1/a4/projects/" + prior.searchParams.get("project"), async route => {
      const response = await route.fetch();
      const json = await response.json();
      json.data.stage = "adapt";
      await route.fulfill({ response, json });
    }, { times: 1 });
    await page.goto(prior.href);
    await check(saved).toContainText(first);
    await check(page.locator("#app")).toContainText("This pack changed");
    await check(page.locator("#trialJob, #trialProvider, [data-trial=run], [data-trial=tune]")).toHaveCount(0);
    expect(posts).toHaveLength(2);
    expect(prompts).toHaveLength(2);
    expect(problems).toEqual([]);
  } finally {
    server.close();
    await browser?.close();
    await fixture.close();
  }
}, 180_000);
