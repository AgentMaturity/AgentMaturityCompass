import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Locator, Page, Route } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { listHelperKinds, planHelperKind, planHelperSwitch, type HelperKindWords } from "../../../src/agent/agentDefinitionWriter.js";
import { claudeHelpers } from "../../../src/agent/agentDefinitionImport.js";
import { READING_TOOLS, READY_HELPERS } from "../../../src/agent/readyHelpers.js";
import { APPROVAL_MODES } from "../../../src/approvals/approvalModes.js";
import { StepRefusal } from "../../../src/studio/localOwner.js";
import { cutOff, faint, outOfReach, tooSmall } from "./measure.js";
import { BUSY_MAC, OWNER, picture, startBrowser, withLook, type Look } from "./standIn.js";

test("the settings page has the part and keeps its script", () => {
  expect(readFileSync("src/console/assets/preferences/parts.js", "utf8")).toContain('from "./parts/helpers.js"');
  expect(readFileSync("src/console/assets/sw.js", "utf8")).toContain("assets/preferences/parts/helpers.js");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("kinds of helper in the settings", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  /** The page in front of the real files of a made-up folder. Only the way there is a stand-in. */
  const open = async (run: (look: Look & { folder: string }) => Promise<void>, { used = true, width = 1440, roles = ["OWNER"] } = {}) => {
    const folder = mkdtempSync(join(tmpdir(), "amc-kinds-page-"));
    const answer = async (route: Route) => {
      const request = route.request(), body = request.postDataJSON() as { seen: string; kind: HelperKindWords; name: string; on: boolean } | null;
      const give = (status: number, json: object) => route.fulfill({ status, json });
      try {
        const data = request.url().endsWith("/claude-code") ? { found: claudeHelpers(folder, { claude: join(folder, "nobody", ".claude") }) } : body === null ? { kinds: listHelperKinds(folder), ready: READY_HELPERS, tools: READING_TOOLS, modes: APPROVAL_MODES, used }
          : request.url().endsWith("/switch") ? planHelperSwitch(folder, body.name, body.on, body.seen).run() : planHelperKind(folder, body.kind, body.seen).run();
        await give(200, { ok: true, data });
      } catch (error) { if (!(error instanceof StepRefusal)) throw error; await give(error.status, { ok: false, code: error.code, error: error.message }); }
    };
    try {
      await withLook(browser, async look => {
        await look.page.route("**/api/v1/helper-kinds**", answer);
        await look.page.goto(`${look.console}/settings#helpers`);
        await look.page.getByRole("heading", { name: "Kinds of helper" }).waitFor();
        await run({ ...look, folder });
      }, { viewport: { width, height: width < 500 ? 844 : 900 }, colorScheme: width < 500 ? "light" : "dark" }, { me: { ...OWNER, roles } });
    } finally { rmSync(folder, { recursive: true, force: true }); }
  };
  const box = (page: Page) => page.getByRole("dialog");
  const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).click();
  const line = (page: Page, name: string) => page.locator(".y-lines li").filter({ has: page.getByRole("heading", { name, exact: true }) });
  const fits = async (page: Page, saveAll?: Locator) => {
    await page.locator("#toast").waitFor({ state: "hidden" });
    for (const measure of [cutOff, outOfReach, tooSmall]) expect(await measure(page)).toEqual([]);
    // The walk ends on Close. Read the long list from the top, then measure the whole save button at the bottom.
    if (saveAll) await box(page).locator(".pop-in").evaluate(panel => { panel.scrollTop = 0; });
    expect(await faint(page)).toEqual([]);
    if (saveAll) {
      expect(await saveAll.isEnabled()).toBe(true);
      await saveAll.scrollIntoViewIfNeeded();
      expect(await faint(page)).toEqual([]);
    }
  };

  test("a new one with three fields: what is wrong stands in the box, the words stay, and then it is there", () => open(async ({ page, folder }) => {
    await press(page, "New");
    await box(page).getByLabel("Name", { exact: true }).fill("Price Reader");
    await box(page).getByLabel("When to use it").fill("Reads price lists.");
    await box(page).getByLabel("What it does").fill("Name the cheapest one.");
    expect(await box(page).getByText("Most steps").isVisible()).toBe(false); // Pro
    await picture(page, "helper-new-1440-dark");
    await fits(page);
    await box(page).getByRole("button", { name: "Save the helper" }).click();
    await box(page).getByRole("alert").getByText("A name has small letters, numbers and dashes, 64 at most.").waitFor();
    expect(await box(page).getByLabel("What it does").inputValue()).toBe("Name the cheapest one.");
    await box(page).getByLabel("Name", { exact: true }).fill("price-reader");
    await page.keyboard.press("Enter");
    await line(page, "price-reader").getByText("Reads price lists.").waitFor();
    await page.locator("#toast").getByText(/Added price-reader\./).waitFor();
    expect(listHelperKinds(folder)).toMatchObject([{ name: "price-reader", tools: [...READING_TOOLS], maxSteps: null, on: true }]);
    await fits(page);
    await picture(page, "helper-kinds-1440-dark");
  }));

  test("a ready one, then off and on again, and Pro sets its limits", () => open(async ({ page, folder }) => {
    await press(page, "Add a ready one");
    await box(page).getByRole("button", { name: "Look at it check-my-work" }).click();
    expect(await box(page).getByLabel("What it does").inputValue()).toContain("Check the work that the task names.");
    await box(page).getByRole("button", { name: "Save the helper" }).click();
    await press(page, "Switch off check-my-work");
    await line(page, "check-my-work").getByText("Switched off.").waitFor();
    expect(listHelperKinds(folder)[0]).toMatchObject({ on: false, place: ".amc/agents/check-my-work.md.off" });
    await press(page, "Switch on check-my-work");
    await page.getByRole("button", { name: "Switch off check-my-work" }).waitFor();
    await page.evaluate(() => { document.documentElement.dataset.depth = "pro"; });
    await press(page, "Open check-my-work");
    await box(page).getByLabel("Search in files").uncheck();
    await box(page).getByLabel("Most steps").fill("20");
    await box(page).getByLabel("Most minutes").fill("1.5");
    await box(page).getByLabel("When it asks you").selectOption("untrusted");
    await box(page).getByLabel("Skills it may load").fill("house-style, letters");
    await fits(page);
    await picture(page, "helper-pro-390-light");
    await box(page).getByRole("button", { name: "Save the helper" }).click();
    await page.locator("#toast").getByText("Saved check-my-work. New chats use it.").waitFor();
    expect(listHelperKinds(folder)[0]).toMatchObject({ tools: ["ls", "glob", "fs.read"], maxSteps: 20, minutes: 1.5, permissionMode: "untrusted", skills: ["house-style", "letters"] });
  }, { width: 390 }));

  test("a helper of Claude Code: what stays behind stands above the words, before anything is saved", () => open(async ({ page, folder }) => {
    await press(page, "From Claude Code");
    await box(page).getByText("AMC found no helpers in .claude/agents").waitFor();
    await box(page).getByRole("button", { name: "Close" }).first().click();
    mkdirSync(join(folder, ".claude", "agents"), { recursive: true });
    writeFileSync(join(folder, ".claude", "agents", "critic.md"), "---\nname: critic\ndescription: Looks for weak points.\ntools: Read, Task\npermissionMode: bypassPermissions\nmaxTurns: 9\n---\nName each weak point.\n");
    writeFileSync(join(folder, ".claude", "agents", "fixer.md"), "---\nname: fixer\ndescription: Mends a text.\ntools: Read, Edit, Bash\n---\nMend it.\n");
    writeFileSync(join(folder, ".claude", "agents", "broken.md"), "No lines at the top.");
    await press(page, "From Claude Code");
    await box(page).getByText("AMC could not read the lines at its top.").waitFor();
    await fits(page, box(page).getByRole("button", { name: "Save all 2", exact: true }));
    await box(page).getByRole("button", { name: "Change it first critic" }).click();
    await box(page).getByText("This helper wanted to work without asking. AMC leaves that out.").waitFor();
    await box(page).getByText("A helper in AMC sends out no helpers.").waitFor();
    expect(listHelperKinds(folder)).toEqual([]);
    await fits(page);
    await picture(page, "helper-claude-1440-dark");
    await box(page).getByRole("button", { name: "Save the helper" }).click();
    await line(page, "critic").getByText("Looks for weak points.").waitFor();
    expect(listHelperKinds(folder)).toMatchObject([{ name: "critic", tools: ["fs.read"], maxSteps: 9, permissionMode: null, body: "Name each weak point." }]);
    await press(page, "From Claude Code");
    await box(page).getByRole("button", { name: "Change it first fixer" }).click();
    await box(page).getByText("In a chat this helper only reads, unless you let the helpers of that chat do more. You find that under “Helpers may” in Pro.").waitFor();
    await box(page).getByRole("button", { name: "Save the helper" }).click();
    await line(page, "fixer").getByText("Mends a text.").waitFor();
    expect(listHelperKinds(folder).find(({ name }) => name === "fixer")).toMatchObject({ tools: ["fs.read", "fs.edit", "bash"] });
  }));

  test("another window changed it meanwhile: the box says so and nothing is overwritten", () => open(async ({ page, folder }) => {
    await press(page, "Add a ready one");
    await box(page).getByRole("button", { name: "Look at it look-around" }).click();
    await box(page).getByRole("button", { name: "Save the helper" }).click();
    await press(page, "Open look-around");
    const [now] = listHelperKinds(folder);
    planHelperKind(folder, { ...now!, body: "From the other window." }, now!.sha256).run();
    await box(page).getByRole("button", { name: "Save the helper" }).click();
    await box(page).getByRole("alert").getByText("It changed while you were reading. Open it again.").waitFor();
    expect(listHelperKinds(folder)[0]!.body).toBe("From the other window.");
  }));

  test("a folder that nobody trusts yet says what to do, and only an owner makes one", async () => {
    await open(async ({ page }) => { await page.getByRole("link", { name: "Look at this folder" }).waitFor(); }, { used: false });
    await open(async ({ page }) => {
      await page.getByText("An owner makes them for this folder.").waitFor();
      expect(await page.getByRole("button", { name: "New" }).count()).toBe(0);
    }, { roles: ["OPERATOR"] });
  });

  test.each([false, true])("save all the helpers after reading them and name one that stops (name taken %s)", taken => open(async ({ page, folder }) => {
    const source = join(folder, ".claude", "agents");
    mkdirSync(source, { recursive: true });
    for (const name of ["birds", "boats", "cars"]) {
      writeFileSync(join(source, name + ".md"), "---\nname: " + name + "\ndescription: Read a letter.\ntools: Read\n---\nWrite about " + name + ".\n");
    }
    await press(page, "From Claude Code");
    for (const name of ["birds", "boats", "cars"]) await box(page).getByText("Write about " + name + ".").waitFor();
    expect(listHelperKinds(folder)).toEqual([]);
    if (taken) {
      const own = claudeHelpers(folder, { claude: join(folder, "nobody", ".claude") }).find(one => one.kind?.name === "boats")!.kind!;
      planHelperKind(folder, { ...own, body: "Already here." }, null).run();
    }
    await box(page).getByRole("button", { name: "Save all 3" }).click();
    if (taken) {
      await box(page).getByText(/boats: There is a helper with this name already.*Added birds, cars/).waitFor();
    } else await box(page).waitFor({ state: "hidden" });
    expect(listHelperKinds(folder).map(({ name, body }) => [name, body]).sort()).toEqual([
      ["birds", "Write about birds."], ["boats", taken ? "Already here." : "Write about boats."], ["cars", "Write about cars."]
    ]);
  }));
});
