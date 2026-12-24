import { describe, expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, pageIsThere, picture } from "./standIn.js";

pageIsThere("a4", "make");

/** The pages of an agent plan in the real Studio, after a real sign-in: real routes, real records, and no AI company. */
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("an agent plan in the real Studio", { timeout: 3 * BUSY_MAC }, () => {
  test("the first approval rules, five answers and a name become a real plan", () => withStudio(async (page, base) => {
    const trouble: string[] = [];
    page.on("pageerror", (error) => trouble.push(error.message));
    page.on("response", (response) => { if (response.status() >= 400) trouble.push(`${response.status()} ${new URL(response.url()).pathname}`); });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/console/a4?new=1`);
    await page.locator("#saveFirstRules").click();
    await page.getByRole("heading", { level: 1, name: "Question 1 of 5. What should it do?" }).waitFor({ timeout: 30_000 });
    await page.getByRole("textbox", { name: "What should it do?" }).fill("Find visits that have no time yet.");
    await page.getByRole("button", { name: "Health", exact: true }).click();
    await page.getByRole("button", { name: /^All 4\d ideas$/ }).waitFor();
    await page.locator("[data-a4-q-next]").click();
    await page.getByRole("button", { name: "Nothing yet", exact: true }).click();
    await page.locator("[data-a4-q-next]").click();
    await page.getByRole("button", { name: "My team", exact: true }).click();
    await page.locator("[data-a4-q-next]").click();
    await page.getByRole("button", { name: "Change a record", exact: true }).click();
    await page.locator("[data-a4-q-next]").click();
    await page.getByRole("button", { name: "It fits on one page", exact: true }).click();
    await page.locator("[data-a4-q-next]").click();
    await page.getByRole("textbox", { name: "Its name" }).fill("Visit Helper");
    await page.getByRole("button", { name: "Low", exact: true }).click();
    await picture(page, "studio-brief-1440-light");
    await page.getByRole("button", { name: "Write the plan" }).click();
    await page.waitForURL(/\/console\/a4Project\?project=a4p_/, { timeout: 30_000 });
    const id = new URL(page.url()).searchParams.get("project")!;
    const read = async (path: string) => (await (await page.request.get(`${base}/api/v1/a4/projects/${id}${path}`)).json() as { data: Record<string, unknown> }).data;
    const revisions = (await read("/revisions")).revisions as { revisionNo: number; stage: string }[];
    expect(revisions.at(-1)).toMatchObject({ stage: "aspire" });
    await page.goto(`${base}/console/a4?new=1&project=${id}`);
    await page.getByRole("heading", { level: 1, name: "These are your answers. Do you want to change one?" }).waitFor();
    expect(await page.locator(".m-p.paper").allInnerTexts()).toEqual([expect.stringContaining("Find visits"), expect.stringContaining("Nothing yet"),
      expect.stringContaining("My team"), expect.stringContaining("Change a record"), expect.stringContaining("It fits on one page")]);

    // The plan: three checks, one of them with a new answer, then one press that asks for approval.
    await page.getByRole("link", { name: "Back to the plan" }).click();
    const box = page.locator(".m-q"), head = async () => ((await read("")).project ?? await read("")) as { headSeq: number; stage: string; step: string };
    const press = (name: string) => box.getByRole("button", { name, exact: true }).click();
    await box.getByRole("heading", { name: "Is the risk low?" }).waitFor({ timeout: 30_000 });
    await picture(page, "studio-plan-1440-light");
    await press("Yes, that is right");
    await press("Yes, that is right");
    await press("United States");
    await press("Save the place");
    await box.getByRole("heading", { name: "You checked all three" }).waitFor({ timeout: 30_000 });
    expect(await page.locator(".m-sheet").innerText()).toContain("the United States");
    const rules = box.locator('[data-a4-open="approval-rules"]');
    await rules.locator("summary").press("Enter");
    expect(await rules.locator("li").count()).toBe(8);
    const before = await head();
    await press("Ask for approval");
    await expect.poll(async () => (await head()).step, { timeout: 60_000 }).toBe("proposed");
    await expect.poll(async () => ((await read("/gates")).gates as { gate: string; status: string }[]).map(({ gate, status }) => `${gate} ${status}`), { timeout: 60_000 }).toEqual(["direction PENDING"]);
    expect((await head()).headSeq).toBeGreaterThanOrEqual(before.headSeq + 4);
    await box.locator("#a4StartTitle").waitFor();
    await page.waitForTimeout(500);
    await page.locator(".m-sheet").getByText(/Plan 1 for its job/).waitFor();
    const history = page.locator('[data-a4-open="plan-history"]');
    await history.locator("summary").click();
    await history.getByText(/marked risk, approvals and country/).waitFor();
    expect(await history.innerText()).toContain("Plan 1");
    await picture(page, "studio-asked-1440-light");

    // The way to live work of the same agent: nothing is reached, and this computer is no server.
    await page.goto(`${base}/console/a4Project?project=${id}&stage=activate`);
    await page.getByRole("heading", { level: 1, name: "Live work needs a server." }).waitFor({ timeout: 30_000 });
    expect(await page.locator(".m-place.on").count()).toBe(0);
    await picture(page, "studio-release-1440-light");

    // The list of the agents, and the trial of one task: pages of a4.js inside the new look.
    for (const [address, words, name] of [["a4", "The agents you are making.", "list"], ["a4?try=1", "Try one task.", "try"]] as const) {
      await page.goto(`${base}/console/${address}`);
      await page.getByRole("heading", { level: 1, name: words }).waitFor();
      await page.locator("#app :is(a, button):visible").first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(800);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await picture(page, `studio-${name}-1440-light`);
      if (name !== "list") continue;
      // The agents by name: the frame's own Find knows pages only.
      await page.getByRole("button", { name: "Find an agent" }).click();
      await page.getByRole("searchbox").fill("visit");
      await expect.poll(() => page.locator("#a4FindOptions a").first().getAttribute("href")).toBe(`./a4Project?project=${id}`);
      await page.waitForTimeout(300);
      await picture(page, "studio-find-1440-light");
      await page.keyboard.press("Escape");
    }
    expect(trouble).toEqual([]);
  }));
});
