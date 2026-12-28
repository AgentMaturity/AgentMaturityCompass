import { expect, test } from "vitest";
import { decisionView } from "../../../src/console/assets/approvals/decision.js";
import { BUSY_MAC, OWNER, pageIsThere, startBrowser, withLook } from "./standIn.js";

pageIsThere("memory");

test.each(["accept", "reject"])("an owner confirms %s with a fresh password for the note", step => {
  const now = Date.now(), agent = "default", id = "mem_1234567890abcdef";
  const me = { ...OWNER, nativeCsrfToken: "stand-in" };
  const q = { kind: "memory", agentId: agent, id, you: "decide", expiresTs: now + 3600000 };
  const item = { memoryId: id, agentId: agent, status: "pending", summary: "Read the date", allowedConsumers: ["native"],
    itemSha256: "d".repeat(64), createdAt: new Date(now).toISOString(), expiresAt: new Date(q.expiresTs).toISOString() };
  const form = String(decisionView({ screen: "memory", step, now, agent, id, me, item, q, secure: true, waiting: { person: me, items: [q] } }));
  expect(form).toContain('id="d-password" name="password" type="password"');
  expect(form).not.toContain('name="reason"');
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("memory uses a fresh password and keeps the original fingerprint across a conflict", async () => {
  const browser = await startBrowser();
  const now = Date.now(), memoryId = "mem_1234567890abcdef";
  const item = { agentId: "default", memoryId, itemSha256: "d".repeat(64), summary: "<b>Read the date</b>", lessonType: "correction",
    status: "pending", createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(), allowedConsumers: ["native"] };
  const held = { agentId: "default", total: 1, held: [{ item, memoryId, status: "pending", reason: "Waiting" }] };
  const waiting = { evaluatedAt: new Date(now).toISOString(), person: OWNER, problems: [],
    sources: { approvals: "ok", projects: "ok", memory: "ok", evidence: "ok" }, items: [{ kind: "memory", id: memoryId,
      agentId: "default", agentName: "Clinic", summary: item.summary, createdTs: now, expiresTs: now + 3600000, required: 1, received: 0,
      askedBy: { username: null, you: null }, decided: [], rolesAllowed: ["OWNER"], needsSignature: false, you: "decide" }] };
  try {
    for (const colorScheme of ["dark", "light"] as const) await withLook(browser, async ({ page, console: base, answers }) => {
      const reads = new Map<string, unknown>([
        ["/api/v1/console/waiting", waiting],
        ["/api/v1/console/memory/held", held],
        ["/api/v1/memory", { agentId: "default", items: [] }]
      ]);
      answers.instead = (path, method) => {
        if (method === "GET" && reads.has(path)) return { status: 200, body: { ok: true, data: reads.get(path) } };
        if (method === "POST" && path === "/api/v1/memory/review")
          return { status: 409, body: { ok: false, code: "MEMORY_CHANGED", error: "Changed" } };
        return false;
      };
      await page.goto(base + "/memory");
      const show = page.getByRole("button", { name: "Show", exact: true });
      await show.waitFor();
      expect(await show.evaluate(button => button.clientWidth < document.getElementById("agentPicker")!.clientWidth)).toBe(true);
      expect(await page.locator("#app > a").evaluate(link => Math.abs(link.getBoundingClientRect().left -
        document.querySelector("#app h1")!.getBoundingClientRect().left))).toBeLessThan(2);
      await page.getByRole("link", { name: "Read the note", exact: true }).click();
      await page.locator(".d-big").waitFor();
      expect(await page.locator(".d-big").textContent()).toBe(item.summary);
      await page.locator('[data-val="accept"]').click();
      await page.locator("#d-password").fill(crypto.randomUUID());
      const sent = page.waitForRequest(req => req.method() === "POST" && new URL(req.url()).pathname === "/api/v1/memory/review");
      await page.locator("#d-save").click();
      const request = await sent;
      expect(request.postDataJSON().itemSha256).toBe(item.itemSha256);
      await page.locator("#app").getByText("It changed while you were reading. Open it again.", { exact: true }).waitFor();
      expect(await page.locator("[type=password]").count()).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }, { colorScheme, viewport: { width: colorScheme === "light" ? 720 : 1440, height: 900 } });
  } finally { await browser.close(); }
}, BUSY_MAC);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("an owner opens the pending note from the real waiting list", async () => {
  const { withStudio } = await import("../withStudio.js");
  const { asPerson, writeLesson } = await import("../../helpers/reasoningMemoryFixture.js");
  await withStudio(async (page, base, workspace) => {
    asPerson();
    const item = writeLesson(workspace, "approval-note", "Keep the corrected date");
    await page.goto(base + "/console/approvals");
    await page.locator('[data-appr="' + item.memoryId + '"] a').first().click();
    await page.locator(".d-big").waitFor();
    expect(await page.locator(".d-big").textContent()).toBe(item.summary);
    await page.locator('[data-val="reject"]').click();
    await page.locator("#d-password").fill(crypto.randomUUID());
    await page.locator("#d-save").click();
    await page.getByText(/did not accept that password/).waitFor();
    expect(await page.locator("#d-password").inputValue()).toBe("");
  });
}, BUSY_MAC);
