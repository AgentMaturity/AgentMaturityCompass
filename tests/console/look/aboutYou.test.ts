import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { clearAgentMarkersForTest } from "../../helpers/agentMarkers.js";
import { withStudio } from "../withStudio.js";
import { ABOUT_YOU_LIMITS } from "../../../src/you/aboutYouStore.js";
import { BUSY_MAC } from "./standIn.js";
import { failedReads, fits, mineBrowser } from "./mineBrowser.js";

test("About you starts in the new frame", () => {
  expect(readFileSync("src/console/pages/about-you.html", "utf8")).toContain("./assets/aboutYou.js");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
  failedReads("about-you");
  mineBrowser("Read the letter, edit, pause, see who gets it and forget", async ({ page, console: base, answers }) => {
    answers.chat.keys.saved.push("openai");
    let on = true, hiddenFrom: string[] = [], text = "Call me <b>.", enabled = true;
    await page.route("**/api/v1/about-you**", async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (path.endsWith("/used")) return route.fulfill({ json: { ok: true, data: { chats: [{ chat: "chat-001", kinds: ["name"], at: 15 }] } } });
      if (req.method() !== "GET") {
        const body = req.postDataJSON() as { text?: string; on?: boolean; hiddenFrom?: { is: string[]; was: string[] } };
        expect(req.headers()["x-amc-native-csrf"]).toBe("stand-in");
        if (req.method() === "DELETE") text = "";
        if (body.text) text = body.text;
        if (body.hiddenFrom) { expect(body.hiddenFrom.was).toEqual(hiddenFrom); hiddenFrom = body.hiddenFrom.is; }
        if (body.on !== undefined) { if (path.endsWith("line1")) enabled = body.on; else on = body.on; }
      }
      const lines = text ? [{ id: "line1", number: 7, kind: "name", text, on: enabled, from: "you", at: new Date().toISOString(), because: null, assistant: null }] : [];
      await route.fulfill({ json: { ok: true, data: { on, allowed: true, damaged: false, reason: null, lines, added: [],
        goesAlong: on && enabled && text ? { lines: 1, text: "Exact words\n" + text, characters: text.length } : null,
        order: [], work: {}, noticed: [], hiddenFrom, companies: [{ name: "OpenAI", ais: ["openai", "chatgpt"], gets: !hiddenFrom.length }],
        notice: true, limits: ABOUT_YOU_LIMITS } } });
    });
    await page.goto(base + "/about-you");
    await page.getByText("Call me <b>.", { exact: true }).waitFor();
    await fits(page);
    const company = page.getByRole("switch", { name: "OpenAI may read it" });
    await company.click();
    await expect.poll(() => company.getAttribute("aria-checked")).toBe("false");
    await page.getByText("See it as an AI gets it").click();
    await page.locator(".v-as button").click();
    await page.locator(".v-sheet h2").filter({ hasText: "Nothing goes along now." }).waitFor();
    await page.getByText("Turn it back").click();
    await company.click();
    await expect.poll(() => company.getAttribute("aria-checked")).toBe("true");
    await page.getByText("See it as an AI gets it").click();
    expect(await page.locator(".v-exact").textContent()).toBe("Exact words\nCall me <b>.");
    await page.getByText("Turn it back").click();
    await page.locator(".v-pen").click();
    await page.getByRole("textbox", { name: "Change this line" }).fill("Call me June.");
    await page.getByRole("textbox", { name: "Change this line" }).press("Enter");
    await page.getByText("Call me June.", { exact: true }).waitFor();
    await page.getByText("Pause", { exact: true }).click();
    await page.getByText("End the pause").click();
    await page.locator(".v-pen").click();
    await page.getByText("Delete it", { exact: true }).click();
    await page.getByText("Put it back").click();
    await page.locator(".v-pen").waitFor();
    await page.getByText("Delete everything", { exact: true }).click();
    await page.locator("dialog").getByText("Delete everything", { exact: true }).click();
    await page.getByText("Write the first line").waitFor();
  });
  test("Studio keeps the first answer", { timeout: BUSY_MAC }, () => { clearAgentMarkersForTest(); return withStudio(async (page, base) => {
    await page.goto(base + "/console/about-you");
    await page.locator("#v-name").fill("June");
    await page.locator("#v-name").press("Enter");
    await page.getByText("Call me June.", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("Call me June.", { exact: true }).waitFor();
  }); });
}
