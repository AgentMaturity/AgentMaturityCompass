import type { Page } from "@playwright/test";
import { expect } from "vitest";
import { OWNER, picture, type Answers } from "./standIn.js";

export async function layout(page: Page, name: string): Promise<void> {
  await page.waitForLoadState("networkidle");
  for (const depth of ["simple", "pro"] as const) {
    await page.locator(".me").click();
    await page.locator(`[data-act="amc-detail"][data-val="${depth}"]`).click();
    await page.keyboard.press("Escape");
    expect(await page.locator("html").getAttribute("data-depth")).toBe(depth);
    for (const [width, height] of [[1440, 900], [1366, 768], [1024, 768], [1920, 1080], [720, 900]] as const) {
      await page.setViewportSize({ width, height });
      expect(await page.locator("main h1").count()).toBe(1);
      expect(await page.locator("main .btn.go:visible").count()).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await page.locator("main").innerText()).not.toMatch(/undefined|NaN|\[object/);
      if (width === 1440 || width === 720) await picture(page, name + "-" + depth + "-" + width);
    }
  }
  await page.locator(".me").click();
  await page.locator('[data-act="amc-detail"][data-val="simple"]').click();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 900 });
}

export function fixture(): {
  answer: NonNullable<Answers["instead"]>;
  waiting: { items: object[] }; inventory: { agents: object[] }; freeze: { active: boolean; incidentIds: string[] };
  kill: { active: boolean; kills: object[] }; stop: object; call: object; agent: object; data: Record<string, unknown>; posts: string[];
} {
  const now = Date.now(), posts: string[] = [];
  const freeze = { agentId: "notes", active: false, incidentIds: [] as string[], incidents: [] as object[], actionClasses: [], integrityProblems: [] };
  const agent = { agentId: "notes", agentName: "Visit <b> Notes", role: "Write notes", lastSeenTs: now, registered: true,
    hooks: [], runtimes: [], freeze, missing: [], quietKnown: true, quiet: null, limit: { ok: true, reasons: [] } };
  const inventory = { generatedTs: now, agents: [] as object[], unregistered: [], lastSeenKnown: true };
  const waiting = { person: { username: OWNER.username, roles: OWNER.roles }, evaluatedAt: new Date(now).toISOString(), problems: [],
    sources: { approvals: "ok", projects: "ok", evidence: "ok", memory: "ok" }, items: [] as object[] };
  const call = { id: "req", kind: "call", agentName: agent.agentName, agentId: "notes", toolName: "save", you: "decide",
    status: "PENDING", askedBy: { username: "reader", you: false }, required: 1, received: 0, createdTs: now, expiresTs: now + 900000,
    decided: [], needsSignature: false, rolesAllowed: ["OWNER"], canDecide: ["owner"], afterYes: "simulated" };
  const kill = { active: false, kills: [] as object[], unverifiable: 0 };
  const stop = { scope: { kind: "workspace", id: "workspace" }, mode: "stop_all", issuedTs: now, issuedBy: "owner",
    signature: "signed", reason: "This is a test", killId: "test", incidentId: null, v: 1 };
  const data: Record<string, unknown> = {
    "/console/waiting": waiting, "/fleet/inventory": inventory, "/runtime/kill-switch": kill,
    "/fleet/freeze/status": freeze, "/a4/inbox": { items: [] }, "/a4/options": { workspace: { readOnly: false } },
    "/fleet/agents/notes": { id: "notes", agentName: "Visit <b> Notes", primaryTasks: ["Write notes"] }, "/runtime/now": { generatedTs: now, tasks: [], actions: [], complete: true, unknownEnds: 0 },
    "/usage": { known: true, window: { until: new Date(now).toISOString() }, total: { requests: 0 }, agent: [], day: [], company: [], model: [], leftOut: 0 },
    "/incidents": { incidents: [] }, "/console/today": { agents: [], last: [], complete: true, problems: [] },
    "/native-tasks": { tasks: [{ agentId: "default", taskId: "a".repeat(64), provider: "stub", model: null, updatedAt: now }] },
    "/governor/outcomes": { outcomes: [] }, "/score/question-sets": { questionSets: [] }
  };
  const answer: NonNullable<Answers["instead"]> = (path, method) => {
    const key = path.replace(/^\/api\/v1/, "");
    if (method === "POST" && path !== "/auth/here") {
      posts.push(key);
      if (key === "/agents/notes/full-score") return { status: 200, body: { ok: true, structured: { signed: false } } };
      if (key.startsWith("/fleet/freeze")) {
        freeze.active = key === "/fleet/freeze";
        freeze.incidentIds = freeze.active ? ["incident_one"] : [];
        freeze.incidents = freeze.active ? [{ incidentId: "incident_one", reason: "This is a test", frozenBy: OWNER.username, createdTs: now }] : [];
        return { status: freeze.active ? 201 : 200, body: { ok: true, data: freeze.active
          ? { frozen: true, agentId: "notes", incidentId: "incident_one" } : { lifted: true, agentId: "notes", liftedIds: ["incident_one"] } } };
      }
    }
    if (key in data) return { status: 200, body: path.startsWith("/api/") ? { ok: true, data: data[key] } : data[key] };
    if (key.endsWith("/status") && key.startsWith("/agents/")) return { status: 200, body: { agentId: key.split("/")[2], state: "empty", latest: null, comparison: null } };
    if (key === "/onboarding/status") return { status: 200, body: { state: { steps: [] } } };
    return false;
  };
  return { answer, waiting, inventory, freeze, kill, stop, call, agent, data, posts };
}

export async function demoHome(page: Page): Promise<void> {
  const { expect: check } = await import("@playwright/test");
  // Find knows the example of each industry, by its name and by the words of its field.
  await page.keyboard.press("Control+k");
  const search = page.locator("#find-in"), first = page.locator('#found [aria-selected="true"]');
  await check(search).toBeFocused();
  await search.fill("digital health record");
  await check(first).toHaveAttribute("href", /\/a4\?pack=digital-health-record$/);
  await search.fill("refund");
  await check(first).toHaveAttribute("href", /\/a4\?pack=digital-payments$/);
  await page.keyboard.press("Escape");
  await check(search).toHaveCount(0);
  await page.locator("#homePack").focus();
  await page.keyboard.press("Control+k");
  await search.fill("claims");
  await search.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  await check(search).toBeFocused();
  await page.keyboard.press("Escape");
  await check(search).toHaveCount(0);
  await check(page.locator("#homePack")).toBeFocused();
  await check(page.locator("#roleGateNote")).toContainText("You are looking at an example. Made-up data. No AI ran.");
  await page.getByRole("button", { name: "Use AMC for real" }).click();
  await check(page.getByRole("link", { name: "Open My Workspace" })).toHaveAttribute("href", "./open-my-workspace");
  await check(page.getByText("Open My Workspace", { exact: true })).toHaveCount(1);
  await page.keyboard.press("Escape");
}
