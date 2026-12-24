import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, OWNER, pageIsThere, startBrowser, withLook } from "./standIn.js";
import { acts, load, view } from "../../../src/console/assets/example/clinic.js";
import { sample } from "../../../src/console/assets/chat/taskAddress.js";

pageIsThere("example");
afterEach(() => vi.unstubAllGlobals());
const id = randomUUID(), digest = "d".repeat(64), message = "Made-up data. No AI ran.";
const stopped = { example: true, message, id, revision: 1, state: "stopped", approvalRequestId: null,
  taskId: "session", incidentId: "incident", killId: "stop", reason: "Check the time." };
const waiting = { ...stopped, revision: 2, state: "waiting", approvalRequestId: "apprreq_letter" };
const letter = { ...waiting, requestDigestSha256: digest, path: "letter.txt", before: null, after: "Dear <b>Sam</b>\n" };
const sealed = { ...waiting, revision: 3, state: "sealed", checkCode: "a".repeat(100) };
const refused = { ...waiting, revision: 3, state: "refused" };
const failed = { ...stopped, state: "failed" };

test("the clinic keeps each decision separate and marks every screen as an example", () => {
  for (const [state, title] of [
    [{ loading: true }, "One moment"], [{ account: true }, "Make an account"], [{ denied: true }, "owner"],
    [{ run: stopped }, "Why may it go on?"], [{ run: letter }, "Yes, write it"], [{ run: waiting }, "Open it again"],
    [{ run: sealed }, "The file is written and sealed."], [{ run: refused }, "Nothing was written."],
    [{ run: failed }, "AMC could not finish the example."],
    [{ removed: true }, "removed"], [{ problem: "AMC could not open the example." }, "Try again"]
  ] as const) {
    const page = String(view(state));
    expect(page.match(/<h1\b/g)).toHaveLength(1);
    expect(page).toContain(message);
    expect(page).toContain(title);
    expect(page).not.toMatch(/undefined|null|NaN|\[object|<b>Sam/);
    expect(page.match(/class="btn go/g)?.length ?? 0).toBeLessThanOrEqual(1);
    if ("run" in state) expect(page).toContain("Remove the example");
    for (const [, name] of page.matchAll(/data-act="(?!amc-)([^"]+)"/g)) expect(Object.hasOwn(acts, name!)).toBe(true);
  }
  expect(String(view({ run: waiting }))).not.toContain("Yes, write it");
  expect(String(view({ run: letter }))).toContain("&lt;b&gt;Sam");
  expect(String(view({ run: sealed }))).toContain("./assets/desktop-check.html");
  expect(String(sample("default", true, true))).toContain("See a stop and a sealed file");
  expect(String(sample("default", true, false))).not.toContain("./example");
});

test("load, release, read, decide and confirmed removal use the exact private run", async () => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const me = { ...OWNER, nativeCsrfToken: randomUUID() };
  const replaceState = vi.fn();
  vi.stubGlobal("history", { replaceState });
  vi.stubGlobal("location", { pathname: "/console/example", search: "" });
  vi.stubGlobal("window", { location });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null });
    const data = init.method === "DELETE" ? { removed: true } : url.endsWith("/continue") ? waiting
      : url.endsWith("/view") ? letter : url.endsWith("/decide") ? sealed : stopped;
    return Response.json({ ok: true, data });
  });
  await load({ me: { ...me, roles: ["OPERATOR"] } });
  await load({ me: { ...me, thisComputer: true } });
  expect(calls).toHaveLength(0);
  location.search = "?id=..";
  expect(await load({ me })).toMatchObject({ missing: true });
  expect(calls).toHaveLength(0);
  location.search = "";
  const state = await load({ me });
  const set = (patch: object) => Object.assign(state, patch);
  const api = { me, state, draw: set, set, shut: vi.fn(), ask: vi.fn() };
  expect(calls[0]?.body).toMatchObject({ starterId: "north-clinic" });
  expect(replaceState).toHaveBeenCalled();
  await acts.resume("", { elements: { reason: { value: "Checked." } } }, api);
  expect(calls[1]?.body).toMatchObject({ reason: "Checked.", expectedRevision: 1 });
  expect(calls[2]?.url).toContain("/" + id + "/approvals/requests/apprreq_letter/view");
  await acts.decide("yes", {}, api);
  expect(calls[3]?.body).toMatchObject({ decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: digest });
  expect(String(view(state))).toContain("Save the file");
  acts.remove("", {}, api);
  expect(api.ask).toHaveBeenCalledOnce();
  expect(calls).toHaveLength(4);
  await acts.erase("", {}, api);
  expect(calls[4]).toMatchObject({ method: "DELETE", body: { expectedRevision: 3 } });
  for (const run of [refused, failed]) {
    set({ run, removed: false });
    await acts.restart("", {}, api);
  }
  expect(api.ask).toHaveBeenCalledTimes(3);
  expect(calls).toHaveLength(5);
  await acts.erase("restart", {}, api);
  expect(calls.slice(5).map(call => call.method)).toEqual(["DELETE", "POST"]);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
  test("the letter survives reload, refusal writes nothing, and a new run can be sealed", { timeout: BUSY_MAC }, async () => {
    const browser = await startBrowser();
    try {
      for (const colorScheme of ["dark", "light"] as const) await withLook(browser, async ({ page, console: base }) => {
        let run: typeof stopped | typeof waiting | typeof sealed = stopped;
        await page.route(/\/api\/v1\/a4\/examples(?:\/|$)/, route => {
          const req = route.request(), path = new URL(req.url()).pathname;
          if (req.method() === "DELETE") return route.fulfill({ json: { ok: true, data: { removed: true } } });
          if (path.endsWith("/examples")) run = stopped;
          if (path.endsWith("/continue")) run = waiting;
          if (path.endsWith("/decide")) run = req.postDataJSON().decision === "DENY" ? refused : sealed;
          return route.fulfill({ json: { ok: true, data: path.endsWith("/view") ? letter : run } });
        });
        await page.goto(base + "/example");
        const main = page.locator("#main");
        for (const name of ["No", "Yes, write it"]) {
          await main.getByLabel("Why may it go on?").fill("Checked.");
          await main.getByRole("button", { name: "Let it go on" }).click();
          await main.locator("[data-result] pre").waitFor();
          await page.reload();
          await main.getByRole("button", { name, exact: true }).click();
          if (name === "No") {
            await main.getByText("Start again").click();
            await page.getByRole("dialog").getByRole("button", { name: "Remove and start again" }).click();
          }
        }
        await main.getByText("Save the file").waitFor();
        for (const width of [1440, 1366, 1024, 1920, 720]) {
          await page.setViewportSize({ width, height: width === 720 ? 450 : 768 });
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
        await page.emulateMedia({ media: "print" });
        expect(await main.getByText(message, { exact: true }).isVisible()).toBe(true);
      }, { colorScheme });
    } finally { await browser.close(); }
  });
  test("an owner can release and remove the real Studio example", { timeout: BUSY_MAC }, () => withStudio(async (page, base) => {
    await page.goto(base + "/console/example");
    const main = page.locator("#main");
    await main.getByLabel("Why may it go on?").fill("I checked the time.", { timeout: 60000 });
    await main.getByText("Let it go on").click();
    await main.getByText("Yes, write it").click({ timeout: 60000 });
    await main.getByText("Save the file").waitFor({ timeout: 60000 });
    await main.getByText("Remove the example").click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove it" }).click();
    await main.locator("[data-result]").getByText("The example was removed.").waitFor();
  }));
}
