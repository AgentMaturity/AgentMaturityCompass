import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test, vi } from "vitest";
import * as tools from "../../src/console/assets/a4ProjectTools.js";
import { routeOnce } from "../e2e/route-once.mjs";

const project = { projectId: "a4p_" + "1".repeat(32), agentId: "case-agent", revisionNo: 5, headSeq: 23, stage: "activate" };
const allowed = { tune: { allowed: true }, reopen: { allowed: true } };
const owner = { project, stage: "activate", allowed, me: { userId: "owner", roles: ["OWNER"] },
  options: { workspace: { readOnly: false } } };
const deployed = { ...owner, project: { ...project, deployedReleaseId: "release7" } };

test("Tune offers earlier stages before release and a separate cycle for a deployed project only at the authorized head", () => {
  const offer = (ctx: typeof owner) => tools.toolPanel(ctx, "tune");
  expect(offer(owner)).toContain('value="adapt"');
  expect(offer(owner)).not.toContain('value="capabilities"');
  expect(offer(deployed)).toContain('value="capabilities"');
  expect(offer(deployed)).toContain('value="rules"');
  expect(offer(deployed)).toContain("release7");
  expect(offer(deployed)).not.toContain('value="aspire"');
  const assemble = offer({ ...owner, stage: "assemble", project: { ...project, stage: "assemble" } });
  expect(assemble).toContain('value="aspire"');
  expect(assemble).not.toContain('value="adapt"');
  const tasks = (ctx: typeof owner) => tools.toolPanel(ctx, "test");
  for (const stage of ["assemble", "adapt", "activate"]) {
    const advanced = { ...owner, project: { ...project, stage, createdByKey: "LOCAL_USER:owner" }, stage };
    expect.soft(tasks(advanced)).toContain("View earlier tests");
    expect.soft(tasks(advanced)).not.toContain("recorded release");
    expect(tasks({ ...advanced, me: { userId: "other", roles: ["OWNER"] } })).not.toContain("View earlier tests");
    const held = { ...advanced, project: { ...advanced.project, hold: true } };
    expect(tasks(held)).not.toContain("View earlier tests");
  }
  expect(tasks(owner)).toContain('./native-tasks?agent=case-agent');
  expect(tasks(owner)).toContain("separate task");
  const reopened = { ...owner, project: { ...deployed.project, stage: "aspire", createdByKey: "LOCAL_USER:owner" }, stage: "aspire",
    allowed: { ...owner.allowed, ask: { allowed: true } } };
  expect.soft(tasks(reopened)).toContain("./native-tasks?agent=case-agent");
  expect.soft(tasks(reopened)).toContain("View earlier tests");
  expect.soft(tasks(reopened)).not.toContain("Open tests and previous runs");
  expect.soft(offer(reopened)).not.toContain("tune=1");
  for (const ctx of [{ ...owner, me: { userId: "reader", roles: ["VIEWER"] } },
    { ...owner, options: { workspace: { readOnly: true } } },
    { ...owner, project: { ...project, hold: true } },
    { ...owner, project: { ...project, approvedExample: {} } }]) {
    expect(tasks(ctx)).not.toContain("native-tasks");
  }
  for (const ctx of [owner, deployed]) {
    expect(offer(ctx)).not.toContain('data-a4-action="apply-change"');
    for (const denied of [{ stage: "adapt" }, { me: { userId: "other", roles: ["OPERATOR"] } },
      { options: { workspace: { readOnly: true } } }, { project: { ...ctx.project, hold: true } },
      { allowed: { tune: { allowed: false }, reopen: { allowed: false } } }]) {
      expect(offer({ ...ctx, ...denied })).not.toContain("a4ChangeTarget");
    }
  }
});

/** Beside the plan the form with every answer is folded away: a person opens what is around it. */
async function openAnswers(page: Page): Promise<Locator> {
  const field = page.locator('[data-a4-open="change-answers"] [name="problem"]');
  for (const fold of await field.locator("xpath=ancestor::details").all()) {
    if (await fold.getAttribute("open") === null) await fold.locator(":scope > summary").first().click();
  }
  return field;
}

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a changed answer stays editable and cannot be mistaken for the summary being confirmed", async () => {
  const { Journey } = await import("./a4Journey.js");
  const { aspireAnswers } = await import("./a4Harness.js");
  const { cleanupGovernanceFixtures } = await import("../governor/governanceFixture.js");
  const { studioProject } = await import("./studioProject.js");
  try {
    const j = await Journey.start();
    const problem = "Find missing consent fields <before review>";
    await j.p.ok(j.t.alice, "/stages/aspire/answers", { answers: aspireAnswers({ problem }) });
    await studioProject(j, null, async (page, check) => {
      const sent: string[] = [];
      page.on("request", req => {
        if (req.method() === "POST" && req.url().includes("/stages/aspire/")) sent.push(new URL(req.url()).pathname.split("/").pop()!);
      });
      const action = page.locator("button.a4-primary");
      await check(action).toHaveText("Show me what AMC understood");
      const field = await openAnswers(page);
      await field.fill("Do not send this edit");
      await action.click();
      await check(page.locator("[data-answer-warning]")).toContainText("Save or discard");
      await check(page.locator("[data-answer-warning]")).toBeInViewport();
      await check(field).toHaveValue("Do not send this edit");
      expect(sent).toEqual([]);
      // Restoring the saved value without a save is safe, even after focus changes.
      await field.fill(problem);
      await action.click();
      // The plan on paper is the summary now, and the three checks come before the request.
      await check(page.getByRole("heading", { level: 1 })).toHaveText(/This is how AMC understood you/);
      const summary = page.locator(".m-sheet");
      await check(summary).toContainText(problem);
      await check(summary.locator("before")).toHaveCount(0);
      await check(page.locator("#a4StartTitle")).toBeFocused();
      await check(summary).toBeInViewport();
      const dir = process.env.AMC_A4_WORKSPACE_SHOTS;
      if (dir) await page.screenshot({ path: join(dir, "check-summary.png"), animations: "disabled" });
      const box = page.locator(".m-q");
      while (await action.count() === 0) await box.getByRole("button", { name: /^(Yes, that is right|I do not know yet)$/ }).first().click();
      await check(action).toHaveText("Ask for approval");
      await openAnswers(page);
      await field.fill("Draft after review");
      await action.click();
      await check(page.locator("[data-answer-warning]")).toBeVisible();
      expect(sent).toEqual(["understand"]);
      await check(field).toHaveValue("Draft after review");
      await field.fill("Find missing consent details for review");
      const saved = page.waitForResponse(reply => reply.url().endsWith("/stages/aspire/answers") && reply.request().method() === "POST");
      await page.locator('[data-a4-action="answers"]').click();
      expect((await saved).status()).toBe(201);
      // New answers: AMC has to say again what it understood, before anything can be asked.
      await check(action).toHaveText("Show me what AMC understood");
      expect(sent).toEqual(["understand", "answers"]);
      await action.press("Enter");
      await check(summary).toContainText("Find missing consent details for review");
      await check(page.locator("#a4StartTitle")).toBeFocused();
      while (await action.count() === 0) await box.getByRole("button", { name: /^(Yes, that is right|I do not know yet)$/ }).first().click();
      const asked = page.waitForResponse(reply => reply.url().endsWith("/stages/aspire/confirm-understanding"));
      await action.click();
      expect((await asked).ok()).toBe(true);
      await check(page.locator("[data-answer-warning]:visible")).toHaveCount(0);
      expect(sent.slice(0, 4)).toEqual(["understand", "answers", "understand", "confirm-understanding"]);
    });
  } finally {
    cleanupGovernanceFixtures();
    vi.unstubAllEnvs();
  }
}, 120_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("reapplying a proposal after a conflict waits for unsaved answers", async () => {
  const { Journey } = await import("./a4Journey.js");
  const { aspireAnswers } = await import("./a4Harness.js");
  const { cleanupGovernanceFixtures } = await import("../governor/governanceFixture.js");
  const { studioProject } = await import("./studioProject.js");
  try {
    const j = await Journey.start();
    await j.p.ok(j.t.alice, "/stages/aspire/answers", { answers: aspireAnswers() });
    await j.p.ok(j.t.alice, "/stages/aspire/understand");
    await j.p.ok(j.t.alice, "/stages/aspire/confirm-understanding", { confirmed: true });
    await j.p.ok(j.t.alice, "/stages/aspire/explain", { level: "practitioner" });
    await studioProject(j, null, async (page, check) => {
      let requests = 0;
      await page.route("**/stages/aspire/propose", route => {
        const req = route.request();
        if (req.method() !== "POST" || ++requests !== 1) return route.continue();
        // Ask the real service to check an out-of-date first draft.
        const body = req.postDataJSON();
        return route.continue({ postData: JSON.stringify({ ...body, expectedHeadSeq: body.expectedHeadSeq - 1 }) });
      });
      const proposal = () => page.waitForResponse(reply => reply.url().endsWith("/stages/aspire/propose") && reply.request().method() === "POST");
      const stale = proposal();
      await page.locator("button.a4-primary").click();
      expect((await stale).status()).toBe(409);
      const retry = page.locator('[data-a4-action="apply-on-top"]');
      await check(retry).toBeVisible();
      await check(page.locator(".a4-members")).toHaveCount(1);
      const field = page.locator('form[data-a4-answers] [name="problem"]');
      for (const fold of await field.locator("xpath=ancestor::details").all()) {
        if (await fold.getAttribute("open") === null) await fold.locator(":scope > summary").first().click();
      }
      const initial = await field.inputValue();
      await field.fill("Keep this answer private");
      await retry.click();
      await check(page.locator("[data-answer-warning]")).toBeVisible();
      expect(requests).toBe(1);
      await check(field).toHaveValue("Keep this answer private");
      await page.locator('[data-a4-action="discard-answers"]').click();
      await check(field).toHaveValue(initial);
      const accepted = proposal();
      await retry.click();
      expect((await accepted).status()).toBe(201);
      expect(requests).toBe(2);
    });
  } finally {
    cleanupGovernanceFixtures();
    vi.unstubAllEnvs();
  }
}, 120_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("an answer warning leaves the original unconfirmed request available to retry", async () => {
  const { Journey } = await import("./a4Journey.js");
  const { aspireAnswers } = await import("./a4Harness.js");
  const { cleanupGovernanceFixtures } = await import("../governor/governanceFixture.js");
  const { studioProject } = await import("./studioProject.js");
  try {
    const j = await Journey.start();
    await j.p.ok(j.t.alice, "/stages/aspire/answers", { answers: aspireAnswers() });
    await studioProject(j, null, async (page, check) => {
      const requests: string[] = [];
      await page.route("**/stages/aspire/understand", route => {
        requests.push(route.request().postDataJSON().clientRequestId);
        return requests.length === 1 ? route.abort() : route.continue();
      });
      const action = page.locator("button.a4-primary");
      await action.click();
      const retry = page.locator("#a4Retry");
      await check(retry).toBeVisible();
      const field = await openAnswers(page);
      await field.fill("Draft after uncertain result");
      await action.click();
      await check(page.locator("[data-answer-warning]")).toBeVisible();
      await check(retry).toBeVisible();
      expect(requests).toHaveLength(1);
      await page.locator('[data-a4-action="discard-answers"]').click();
      await retry.click();
      await check(page.getByRole("heading", { level: 1 })).toHaveText(/This is how AMC understood you/);
      expect(requests[0]).toBeTruthy();
      expect(requests).toEqual([requests[0], requests[0]]);
    });
  } finally {
    cleanupGovernanceFixtures();
    vi.unstubAllEnvs();
  }
}, 120_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("the job editor loads the last Aspire answers after reopening from Assemble", async () => {
  const { Journey, ASSEMBLE_ANSWERS } = await import("./a4Journey.js");
  const { cleanupGovernanceFixtures } = await import("../governor/governanceFixture.js");
  const { studioProject } = await import("./studioProject.js");
  try {
    const j = await Journey.start();
    await j.throughAspire();
    const before = (await j.p.get(j.t.alice)).body.data!;
    await studioProject(j, null, async (page, check) => {
      await page.getByRole("group", { name: "Agent actions" }).getByRole("button", { name: "Test", exact: true }).click();
      const link = page.getByRole("link", { name: "View earlier tests" });
      await check(link).toBeVisible({ timeout: 5_000 });
      await link.click();
      await check(page.locator("#app")).toContainText("Read-only test history");
      await check(page.locator("#app")).not.toContainText("This pack changed");
      await check(page.locator("#app")).not.toContainText("recorded release");
      await check(page.locator("#trialJob, #trialProvider, [data-trial=run], [data-trial=tune]")).toHaveCount(0);
    });
    await j.p.ok(j.t.alice, "/stages/assemble/answers", {
      answers: Object.entries(ASSEMBLE_ANSWERS).map(([questionId, value]) => ({ questionId, value }))
    });
    await j.p.ok(j.t.alice, "/reopen", { toStage: "aspire", reason: "Review the original audience." });
    const after = (await j.p.get(j.t.alice)).body.data!;
    expect(after).toMatchObject({ stage: "aspire", revision: { stage: "assemble" }, deployedReleaseId: null });
    expect(Number(after.revisionNo)).toBeGreaterThan(Number(before.revisionNo));
    await studioProject(j, null, async (page, check) => {
      await page.getByRole("group", { name: "Agent actions" }).getByRole("button", { name: "Tune" }).click();
      await page.getByRole("link", { name: "Edit the job and retest" }).click();
      await check(page.locator("#trialJob")).toHaveValue("faster replies");
      await check(page.locator("#trialAudience")).toHaveValue("support staff");
    });
  } finally {
    cleanupGovernanceFixtures();
    vi.unstubAllEnvs();
  }
}, 150_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("an owner starts a tuning cycle, then reopens Aspire without replacing the recorded release", async () => {
  const { Journey } = await import("./a4Journey.js");
  const { planPost } = await import("../console/look/planWorld.js");
  const { cleanupGovernanceFixtures } = await import("../governor/governanceFixture.js");
  const { studioProject } = await import("./studioProject.js");
  try {
    // The Journey uses a simulated host, probe and operator receipts. It never deploys a real service.
    const j = await Journey.start();
    // We never use the governance fixture's tool session. Leaving it empty past
    // its startup grace period would make the assessment refuse this workspace.
    const ledger = (await import("../../src/ledger/ledger.js")).openLedger(j.t.workspace);
    try { ledger.sealSession(j.t.sessionId); } finally { ledger.close(); }
    await j.toActivate();
    const prod = await j.production();
    const head = async () => (await j.p.get(j.t.alice)).body.data!;
    const initial = await head();
    expect(initial.deployedReleaseId).toBe(prod.releaseId);
    await studioProject(j, null, async (page, check) => {
      const posts: string[] = [];
      const panel = page.locator("#a4ToolPanel");
      const tool = (name: string) => page.getByRole("group", { name: "Agent actions" }).getByRole("button", { name, exact: true });
      const click = (name: string) => panel.getByRole("button", { name, exact: true }).click();
      const shot = async (file: string) => {
        const dir = process.env.AMC_A4_WORKSPACE_SHOTS;
        if (dir) await page.screenshot({ path: join(dir, file + ".png"), animations: "disabled" });
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      };
      page.on("request", req => {
        const path = new URL(req.url()).pathname;
        if (planPost(path, req.method())) posts.push(path);
      });
      const here = page.waitForRequest(req => req.method() === "POST" && new URL(req.url()).pathname === "/auth/here");
      await tool("Score").click();
      expect((await here).postDataJSON()).toEqual({});
      await check(panel).toContainText("Agent maturity");
      // This profile came from Aspire's actual Build. No evidence of a real deployment is supplied.
      const assessment = page.waitForResponse(row => row.url().endsWith("/api/v1/score/run"));
      await click("Run assessment");
      const scored = await assessment;
      expect(scored.ok()).toBe(true);
      expect(scored.request().postDataJSON()).toEqual({ agentId: initial.agentId, window: "14d", claimMode: "auto", questionSetVersion: "amc-legacy-240-v1" });
      await check(panel).toContainText("No maturity level", { timeout: 25_000 });
      await check(panel).not.toContainText(" / 5");
      await shot("built-assessment");
      expect(posts.splice(0)).toEqual(["/api/v1/score/run"]);
      await tool("Test").click();
      const taskForAgent = "./native-tasks?agent=" + initial.agentId + "&project=" + initial.projectId + "&tool=score";
      await check(panel.getByRole("link", { name: "Set up a separate task" })).toHaveAttribute("href", taskForAgent);
      await tool("Deploy").click();
      await check(panel).toContainText(prod.releaseId);
      await check(panel).toContainText("Reported success");
      await check(panel).toContainText("Current cycle · Production");
      await check(panel).toContainText("AMC check");
      await panel.getByText("Deployment checks", { exact: true }).click();
      await check(panel).toContainText(/Compose qualification is pending|Helm has only passed local checks/);
      await check(panel).not.toContainText("Deployment unavailable here");
      await shot("release-evidence");
      await click("Go to release records");
      const load = page.locator("[data-card=release] [data-a4-action=load-views]");
      await check(load).toBeFocused();
      expect(posts).toEqual([]);
      const detail = page.waitForResponse(row => row.url().endsWith("/releases/" + prod.releaseId));
      await load.click();
      expect((await detail).ok()).toBe(true);
      await check(page.locator("[data-card=release]")).toContainText(prod.releaseId);
      await check(page.locator("[data-card=release]")).toContainText("Package files");
      expect(posts).toEqual([]);
      await tool("Tune").click();
      const target = panel.locator("#a4ChangeTarget");
      const reason = panel.getByRole("textbox", { name: "Reason for change" });
      await check(target).toBeVisible({ timeout: 3500 });
      await target.selectOption("rules");
      await click("Review change");
      await check(panel).toContainText("Write a reason");
      await reason.fill("Run a narrower test in the same market.");
      await click("Review change");
      await check(panel).toContainText(prod.releaseId);
      await check(panel).toContainText("Run a narrower test");
      await check(panel).toContainText("Adapt");
      await click("Edit change");
      await check(reason).toHaveValue("Run a narrower test in the same market.");
      await target.selectOption("capabilities");
      await reason.fill("Test a new tool <review> & retest.");
      await click("Review change");
      await check(panel).toContainText("Test a new tool <review> & retest.");
      await check(panel.locator("review")).toHaveCount(0);
      const size = (el: Element) => getComputedStyle(el).fontSize;
      expect(await panel.locator(".a4-change-reason").evaluate(size)).toBe(await panel.evaluate(size));
      await check(panel).toContainText("Assemble");
      await shot("cycle-review");
      expect(posts).toEqual([]);
      const response = page.waitForResponse(row => row.url().endsWith("/tune"));
      await click("Start tuning cycle");
      const tuned = await response;
      expect(tuned.ok()).toBe(true);
      expect(tuned.request().postDataJSON()).toEqual({ expectedHeadSeq: initial.headSeq,
        clientRequestId: expect.any(String), reason: "Test a new tool <review> & retest.", capabilityChange: true });
      const latest = await head();
      expect(latest).toMatchObject({ stage: "assemble", deployedReleaseId: prod.releaseId, baseReleaseId: prod.releaseId });
      await check(panel).toBeHidden();
      await page.goto(new URL("./a4Project?project=" + j.p.projectId, page.url()).href);
      await tool("Tune").click();
      await target.selectOption("aspire");
      await reason.fill("Review the intended users.");
      await click("Review change");
      await check(panel).toContainText("Aspire");
      await tool("Score").click();
      await tool("Tune").click();
      await check(panel.locator("[data-a4-action=apply-change]")).toHaveCount(0);
      await target.selectOption("aspire");
      await reason.fill("Review the intended users.");
      await click("Review change");
      await shot("reopen-review");
      // A second owner action advances the head between review and the service receiving the request.
      // Let Studio refuse the stale request itself. Automatic replay on the new head would be a bug.
      await routeOnce(page, "**/" + j.p.projectId + "/reopen", async route => {
        await j.p.ok(j.t.alice, "/hold", { reason: "Second window", expectedHeadSeq: latest.headSeq });
        await j.p.ok(j.t.alice, "/resume", { reason: "Second window closed" });
        await route.continue();
      });
      const conflict = page.waitForResponse(row => row.url().endsWith("/reopen"));
      await click("Reopen Aspire");
      const stale = await conflict;
      expect(stale.status()).toBe(409);
      expect(stale.request().postDataJSON().expectedHeadSeq).toBe(latest.headSeq);
      await check(panel).toBeHidden();
      await check(page.locator("body")).toContainText("Someone changed the project");
      await check(page.locator("#a4Retry")).toHaveCount(0);
      const resumed = await head();
      expect(resumed.stage).toBe("assemble");
      expect(resumed.headSeq).toBeGreaterThan(Number(latest.headSeq));
      expect(posts.splice(0)).toEqual([j.p.path + "/tune", j.p.path + "/reopen"]);
      await tool("Tune").click();
      await check(reason).toHaveValue("");
      await target.selectOption("aspire");
      await reason.fill("Review the intended users.");
      await click("Review change");
      const response2 = page.waitForResponse(row => row.url().endsWith("/reopen"));
      await click("Reopen Aspire");
      const reopened = await response2;
      expect(reopened.ok()).toBe(true);
      expect(reopened.request().postDataJSON()).toEqual({ expectedHeadSeq: resumed.headSeq, clientRequestId: expect.any(String),
        toStage: "aspire", reason: "Review the intended users." });
      expect(await head()).toMatchObject({ stage: "aspire", deployedReleaseId: prod.releaseId });
      expect(posts).toEqual([j.p.path + "/reopen"]);
      await check(page.locator(".a4-scope")).toContainText(String(initial.agentId));
      await tool("Test").click();
      await check(panel.getByRole("heading", { name: "Test this agent" })).toBeVisible();
      await check(panel.getByRole("link", { name: "Open tests and previous runs" })).toHaveCount(0);
      const separate = panel.getByRole("link", { name: "Set up a separate task" });
      await check(separate).toHaveAttribute("href", taskForAgent);
      await panel.getByRole("link", { name: "View earlier tests" }).click();
      await check(page.locator("#app")).toContainText("Read-only test history");
      await check(page.locator("#trialConnect, #trialJob, [data-trial=run]")).toHaveCount(0);
      expect(posts).toEqual([j.p.path + "/reopen"]);
      await page.getByRole("link", { name: "Open project", exact: true }).click();
      await tool("Test").click();
      await separate.click();
      await check(page.locator("#nativeTaskAgent")).toHaveValue(String(initial.agentId));
    });
  } finally {
    cleanupGovernanceFixtures();
    vi.unstubAllEnvs();
  }
}, 300_000);
