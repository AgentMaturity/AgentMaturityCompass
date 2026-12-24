import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC } from "./standIn.js";
import { failedReads, fits, mineBrowser } from "./mineBrowser.js";

test("the skill list, reading and editor share a page", () => {
  expect(readFileSync("src/console/pages/skills.html", "utf8")).toContain("./assets/skillsPage.js");
});
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
  failedReads("skills");
  mineBrowser("Review the exact skill before keeping it", async ({ page, console: base }) => {
    const chat = "a".repeat(64);
    await page.route("**/native-tasks/*/draft?*", route => route.fulfill({ json: { ok: true, data: {
      revision: 1, firstQuestion: "Weekly Notes", lastAnswer: "Pay $5.", answerSha256: "b".repeat(64), skills: [], folder: null
    } } }));
    await page.goto(base + "/skills?new=1&chat=" + chat + "&agent=default");
    const main = page.locator("#main");
    await main.getByText("The exact file").click();
    await main.locator("#q-0").fill("Pay $6.");
    expect(await main.locator("#q-file").textContent()).toContain("Pay \\$6.");
    await main.locator("[data-act=q-keep]").click();
    await page.getByRole("button", { name: "Keep and accept", exact: true }).waitFor();
  });
  mineBrowser("Read a particular copy, confirm and keep a new card", async ({ page, console: base }) => {
    const card = { state: "waiting", name: "team:note", from: "This project", about: "Make a note.", digest: "a".repeat(64),
      start: null, files: 2, why: "Read it first.", acceptedBy: null, acceptedUser: null, acceptedAt: null };
    const ready = { ...card, state: "ready", start: "/team:note", digest: "b".repeat(64), why: "Ready to use." };
    const body = "One\n<img>", requests: string[] = [];
    await page.route("**/users", route => route.fulfill({ json: { users: [{ username: "rosa.lind" }] } }));
    await page.route("**/api/v1/skills**", async route => {
      const req = route.request(), url = new URL(req.url());
      let data: unknown = { skills: [ready, card], notes: [] };
      if (req.method() === "POST") {
        const { digest, name, decision, text } = req.postDataJSON() as Record<string, string>;
        requests.push(decision ?? "keep");
        if (decision) expect(digest).toBe(card.digest);
        else expect([name, text]).toEqual(["weekly-notes", "Read the list."]);
        data = { ...ready, digest: card.digest, name: name ?? card.name, start: name ? "/" + name : ready.start };
      } else if (!url.pathname.endsWith("/skills")) {
        expect(url.searchParams.get("digest")).toBe(card.digest);
        data = { skill: card, place: "notes", text: body, found: "", limits: { closedTools: [], onlyAfterFiles: [], onlyWhenYouAsk: false, notInTheMenu: false },
          addresses: { web: [], mail: [], more: 0, before: "none", leftOut: [] },
          files: [{ path: "SKILL.md", text: body, kind: "text", bytes: 9, found: "" }, { path: "more", kind: "text", text: "Details", bytes: 7, found: "" }] };
      }
      await route.fulfill({ status: req.method() === "POST" && url.pathname.endsWith("/skills") ? 201 : 200, json: { ok: true, data } });
    });
    await page.goto(base + "/skills");
    await page.getByText("Read it now").waitFor();
    expect(await page.locator(".q-row").count()).toBe(2);
    await fits(page);
    await page.getByText("Read it now").click();
    await page.locator(".q-sign").waitFor();
    await fits(page);
    expect(await page.locator(".q-lines img").count()).toBe(0);
    await page.locator(".q-prog summary").click();
    await page.locator(".q-sign").evaluate(el => el.scrollIntoView({ block: "center" }));
    await page.locator("[data-act=q-yes]").click();
    if (!(await page.locator("#q-word").count())) await page.locator("[data-act=q-yes]").click();
    await page.locator("#q-word").fill(randomUUID());
    await page.locator("#q-word").press("Enter");
    await page.getByText("Copy /team:note").waitFor();
    await page.goto(base + "/skills?new=1");
    await page.locator("#q-name").fill("Weekly Notes");
    await page.locator("#q-about").fill("Write for Rosa");
    await page.getByText("Take it out").click();
    await page.locator("#q-about").fill("Write a note.");
    await page.locator("#q-0").fill("Read the list.");
    await fits(page);
    await page.locator("[data-act=q-keep]").click();
    await page.locator("#q-word").fill(randomUUID());
    await page.locator("#q-word").press("Enter");
    await page.getByText("Read the skill").waitFor();
    expect(requests).toEqual(["accept", "keep"]);
  });
  mineBrowser("Let the AI pick a skill, and take it back without a password", async ({ page, console: base }) => {
    const digest = "a".repeat(64), card = { state: "ready", name: "letters", from: "AMC's own folder", about: "About letters.", digest, start: "/letters", files: 1, why: "Ready.",
      acceptedBy: null, acceptedUser: null, acceptedAt: null, onlyWhenAsked: null as string | null };
    const byItself = { tool: "missing", onlyWhenAsked: false, told: 1, leftOut: [] as string[] }, sent: unknown[] = [];
    await page.route("**/api/v1/skills**", async route => {
      const request = route.request(), at = new URL(request.url()).pathname.split("/skills")[1];
      let data: unknown = { skills: [card], notes: [], byItself };
      if (request.method() === "POST") {
        const { password, ...body } = request.postDataJSON() as { password?: string; byItself: boolean };
        sent.push([at, body.byItself, password !== undefined]);
        if (at === "/by-itself") Object.assign(byItself, { tool: "listed", onlyWhenAsked: !body.byItself, leftOut: ["zeal"] });
        else { card.onlyWhenAsked = body.byItself ? null : "skill"; data = card; }
      } else if (at === "/letters") data = { skill: card, place: "letters", text: "One", found: "", limits: { closedTools: [], onlyAfterFiles: [], onlyWhenYouAsk: false, notInTheMenu: false }, addresses: null,
        files: [{ path: "SKILL.md", text: "One", kind: "text", bytes: 3, found: "" }] };
      await route.fulfill({ json: { ok: true, data } });
    });
    await page.goto(base + "/skills");
    await page.getByRole("button", { name: "Let it pick" }).click();
    await page.getByText("AMC adds one tool to the signed list").waitFor();
    await page.locator("#q-word").fill(randomUUID());
    await page.locator("#q-word").press("Enter");
    const all = page.getByRole("switch", { name: "Only when I ask", exact: true });
    await all.waitFor();
    await fits(page);
    expect(await all.getAttribute("aria-checked")).toBe("false");
    expect(await page.locator(".q-told").innerText()).toContain("left out: zeal");
    await all.click();
    await page.getByRole("switch", { name: "Only when I ask", exact: true, checked: true }).waitFor();
    await page.goto(base + "/skills?skill=letters&digest=" + digest);
    const one = page.getByRole("switch", { name: "Only when I ask for it" });
    await one.click();
    await page.getByText("An AI starts it only when you type its name. This counts at once.").waitFor();
    await fits(page);
    await one.click();
    await page.locator("#q-word").fill(randomUUID());
    await page.locator("#q-word").press("Enter");
    await page.getByText("Your AIs may pick it by themselves").waitFor();
    expect(sent).toEqual([["/by-itself", true, true], ["/by-itself", false, false], ["/letters/by-itself", false, false], ["/letters/by-itself", true, true]]);
  });
  test("Studio opens Skills and checks a new instruction before asking for the password", { timeout: BUSY_MAC }, () =>
    withStudio(async (page, base) => {
      await page.goto(base + "/console/skills");
      await page.locator(".q-say").getByText("Write one").click();
      await page.locator("#q-name").fill("Weekly");
      await page.locator("#q-about").fill("Summarise.");
      await page.locator("#q-0").fill("Read.");
      await page.locator("[data-act=q-keep]").click();
      await page.locator("#q-word").waitFor();
      await page.keyboard.press("Escape");
      await page.locator("#q-word").waitFor({ state: "hidden" });
    }));
}
