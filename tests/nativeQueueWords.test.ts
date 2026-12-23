import { expect, test } from "vitest";
import { completionWords, nativeTasksShell, renderTaskRecovery, taskStateLabel } from "../src/console/assets/nativeTasksView.js";
import { describeCompletion, type TaskCompletion } from "../src/agent/taskCompletion.js";

test("Studio and the CLI both qualify a successful command and distinguish it from a protected comparison", () => {
  for (const [status, reason, expected] of [
    ["not-verified", "editable-check", /not verified.*files/i],
    ["not-checkable", "no-checks", /no check available/i],
    ["checks-passed", "workspace-checks", /checks passed.*last change|passed.*checks after the last change/i],
    ["checks-passed", "selected-checks", /selected checks/i]
  ] as const) {
    const completion: TaskCompletion = { status, reason, turn: 1 };
    for (const words of [describeCompletion(completion), completionWords({ completion })]) expect(words).toMatch(expected);
  }
});

test("the opt-in is explicit, and the queue status never invites a manual resume or implies answer accuracy", () => {
  expect(nativeTasksShell("default")).toMatch(/id="nativeTaskDetachedChoice" hidden[\s\S]+id="nativeTaskDetached" type="checkbox"/);
  const task = { state: "failed", recovery: { state: "ready" }, queue: { state: "INTERRUPTED", attempt: 1, teardown: null, eventId: "proof" } };
  expect(taskStateLabel(task)).toBe("Interrupted");
  expect(renderTaskRecovery({ ...task, queue: { ...task.queue, state: "QUEUED", reason: "FOLLOW_UP_AT" } }))
    .toContain("review permissions again");
  expect(renderTaskRecovery({ ...task, queue: { ...task.queue, reason: "START_DEFERRED" } }))
    .toContain("stopped before sending your text");
  expect(renderTaskRecovery({ ...task, queue: { ...task.queue, state: "CLAIMED", reason: "START_CONTINUING" } }))
    .toContain("check your access again");
  expect(renderTaskRecovery(task)).toContain("will not repeat");
  expect(renderTaskRecovery(task)).not.toContain("ready to resume");
  const check = { ...task, queue: { ...task.queue, state: "VERIFIED", teardown: "sealed" } };
  expect(taskStateLabel(check)).toBe("Selected checks passed");
  expect(renderTaskRecovery(check)).toContain("Session sealed");
  expect(renderTaskRecovery(check)).toContain("proof");
  const declared = { role: "verifier", status: "passed", scope: "file-digests", claimed: true, count: 2 };
  const report = renderTaskRecovery({ ...check, queue: { ...check.queue, verdict: declared } });
  expect(report).toContain("AMC detected a possible completion claim");
  expect(report).toContain("A separate checker confirmed 2 file comparisons");
  const failed = renderTaskRecovery({ ...check, queue: { ...check.queue, state: "NOT_VERIFIED",
    verdict: { ...declared, status: "did-not-pass" } } });
  expect(failed).toContain("could not confirm every file");
  expect(renderTaskRecovery({ ...check, queue: { ...check.queue, state: "FAILED", reason: "APPROVAL_DENIED" } })).toContain("reviewer said no");
  expect(renderTaskRecovery({ ...check, queue: { ...check.queue, state: "FAILED", reason: "APPROVAL_EXPIRED" } })).toContain("approval window closed");
  expect(taskStateLabel({ ...task, queue: { state: "NOT_CHECKABLE" } })).toBe("Finished without checks");
  expect(taskStateLabel({ ...task, queue: { state: "NEEDS_RECONCILE" } })).toBe("Check earlier actions");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a signed-in owner can run a background task from Studio, return and see the recorded outcome", async () => {
  const { chromium, expect: check } = await import("@playwright/test");
  const { publicTaskHttpFixture } = await import("./helpers/publicTaskHttpFixture.js");
  const { NativeTasksPage } = await import("./e2e/native-tasks-page.mjs");
  const f = await publicTaskHttpFixture("success", "sqlite", { detached: true, pinNewMonitor: true });
  const browser = await chromium.launch({ headless: true,
    ...(process.env.AMC_TEST_BROWSER_EXECUTABLE ? { executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 830 }, serviceWorkers: "block" });
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));
    await page.route("**/*", route => new URL(route.request().url()).origin === f.base ? route.continue() : route.abort("blockedbyclient"));
    const ui = new NativeTasksPage(page, check, f.base, "default");
    await ui.open(f.identities.owner);
    await ui.choose("none");
    await page.locator('[data-act="may"]').click();
    await check(page.locator("#nativeTaskDetached")).not.toBeChecked();
    await page.locator("#nativeTaskDetached").check();
    await page.locator('[data-act="settings"] button').click();
    await check(page.locator("#c-file")).toBeDisabled();
    await page.locator("#c-in").fill("List the two fictional items, grapes and lemons.");
    const screen = async (name: string) => {
      if (process.env.AMC_TRIAL_SHOTS) await page.screenshot({ path: process.env.AMC_TRIAL_SHOTS + "/" + name + ".png", fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    };
    await screen("submit");
    const ack = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/native-tasks");
    await page.locator("#nativeTaskSubmit").click();
    const accepted = await ack;
    expect(accepted.status()).toBe(202);
    const task = (await accepted.json()).data;
    expect(task.queue.state).toBe("QUEUED");
    await page.goto("about:blank");
    await page.goto(ui.url().replace("chat=new", "chat=" + task.taskId));
    await check(page.locator("#nativeTaskState")).toHaveText("Finished without checks", { timeout: 55_000 });
    await check(page.locator("#nativeTaskRecovery")).toContainText("Session sealed");
    await check(page.locator("#nativeTaskResume")).toBeHidden();
    await check(page.locator("#c-in")).toBeHidden();
    await screen("result");
    await page.setViewportSize({ width: 390, height: 844 });
    await screen("result-mobile");
    await ui.newTask();
    await ui.choose("none");
    await page.locator('[data-act="may"]').click();
    await check(page.locator("#nativeTaskDetached")).not.toBeChecked();
    const sessionId = (await f.poll(task.taskId)).task.sessionId;
    expect(sessionId).toBeTruthy();
    const session = page.locator(`li.agent-session[data-session="${sessionId}"]`);
    await page.goto(f.base + "/console/runtime?agent=default");
    await check(session).toBeVisible({ timeout: 15_000 });
    await check(page.locator(".stat-row li").filter({ hasText: "finished" }).locator("strong")).toHaveText("1");
    await check(page.locator(".stat-row li").filter({ hasText: "in all" }).locator("strong")).toHaveText("1");
    await screen("runs-mobile");
    await page.setViewportSize({ width: 1360, height: 900 });
    await screen("runs");
    await page.goto(f.base + "/console/home?agent=default");
    await check(page.locator("#homeGreeting")).toHaveText("What do you need?", { timeout: 20_000 }); // made-up answers are practice, not work
    await page.locator("#homeOptions > summary").click();
    await page.locator("#homeMore > summary").click();
    const steps = page.locator("#homeMore > ul > li").filter({ hasText: " · " });
    await check(steps.locator(`a[href*="session=${sessionId}"]`)).toHaveCount(2, { timeout: 20_000 });
    await check(steps.filter({ hasText: "Made-up data. No AI ran." }).first()).toBeVisible();
    await check(steps.filter({ hasText: "· waiting" })).toHaveCount(2);
    await screen("first-steps");
    expect(errors).toEqual([]);
  } finally { await browser.close(); await f.close(); }
}, 140_000);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a local owner can verify the same closed recording after pinning the monitor", async () => {
  const { chromium, expect: check } = await import("@playwright/test");
  const { publicTaskHttpFixture } = await import("./helpers/publicTaskHttpFixture.js");
  const { NativeTasksPage } = await import("./e2e/native-tasks-page.mjs");
  const { workspaceMonitorKey } = await import("../src/trust/monitorPin.js");
  const f = await publicTaskHttpFixture();
  const browser = await chromium.launch({ headless: true,
    ...(process.env.AMC_TEST_BROWSER_EXECUTABLE ? { executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE } : {}) });
  try {
    const pin = workspaceMonitorKey(f.workspace).fingerprint;
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    const writes: string[] = [];
    page.on("request", r => {
      const path = new URL(r.url()).pathname;
      if (r.method() === "POST" && path.includes("/native-tasks")) writes.push(path);
    });
    const ui = new NativeTasksPage(page, check.configure({ timeout: 20_000 }), f.base, "default");
    await ui.open(f.identities.owner);
    await ui.create("Report a fictional timetable gap for a person to review.");
    const task = await ui.ready();
    const button = page.locator("#nativeTaskVerify");
    await ui.more();
    await check(button).toHaveText("Close and verify");
    const closed = await ui.control("verify");
    const same = { state: "closed", sessionId: task.sessionId, taskId: task.taskId, revision: task.revision };
    expect(closed).toMatchObject({ ...same, verification: "failed" });
    await check(page.getByText("Recorded, not yet verified", { exact: true }).first()).toBeVisible();
    await ui.more();
    await check(button).toHaveText("Verify evidence");
    expect(closed.error).toContain(pin);
    expect(closed.error).toContain("Verify evidence");
    const url = page.url();
    await page.goto("about:blank");
    process.env.AMC_EXPECTED_MONITOR_FINGERPRINT = pin;
    await f.restart();
    await page.goto(url);
    await ui.more();
    await check(button).toHaveText("Verify evidence", { timeout: 20_000 });
    const verified = await ui.control("verify");
    expect(verified).toMatchObject({ ...same, verification: expect.stringMatching(/^(externally-anchored|anchored-prefix)$/) });
    await check(page.getByText("Recorded, not yet verified", { exact: true })).toHaveCount(0);
    expect(writes.map(p => p.split("/").at(-1))).toEqual(["native-tasks", "verify", "verify"]);
  } finally {
    await browser.close();
    await f.close();
  }
}, 120_000);
