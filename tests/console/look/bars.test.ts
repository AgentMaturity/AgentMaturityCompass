import { existsSync } from "node:fs";
import type { Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fixture } from "./homeFixture.js";
import { PLACES, sections } from "../../../src/console/assets/look/places.js";
import { BUSY_MAC, picture, startBrowser, withLook, type Answers, type Look } from "./standIn.js";

/** What stands around every page of the new look: the bars, the two menus, Find, and the shared notices. */
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

test("every place and every page that Find knows has a file", () => {
  const pages = sections().flatMap(([, own]) => own);
  expect(pages.length).toBeGreaterThan(45);
  for (const { to } of [...PLACES, ...pages]) expect(existsSync(`src/console/pages/${to.slice(2).replace(/\.html$/, "")}.html`), to).toBe(true);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the frame around a page", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  type Colours = "dark" | "light";
  const open = (run: (look: Look) => Promise<void>, { viewport = WIDE, colorScheme = "dark" as Colours, ...first }: Partial<Answers> & { viewport?: typeof WIDE; colorScheme?: Colours } = {}) =>
    withLook(browser, async (look) => {
      await look.page.goto(`${look.console}/chat`);
      await look.page.locator("h1").waitFor({ state: "attached" });
      await run(look);
    }, { viewport, colorScheme }, first);
  const press = ({ page }: Look, name: string) => page.getByRole("button", { name, exact: true }).click();
  const root = ({ page }: Look) => page.evaluate(() => ({ ...document.documentElement.dataset }));
  /** Long enough for the short movements of a box. */
  const still = ({ page }: Look) => page.waitForTimeout(250);

  test("the picture of the person opens the look, the detail and the way out", async () => {
    for (const colorScheme of ["dark", "light"] as const) await open(async (look) => {
      await press(look, "You and your settings");
      const menu = look.page.getByRole("dialog", { name: "You" });
      expect((await menu.innerText()).split("\n").map((line) => line.trim()).filter(Boolean)).toEqual(["O", "owner", "Owner", "Look", "Light", "Dark", "Auto",
        "Detail", "Simple", "Pro", "Your profile", "About you", "What leaves this computer", "Skills", "Bring your things", "People and roles", "House rules", "Folders", "Settings", "All tools", "Help", "I am showing my screen", "Covers your names for an hour", "Stop every agent", "Lock AMC", "Sign out"]);
      await still(look);
      await picture(look.page, `person-1440-${colorScheme}`);
      const [box, face] = [(await menu.boundingBox())!, (await look.page.locator(".me").boundingBox())!];
      expect(box.y).toBeGreaterThanOrEqual(face.y + face.height); // it does not cover what opened it
      const { width, height } = (await menu.locator(".face").boundingBox())!;
      expect([width, height]).toEqual([40, 40]); // round, whatever the length of the name
      expect(look.trouble).toEqual([]);
    }, { colorScheme });
  });

  test("a menu that the mouse opened shows no ring, which would look like a choice, and one that a key opened does", () => open(async (look) => {
    const focused = () => look.page.evaluate(() => {
      const now = document.activeElement!;
      const { outlineStyle, outlineColor } = getComputedStyle(now);
      return { on: now.className || now.textContent, ring: outlineStyle !== "none" && outlineColor !== "rgba(0, 0, 0, 0)" };
    });
    await press(look, "You and your settings");
    expect(await focused()).toEqual({ on: "Light", ring: false });
    await look.page.mouse.click(20, 500); // beside the menu
    await expect.poll(focused).toEqual({ on: "me", ring: false });
    await look.page.keyboard.press("Enter");
    await expect.poll(focused).toEqual({ on: "Light", ring: true });
  }));

  test("a look holds for this browser from the first paint on, and Auto follows the system again", () => open(async (look) => {
    await press(look, "You and your settings");
    await press(look, "Light");
    expect(await look.page.getByRole("button", { name: "Light", exact: true }).getAttribute("aria-pressed")).toBe("true");
    expect((await root(look)).theme).toBe("light");
    const land = () => look.page.evaluate(() => { const land = document.querySelector<HTMLCanvasElement>(".field")!; return land.toDataURL().length; });
    const lightLand = await land();
    await look.page.reload({ waitUntil: "commit" });
    await look.page.waitForFunction(() => document.body);
    expect((await root(look)).theme).toBe("light"); // set by pageTransition.js, before the page is drawn
    await press(look, "You and your settings");
    await press(look, "Auto");
    expect(await root(look)).toMatchObject({ theme: "dark", themeAuto: "" });
    expect(await land()).not.toBe(lightLand);
    expect(await look.page.evaluate(() => localStorage.getItem("amc-theme"))).not.toBe("light");
    // The system changes while the page is open.
    const darkLand = await land();
    await look.page.emulateMedia({ colorScheme: "light" });
    await expect.poll(land).not.toBe(darkLand);
  }));

  test("the detail switch shows and hides the parts for experts, and holds over a reload", () => open(async (look) => {
    await press(look, "You and your settings");
    await press(look, "Pro");
    expect(await look.page.locator(".cmd.pro").isVisible()).toBe(true);
    await look.page.reload();
    await look.page.locator(".cmd.pro").waitFor();
    await press(look, "You and your settings");
    await press(look, "Simple");
    expect(await look.page.locator(".cmd.pro").isVisible()).toBe(false);
  }));

  test("only an owner sees the way to stop every agent", async () => {
    await open(async (look) => {
      await press(look, "You and your settings");
      expect(await look.page.getByRole("link", { name: /Stop every agent/ }).getAttribute("href")).toBe("./stop-all");
    });
    await open(async (look) => {
      await press(look, "You and your settings");
      expect(await look.page.getByRole("dialog").locator(".menu-who small").innerText()).toBe("Auditor, Viewer");
      expect(await look.page.getByRole("link", { name: /Stop every agent/ }).count()).toBe(0);
    }, { me: { userId: "u2", username: "mina", roles: ["AUDITOR", "VIEWER"] } });
  });

  test("Sign out ends the session on the server and opens the page for signing in", () => open(async (look) => {
    const sent: string[] = [];
    look.page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== "POST" || path === "/auth/here") return;
      sent.push(path);
      if (path === "/auth/logout") look.answers.me = null;
    });
    await press(look, "You and your settings");
    await press(look, "Sign out");
    await look.page.waitForURL(/\/console\/login$/, { waitUntil: "commit" });
    expect(sent).toEqual(["/auth/logout"]);
  }));

  test("Find opens with a press and with the keys, finds a page by its plain words, and Enter opens it", () => open(async (look) => {
    const box = look.page.getByRole("dialog", { name: "Find" });
    const field = look.page.getByRole("combobox", { name: "Find", exact: true });
    await look.page.locator(".find").click();
    await still(look);
    await picture(look.page, "find-1440-dark");
    await look.page.keyboard.press("Escape");
    await box.waitFor({ state: "hidden" });
    await expect.poll(() => look.page.evaluate(() => document.activeElement?.className)).toBe("find");
    await look.page.keyboard.press("Control+k");
    await look.page.keyboard.type("who can sign");
    expect(await box.getByRole("option").first().innerText()).toBe("People and roles\nWho can sign in, and their roles.");
    await field.fill("cost");
    expect(await box.getByRole("option").filter({ hasText: "What your chats cost this month" }).getAttribute("href")).toBe("./home#cost");
    await field.fill("nomatchword");
    const options = box.getByRole("option");
    expect(await options.count()).toBe(1);
    expect(await options.innerText()).toContain("Look for “nomatchword” in all your chats");
    await field.fill("Ω");
    expect(await options.count()).toBe(0);
    expect(await box.innerText()).toContain("Nothing in AMC has the words “Ω”. Try one word.");
    await field.fill("a");
    await expect.poll(() => options.count()).toBe(11); // Eight matches and three industry examples.
    const marked = async () => [await box.locator("[aria-selected=true]").getAttribute("id"), await field.getAttribute("aria-activedescendant")];
    const [first] = await marked();
    await look.page.keyboard.press("ArrowDown");
    const [second, active] = await marked();
    expect(second).not.toBe(first);
    expect(active).toBe(second);
    await look.page.keyboard.press("ArrowUp");
    await look.page.keyboard.press("ArrowUp");
    expect((await marked())[0]).toBe(await options.last().getAttribute("id"));
    await field.fill("appr");
    await still(look);
    await picture(look.page, "find-typed-1440-dark");
    await look.page.keyboard.press("Enter");
    await look.page.waitForURL(/\/console\/approvals$/, { waitUntil: "commit" });
  }));

  test("All tools shows every page by section", () => open(async (look) => {
    await press(look, "You and your settings");
    await look.page.getByRole("link", { name: "All tools" }).click();
    await look.page.waitForURL(/\/console\/toolbox$/);
    await look.page.locator("#yFind").waitFor();
    expect(await look.page.locator(".y-all tbody tr").count()).toBe(sections().flatMap(([, own]) => own).length);
    expect(await look.page.getByRole("group", { name: "Parts" }).getByRole("button").count()).toBeGreaterThan(1);
    await still(look);
    await picture(look.page, "tools-1440-light");
  }, { colorScheme: "light" }));

  test("a phone has four places in the bar below, and the others behind More", () => open(async (look) => {
    const bar = look.page.locator(".tabs");
    await expect.poll(async () => (await bar.innerText()).split("\n").filter(Boolean)).toEqual(["Home", "Chat", "Agents", "Approvals", "3", "More"]);
    expect(await look.page.locator(".nav").isVisible()).toBe(false);
    await press(look, "More");
    await look.page.mouse.move(200, 5);
    const sheet = look.page.getByRole("dialog", { name: "More places" });
    expect((await sheet.innerText()).split("\n").filter(Boolean)).toEqual(["Evidence", "What AMC recorded", "Connections", "The tools that work with AMC", "All tools", "Stop every agent"]);
    await still(look);
    await picture(look.page, "more-390-dark");
    const box = (await sheet.boundingBox())!;
    expect([box.x, Math.round(box.y + box.height)]).toEqual([10, 834]);
    await look.page.mouse.click(200, 60);
    await sheet.waitFor({ state: "hidden" });
    await press(look, "You and your settings");
    await still(look);
    await picture(look.page, "person-390-dark");
  }, { viewport: PHONE, waiting: 3 }));

  test("the number beside Approvals is what really waits, and only for people who may see it", async () => {
    const label = (look: Look) => look.page.locator('.nav [data-place="approvals"]');
    await open(async (look) => {
      await expect.poll(() => label(look).getAttribute("aria-label")).toBe("Approvals, 3 waiting");
      expect(await label(look).innerText()).toMatch(/^Approvals\s*3\s*$/);
    }, { waiting: 3 });
    await open(async (look) => { await expect.poll(() => label(look).getAttribute("aria-label")).toBe("Approvals, 50+ waiting"); }, { waiting: 60 });
    for (const other of [{ waiting: 0 }, { waiting: 3, me: { userId: "u3", username: "vik", roles: ["VIEWER"] } }]) {
      await open(async (look) => { await still(look); expect(await label(look).textContent()).toBe("Approvals"); }, other);
    }
  });

  test("without a person who is signed in the page says so and leads back here", async () => {
    for (const [viewport, name] of [[WIDE, "signed-out-1440-dark"], [PHONE, "signed-out-390-dark"]] as const) await open(async (look) => {
      await look.page.getByText("You are signed out.").waitFor();
      await still(look);
      await picture(look.page, name);
      expect(await look.page.locator("main a").getAttribute("href")).toBe("./login?next=chat");
      expect(await look.page.locator("textarea").count()).toBe(0);
      await press(look, "You and your settings");
      expect(await look.page.getByRole("dialog").innerText()).toMatch(/^You are not signed in/);
      expect(await look.page.getByRole("link", { name: "Sign in", exact: true }).last().getAttribute("href")).toBe("./login");
    }, { me: null, viewport });
  });

  test("the example has no sign-in: its menu leads to an own AMC", () => open(async (look) => {
    await still(look);
    await press(look, "You and your settings");
    const menu = look.page.getByRole("dialog");
    expect(await menu.innerText()).not.toMatch(/Sign (in|out)/);
    await menu.getByRole("button", { name: "Use AMC for real" }).click();
    expect(await look.page.getByRole("dialog").locator("code").innerText()).toBe("amc");
  }, { me: { userId: "local-demo", username: "demo", roles: ["VIEWER"] } }));

  test("an AMC that does not run, and one request without an answer, are told apart, and said once", async () => {
    const card = (look: Look) => look.page.getByRole("heading", { name: "This page could not be opened." });
    await open(async (look) => {
      await look.page.getByText("AMC is not running.").waitFor();
      expect(await card(look).isVisible()).toBe(false);
      await still(look);
      await picture(look.page, "not-running-1440-dark");
    }, { instead: (path) => (["/auth/me", "/healthz"].includes(path) ? "gone" : false) });
    await open(async (look) => {
      await look.page.getByText("One request got no answer.").waitFor();
      await still(look);
      await picture(look.page, "no-answer-1440-light");
      expect(await card(look).isVisible()).toBe(false);
      await press(look, "Close");
      expect(await look.page.getByText("One request got no answer.").count()).toBe(0);
      expect(await card(look).isVisible()).toBe(true); // now the page itself says what is wrong
      await still(look);
      await picture(look.page, "not-opened-1440-light");
      look.answers.instead = undefined;
      await press(look, "Try again");
      await look.page.getByRole("heading", { name: "What do you need?" }).waitFor();
    }, { colorScheme: "light", instead: (path) => (path === "/auth/me" ? "gone" : false) });
  });

  test("in a workspace with a name the bar says which one, and every link stays in it", () => withLook(browser, async ({ page, console: at, trouble }) => {
    const inside = `${new URL(at).origin}/w/north%20clinic/console`;
    await page.goto(`${inside}/chat`);
    await page.getByRole("heading", { name: "What do you need?" }).waitFor();
    expect(await page.locator(".space").innerText()).toBe("north clinic");
    const links = await page.locator("a[href]:not(.skip)").evaluateAll((all) => all.map((link) => (link as HTMLAnchorElement).href));
    expect(links.length).toBeGreaterThan(6);
    for (const link of links) expect(link.startsWith(`${inside}/`), link).toBe(true);
    expect(trouble).toEqual([]);
  }));

  const visitor = { userId: "this-computer", username: "local", roles: ["OPERATOR"], thisComputer: true, account: false };
  for (const viaHome of [true, false]) test("a visitor opens the four steps " + (viaHome ? "on Home" : "from Help"), () =>
    open(async look => {
      const { page } = look;
      if (viaHome) await page.goto(look.console + "/home?guide=1");
      else {
        await press(look, "You and your settings");
        await page.getByRole("dialog").getByText("Help", { exact: true }).click();
        await page.getByRole("button", { name: /^How AMC works/ }).click();
      }
      const guide = page.getByRole("dialog", { name: "How AMC works" });
      await guide.waitFor();
      expect(await guide.locator("ol li").count()).toBe(4);
      await guide.getByText("Words in AMC").click();
      const words = page.getByRole("dialog", { name: "Words in AMC" });
      await words.waitFor();
      const { SURFACES } = await import("../../../src/console/assets/chat/surfaces/words.js");
      expect(await words.locator("ul").first().locator("strong").allTextContents()).toEqual(SURFACES.map(s => s.name + "."));
      expect(await words.getByText("Vault.", { exact: true }).count()).toBe(1);
    }, { me: visitor }));

  for (const account of [true, false]) test("Find offers monthly costs according to account access " + account, () =>
    open(async ({ page }) => {
      await page.locator("#c-in").waitFor();
      await page.keyboard.press("Control+k");
      await page.locator("#find-in").fill("how much does it cost");
      expect(await page.locator('#found a[href="./home#cost"]').count()).toBe(account ? 1 : 0);
    }, account ? {} : { me: visitor }));

  for (const folder of ["Clinic", "AMC"]) test("the top bar names the working folder " + folder, () =>
    open(async ({ page }) => {
      await page.locator("#c-in").waitFor();
      expect(await page.locator(".space").textContent()).toBe(folder === "Clinic" ? "Clinic" : "");
    }, { me: { ...visitor, folder } }));

  test("Find puts the matching page and chats before an industry example", () =>
    open(async ({ page }) => {
      await page.locator("#c-in").waitFor();
      await page.keyboard.press("Control+k");
      await page.locator("#find-in").fill("cost");
      await page.locator("#hit-industry-farm-to-fork").waitFor();
      const hits = page.locator("#found [role=option]");
      expect(await hits.first().getAttribute("href")).toBe("./home#cost");
      expect(await hits.last().getAttribute("id")).toBe("hit-industry-farm-to-fork");
      expect(await hits.nth(-2).getAttribute("id")).toBe("hit-said");
    }, { files: { "/console/assets/a4Examples.js": { type: "text/javascript", text:
      'export const examples = [{ id: "farm-to-fork", name: "Cost", task: "Compare costs" }];' } } }));

  test("Find opens this month's costs on the welcome page", () => withLook(browser, async ({ page, console: base }) => {
    await page.goto(base + "/home");
    await page.getByRole("heading", { name: "What do you need?" }).waitFor();
    await page.locator("#homeBuildTile").waitFor();
    expect(await page.locator("#cost").isVisible()).toBe(false);
    await page.keyboard.press("Control+k");
    await page.locator("#find-in").fill("what did I spend");
    await page.locator('#found a[href="./home#cost"]').click();
    await page.locator("#cost").getByText("Nothing asked yet this month.").waitFor();
    expect(await page.locator("#cost").count()).toBe(1);
    await page.reload();
    await page.locator("#homeBuildTile").waitFor();
    const total = page.locator("#cost").getByText("Nothing asked yet this month.");
    await total.waitFor();
    const before = await total.elementHandle();
    await page.evaluate(() => window.dispatchEvent(new Event("amc-requests-changed")));
    await before.waitForElementState("hidden");
    await total.waitFor();
  }, { viewport: WIDE }, { instead: fixture().answer }));
});
