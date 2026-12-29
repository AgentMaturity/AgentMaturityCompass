import { createHash, randomUUID } from "node:crypto";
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
      let data: unknown = { skills: [ready, card], notes: [], counts: "A skill that is new counts in the next chat." };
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
    await page.getByText("A skill that is new counts in the next chat.").waitFor();
    await page.getByRole("button", { name: "Read again" }).click();
    await page.getByText("This is how it is now.").waitFor();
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
  mineBrowser("Find skills by a word, a state and a place, and take several into use at once", async ({ page, console: base }) => {
    const card = (name: string, state: string, from: string, fitsTheList = false) => ({ state, name, from, about: `About ${name}.`, digest: createHash("sha256").update(name).digest("hex"), start: `/${name}`, files: 1, why: "Why.",
      acceptedBy: null, acceptedUser: null, acceptedAt: null, onlyWhenAsked: null, fitsTheList, fromList: false });
    const skills = [card("letters", "ready", "This project"), card("minutes", "waiting", "Claude Code's folder", true), card("plans", "waiting", "Claude Code's folder", true),
      card("wipes", "waiting", "This project"), card("old-one", "refused", "This project")];
    const byItself = { tool: "listed", onlyWhenAsked: false, told: 1, leftOut: [] }, sent: unknown[] = [];
    await page.route("**/api/v1/skills", route => route.fulfill({ json: { ok: true, data: { skills, notes: [], byItself } } }));
    const waiting = skills.filter(skill => skill.fitsTheList);
    for (const skill of waiting) {
      const text = `Write the ${skill.name}.`;
      const files = [{ path: "SKILL.md", text, kind: "text", bytes: text.length, found: "" }];
      await page.route(`**/api/v1/skills/${skill.name}?digest=${skill.digest}`, route => route.fulfill({ json: { ok: true, data: { skill, files } } }));
    }
    await page.route("**/api/v1/skills/decisions", async route => {
      const { password, ...decision } = route.request().postDataJSON() as { password: string; skills: object[]; shown: boolean };
      sent.push({ ...decision, password: password.length > 0 });
      const now = skills.map(one => one.name === "minutes" ? { ...one, state: "ready", fitsTheList: false, fromList: true } : one);
      await route.fulfill({ json: { ok: true, data: { skills: now, notes: [], byItself, accepted: ["minutes"], left: [{ name: "plans", why: "plans changed meanwhile, so AMC did not accept it. Open the list again." }] } } });
    });
    await page.goto(base + "/skills");
    const names = () => page.locator("#q-shown .q-row strong small").allInnerTexts();
    await page.locator("#q-find").fill("minutes abo");
    expect(await names()).toEqual(["/minutes"]);
    await page.locator("#q-find").fill("nothing like this");
    await page.getByText("No skill fits.").waitFor();
    await page.locator("#q-find").fill("");
    await page.locator("#q-from").selectOption("This project");
    expect((await names()).sort()).toEqual(["/letters", "/old-one", "/wipes"]);
    expect(await page.locator("[data-tick]").count()).toBe(0);
    await page.locator("#q-from").selectOption("");
    await page.getByRole("button", { name: "Waiting", exact: true }).click();
    await page.locator('[data-tick][data-name="plans"]').waitFor();
    expect(await names()).toEqual(["/minutes", "/plans", "/wipes"]);
    expect(await page.locator("[data-tick]").count()).toBe(2);
    await page.getByText("Open this one and read it.").waitFor();
    await page.getByRole("checkbox", { name: "Tick minutes" }).check();
    await page.getByRole("button", { name: "Read the one I ticked" }).waitFor();
    await page.getByRole("button", { name: "Tick all" }).click();
    await fits(page);
    await page.getByRole("button", { name: "Read the 2 I ticked" }).click();
    await page.getByRole("heading", { name: "Read these 2 skills" }).waitFor();
    await page.getByText("AMC found nothing odd in these texts, but it cannot see everything.").waitFor();
    expect(await page.locator(".q-texts pre").allInnerTexts()).toEqual(["Write the minutes.", "Write the plans."]);
    expect(sent).toEqual([]);
    await page.locator("#q-word").fill(randomUUID());
    await page.getByRole("button", { name: "Use these 2" }).click();
    await page.getByText("minutes is ready. plans changed meanwhile").waitFor();
    expect(sent).toEqual([{ skills: waiting.map(({ name, digest }) => ({ name, digest })), shown: true, password: true }]);
  });
  mineBrowser("Change a skill with a blank, and keep the words after a refusal", async ({ page, console: base }) => {
    const card = { state: "ready", name: "offer", from: "AMC's own folder", about: "Write an offer.", digest: "c".repeat(64), start: "/offer", hint: null, files: 2, why: "Ready.", acceptedBy: "asha", acceptedUser: null, acceptedAt: null };
    const sent: Record<string, unknown>[] = [];
    await page.route("**/users", route => route.fulfill({ json: { users: [{ username: "rosa.lind" }] } }));
    await page.route("**/api/v1/skills**", async route => {
      const request = route.request(), at = new URL(request.url()).pathname.split("/skills")[1];
      if (request.method() !== "POST") return route.fulfill({ json: { ok: true, data: at ? { skill: card, text: "", files: [], edit: { own: true, about: card.about, text: "Write to Rosa.", blanks: [], otherFiles: 1, numbered: false }, top: [{ name: "license", value: "MIT", does: "unknown" }] } : { skills: [card], notes: [] } } });
      const body = request.postDataJSON() as Record<string, unknown>;
      if (at === "/check") return route.fulfill({ json: { ok: true, data: { file: "FILE " + String(body.text), problem: null, preview: "Filled with " + String(body.typed) } } });
      expect(at).toBe("/offer/text");
      sent.push(body);
      if (sent.length === 1) return route.fulfill({ status: 409, json: { ok: false, code: "SKILL_CHANGED", error: "Its files changed. Open it again. Your words are still here." } });
      return route.fulfill({ json: { ok: true, data: { ...card, hint: "[customer]" } } });
    });
    await page.goto(base + "/skills?" + new URLSearchParams({ edit: "offer", digest: card.digest }).toString());
    expect(await page.locator("#q-0").inputValue()).toBe("Write to Rosa.");
    expect(await page.locator("#q-name").count()).toBe(0);
    await page.locator("#q-0").fill("Write to");
    await page.getByRole("button", { name: "Add a blank" }).click();
    await page.locator("#q-hole-name").fill("Customer");
    await page.getByRole("button", { name: "Add this blank" }).click();
    expect(await page.locator("#q-0").inputValue()).toBe("Write to $customer");
    await page.locator("#q-typed").fill("Rosa");
    await page.getByText("Filled with Rosa").waitFor();
    await fits(page);
    const save = async () => {
      await page.getByRole("button", { name: "Review and save" }).click();
      await page.locator("#q-word").fill(randomUUID());
      await page.locator("#q-word").press("Enter");
    };
    await save();
    await page.getByText("Your words are still here.").waitFor();
    await page.getByRole("button", { name: "Not now" }).click();
    expect(await page.locator("#q-0").inputValue()).toBe("Write to $customer");
    await save();
    await page.getByText("Saved.").waitFor();
    await page.unroute("**/api/v1/skills**");
    await page.route("**/api/v1/skills**", route => route.fulfill({ json: { ok: true, data: route.request().url().includes("/offer")
      ? { skill: { ...card, state: "waiting" }, text: "", files: [], edit: { own: true, about: "A", text: "B", blanks: [], otherFiles: 0, numbered: false }, top: [] } : { skills: [card], notes: [] } } }));
    await page.reload();
    await page.getByText("Read and accept it first.").waitFor();
    expect(sent.map(({ password: _password, ...rest }) => rest)).toEqual(Array(2).fill({ digest: card.digest, about: card.about, text: "Write to $customer", blanks: ["customer"] }));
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
  mineBrowser("Replace marked words and a name with blanks, then add one at the cursor", async ({ page, console: base }) => {
    const answer = "Dear Rosa,\n\nMeet on Friday.";
    await page.route("**/native-tasks/*/draft?*", route => route.fulfill({ json: { ok: true, data: {
      revision: 1, firstQuestion: "Letter", lastAnswer: answer, answerSha256: "b".repeat(64), skills: [], folder: null
    } } }));
    await page.route("**/users", route => route.fulfill({ json: { users: [{ username: "rosa.lind" }] } }));
    await page.goto(base + "/skills?new=1&chat=" + "a".repeat(64) + "&agent=default");
    const text = page.getByRole("textbox", { name: "The whole text" });
    expect(await text.inputValue()).toBe(answer);
    const blank = async (name: string) => {
      await page.locator("#q-hole-name").fill(name);
      await page.getByRole("button", { name: "Add this blank" }).click();
    };
    await text.focus();
    await text.evaluate((el, at) => (el as HTMLTextAreaElement).setSelectionRange(at, at + 6), answer.indexOf("Friday"));
    await page.getByRole("button", { name: "Add a blank" }).click();
    await blank("Day");
    expect(await text.inputValue()).toBe("Dear Rosa,\n\nMeet on $day.");
    await page.getByRole("button", { name: "Make it a blank" }).click();
    await blank("First name");
    expect(await text.inputValue()).toBe("Dear $first_name,\n\nMeet on $day.");
    await page.getByRole("button", { name: "Add a blank" }).click();
    await blank("Last name");
    expect(await text.inputValue()).toBe("Dear $first_name $last_name,\n\nMeet on $day.");
    await page.getByText("The exact file").click();
    expect(await page.locator("#q-file").textContent()).toContain('arguments: ["first_name","last_name","day"]');
  });
}

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
  mineBrowser("The password covers the skills in the reading box even when a tick changes behind it", async ({ page, console: base }) => {
    const skills = ["birds", "boats", "cars"].map(name => ({ name, state: "waiting", from: "This project", about: `About ${name}.`,
      digest: createHash("sha256").update(name).digest("hex"), start: null, files: 2, why: "Review it.", fitsTheList: true, fromList: false }));
    const list = { skills, notes: [], byItself: { tool: "listed", onlyWhenAsked: false, told: 0, leftOut: [] } };
    await page.route("**/api/v1/skills", route => route.fulfill({ json: { ok: true, data: list } }));
    await page.route("**/api/v1/skills/*?*", route => {
      const url = new URL(route.request().url()), skill = skills.find(one => url.pathname.endsWith("/" + one.name))!;
      expect(url.searchParams.get("digest")).toBe(skill.digest);
      const files = ["SKILL.md", "notes.md"].map(path => ({ path, text: `${skill.name} in ${path}`, found: "" }));
      return route.fulfill({ json: { ok: true, data: { skill, files } } });
    });
    const sent: unknown[] = [];
    await page.route("**/api/v1/skills/decisions", route => {
      const { skills: chosen, shown } = route.request().postDataJSON() as { skills: unknown; shown: boolean };
      sent.push({ chosen, shown });
      return route.fulfill({ json: { ok: true, data: { ...list, accepted: ["birds", "boats"], left: [] } } });
    });
    await page.goto(base + "/skills");
    for (const name of ["birds", "boats"]) await page.getByRole("checkbox", { name: "Tick " + name }).check();
    await page.getByRole("button", { name: "Read the 2 I ticked" }).click();
    for (const name of ["birds", "boats"]) for (const path of ["SKILL.md", "notes.md"]) await page.getByText(`${name} in ${path}`, { exact: true }).waitFor();
    await page.locator('[data-tick][data-name="cars"]').evaluate((tick: HTMLInputElement) => {
      tick.checked = true;
      tick.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.locator("#q-word").fill(randomUUID());
    await page.locator("#q-word").press("Enter");
    await page.getByText("2 skills are ready.").waitFor();
    expect(sent).toEqual([{ shown: true, chosen: skills.slice(0, 2).map(({ name, digest }) => ({ name, digest })) }]);
  });
}
