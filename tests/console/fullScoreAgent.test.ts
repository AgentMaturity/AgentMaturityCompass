/**
 * studio-ui inherit slice: "Run the full score" ran bare `amc` and was offered only on the default agent, on the
 * assumption that bare `amc` scores "default". It scores chosenAgentId(cwd, --agent): --agent, else AMC_AGENT_ID in
 * Studio's environment, else the workspace's current agent, else its only agent; with several agents and no name it
 * asks (src/cli.ts program.action, src/fleet/chosenAgent.ts). The console names the agent. Since 2026-11-19 the page reads the run with
 * /runs/:id/report?agentId=<agent> (that agent's records), so the button is offered for every agent the page shows.
 * Since T-002 the button calls the typed route POST /agents/:id/full-score, which runs `amc --json --agent <id>`; the
 * CLI bridge is no longer involved (tests/cliBridgeLeastPrivilege.test.ts covers the route).
 */
import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { HOST_MODE_SCORE_NOTE, replaceInHostMode } from "../../src/console/assets/hostModeActions.js";

const app = readFileSync("src/console/assets/app.js", "utf8");

describe("Run the full score", () => {
  test("calls the typed route for the page's agent", () => {
    expect(app).toContain("await apiPost(`/agents/${encodeURIComponent(agentId)}/full-score`, {});");
    expect(app).toContain('bindFullScore("agentRunScore", renderAgent, agentId);');
    expect(app).toContain("action: '<button id=\"agentRunScore\"");
    expect(app).toContain("/report?agentId=${encodeURIComponent(agentId)}`");
    expect(readFileSync("src/cli.ts", "utf8")).toContain("const agentId = chosenAgentId(process.cwd(), opts.agent ?? activeAgent(program));");
    expect(readFileSync("src/studio/onboardingApi.ts", "utf8")).toContain('studioScoreRun(["--json", "--agent", agentId])');
  });

  test("no longer posts to the CLI bridge", () => {
    expect(app).not.toContain("/cli/exec");
  });
});

// T-094: behind the host router the score routes answer 404, so a /w/<id>/ console offers no button that can only fail.
describe("Run the full score and Run baseline in host mode", () => {
  const fakeButton = () => {
    const note: Record<string, unknown> = {};
    const button = { id: "studioRunFullScore", ownerDocument: { createElement: vi.fn(() => note) }, replaceWith: vi.fn() };
    return { button, note };
  };

  test("a /w/<id>/ console replaces the button with one plain sentence", () => {
    const { button, note } = fakeButton();
    expect(replaceInHostMode(button, "/w/ws-a/console/home")).toBe(true);
    expect(button.replaceWith).toHaveBeenCalledWith(note);
    expect(note.textContent).toBe(HOST_MODE_SCORE_NOTE);
    expect(HOST_MODE_SCORE_NOTE).toMatch(/host mode.*terminal in the workspace folder/);
  });

  test("the note keeps the button's id, so the first-use link 'score them' opens and shows the sentence", () => {
    const { button, note } = fakeButton();
    replaceInHostMode(button, "/w/ws-a/console/home");
    expect(note.id).toBe(button.id);
    expect(app).toContain('const button = document.getElementById("studioRunOnboarding");');
  });

  test("a single-workspace console keeps the button", () => {
    const { button } = fakeButton();
    expect(replaceInHostMode(button, "/console/home")).toBe(false);
    expect(replaceInHostMode(null, "/w/ws-a/console/home")).toBe(false);
    expect(button.replaceWith).not.toHaveBeenCalled();
  });

  test("the view-only demo keeps the button, although it runs behind the router", () => {
    const { button } = fakeButton();
    expect(replaceInHostMode(button, "/w/demo/console/home", true)).toBe(false);
    expect(button.replaceWith).not.toHaveBeenCalled();
    expect(replaceInHostMode(button, "/w/demo/console/home", false)).toBe(true);
  });

  test("both score actions check host mode before they bind", () => {
    expect(app).toContain('if (replaceInHostMode(document.getElementById(id), window.location.pathname, getCurrentUser()?.userId === "local-demo")) return;');
    expect(app).toContain('if (!replaceInHostMode(document.getElementById("studioRunOnboarding"), window.location.pathname, getCurrentUser()?.userId === "local-demo")) onAction(document.getElementById("studioRunOnboarding"), "click", async (event) => {');
  });
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("an operator can run the full score and compare two scores from Studio without the CLI bridge", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const { publicTaskHttpFixture } = await import("../helpers/publicTaskHttpFixture.js");
  const { addUser } = await import("../../src/auth/authApi.js");
  const { submitFixtureLogin } = await import("../e2e/fixture-login.mjs");
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  const web = process.env.AMC_SOURCE_WEBKIT === "1";
  const browser = await (web ? webkit : chromium).launch({ headless: true,
    ...(!web && process.env.AMC_TEST_BROWSER_EXECUTABLE ? { executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE } : {}) });
  try {
    const credentials = { username: "fixture-operator", password: "fixture-" + crypto.randomUUID() };
    addUser({ workspace: f.workspace, ...credentials, roles: ["OPERATOR"] });
    const bridge: string[] = [];
    const isolatedPage = async () => {
      const tab = await browser.newPage({ serviceWorkers: "block", viewport: { width: web ? 375 : 1280, height: 845 } });
      await tab.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.pathname.startsWith("/cli/")) bridge.push(url.pathname);
        return url.origin === f.base ? route.continue() : route.abort();
      });
      return tab;
    };
    const owner = await isolatedPage();
    await owner.goto(f.base + "/console/login");
    await submitFixtureLogin(owner, f.identities.owner!);
    await owner.waitForURL(url => !url.pathname.endsWith("login"));
    await owner.goto(f.base + "/console/drift?agent=default");
    await owner.getByRole("button", { name: "Review local rules" }).click({ timeout: 15000 });
    await owner.getByRole("button", { name: "Cancel", exact: true }).click();
    await owner.getByRole("button", { name: "Review local rules" }).click();
    await owner.getByRole("button", { name: "Sign and save local rules" }).click();
    await check(owner.locator("#driftSetup")).toContainText("Local drift rules are signed.");
    await owner.close();
    const page = await isolatedPage();
    await page.goto(f.base + "/console/login");
    await submitFixtureLogin(page, credentials);
    await page.waitForURL(url => !url.pathname.endsWith("login"));
    await page.goto(f.base + "/console/home");
    const action = page.locator("#studioRunFullScore");
    await page.locator("#homeMore > summary").click({ timeout: 20_000 });
    await page.locator("details.advanced-section", { has: action }).locator(":scope > summary").click({ timeout: 20_000 });
    await check(action).toBeEnabled({ timeout: 20_000 });
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith("/agents/default/full-score") && res.request().method() === "POST",
        { timeout: 90_000 }),
      action.click({ timeout: 10_000 })
    ]);
    const result = await response.json();
    expect({ status: response.status(), ok: result.ok }).toEqual({ status: 200, ok: true });
    await check(page.locator("#status")).toContainText("Assessment finished.", { timeout: 5000 });
    const drift = async () => {
      await page.goto(f.base + "/console/drift?agent=default");
      const [checked] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith("/agents/default/drift/check") && res.request().method() === "POST", { timeout: 60_000 }),
        page.locator("#driftCheck").click()
      ]);
      expect(checked.status()).toBe(200);
      return checked.json();
    };
    const out = page.locator("#driftOut");
    const first = await drift();
    await check(page.locator("#driftSetup")).toContainText("Local drift rules are signed.");
    expect(first.comparison).toBe("EVIDENCE_UNAVAILABLE");
    // The fixture includes a signed baseline used by the action policy.
    expect(first).toMatchObject({ previousRunId: "run_action_policy_fixture", currentRunId: expect.any(String), triggered: false });
    // A baseline made for a policy decision lacks the full diagnostic layers.
    expect(first.reasons).toContainEqual(expect.stringMatching(/^INSUFFICIENT_EVIDENCE/));
    await check(out).toContainText("AMC could not verify enough evidence");
    await check(out).not.toContainText("No drift rule fired");
    await page.goto(f.base + "/console/agent?agent=default");
    const [another] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith("/agents/default/full-score") && res.request().method() === "POST", { timeout: 90_000 }),
      page.locator("#agentRunScore").click()
    ]);
    expect(another.status()).toBe(200);
    await check(page.locator("#status")).toContainText("Assessment finished.");
    const next = await drift();
    expect(next).toMatchObject({ previousRunId: first.currentRunId, currentRunId: expect.any(String) });
    expect(next.currentRunId).not.toBe(first.currentRunId);
    expect(next.comparison).toBe(next.triggered ? "TRIGGERED" : "COMPARED");
    expect(next.activeFreeze).toBe(false);
    await check(out, JSON.stringify(next.reasons)).toContainText(next.triggered ? "A drift rule fired" : "No drift rule fired");
    await check(out).not.toContainText("Two full scores are needed");
    expect(bridge).toEqual([]);
  } finally {
    await browser.close();
    await f.close();
  }
}, 180_000);
