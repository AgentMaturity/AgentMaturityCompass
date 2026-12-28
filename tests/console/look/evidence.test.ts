import { readFileSync } from "node:fs";
import { AxeBuilder } from "@axe-core/playwright";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CHAIN, DAY, detailOf, fake, record, speakFor, type Fake } from "./evidenceData.js";
import { BUSY_MAC, picture, startBrowser, withLook, type Answers, type Look } from "./standIn.js";

/** How far the page can move to the side. */
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** What a check for people with a screen reader or weak eyes finds. */
const barriers = async (page: Page) => (await new AxeBuilder({ page }).analyze()).violations
  .filter(({ id, impact }) => ["serious", "critical"].includes(impact ?? "") || /^(landmark-|heading-order)/.test(id))
  .map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target.join(" ")).join(", ")}`);

test("the page asks for the four sheets of the frame before its own", () => {
  const sheets = [...readFileSync("src/console/pages/evidence.html", "utf8").matchAll(/look\/(?:parts\/)?(\w+)\.css/g)].map(([, name]) => name);
  expect(sheets).toEqual(["tokens", "base", "frame", "boxes", "facts", "seal", "evidence", "record"]);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Evidence", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  const open = (data: Fake, run: (look: Look) => Promise<void>, options: Parameters<typeof withLook>[2] = {}, answers: Partial<Answers> = {}, search = "") =>
    withLook(browser, async (look) => {
      await speakFor(look.page, data);
      await look.page.goto(`${look.console}/evidence${search}`);
      await look.page.locator(".e-top, .e-open, .e-missing").waitFor();
      await run(look);
    }, options, answers);

  for (const colorScheme of ["dark", "light"] as const) {
    test(`shows the case files, what matters today and how strong it is: ${colorScheme}`, () => open(fake(), async ({ page, trouble }) => {
      await page.getByRole("heading", { level: 1, name: "AMC wrote down what it saw." }).waitFor();
      await page.getByRole("link", { name: /Claims helper Sealed on/ }).waitFor();
      expect(await page.locator(".btn.go").allTextContents()).toEqual([expect.stringContaining("Make a case file")]);
      expect(await page.locator(".e-folder").count()).toBe(4);
      expect(await page.locator(".e-row").count()).toBe(DAY.filter(({ front }) => front).length);
      expect(await sideways(page)).toBe(0);
      await page.waitForTimeout(500);
      await picture(page, `evidence-${colorScheme}-1440x900`);
      await page.evaluate(() => scrollTo(0, 560));
      await page.waitForTimeout(300);
      await picture(page, `evidence-${colorScheme}-1440x900-records`);
      expect(await barriers(page)).toEqual([]);
      expect(trouble).toEqual([]);
    }, { colorScheme }));

    test(`shows one record as an open folder: ${colorScheme}`, () => open(fake(), async ({ page, trouble }) => {
      await page.getByRole("heading", { level: 1, name: /Maya Chen said no/ }).waitFor();
      await page.waitForTimeout(500);
      await picture(page, `record-${colorScheme}-1440x900`);
      expect(await sideways(page)).toBe(0);
      expect(await barriers(page)).toEqual([]);
      expect(trouble).toEqual([]);
    }, { colorScheme }, {}, "?record=ev_0"));
  }

  const EVIL = "<img src=x onerror=alert(1)>";
  const asPro = (page: Page) => page.addInitScript(() => localStorage.setItem("amc-depth", "pro"));
  const spoken = (page: Page) => page.locator("#live");

  test("filters and searches the records of today, says the number, and goes back to all of them", () => {
    const data = fake();
    return open(data, async ({ page, trouble }) => {
      await page.getByRole("button", { name: "Decisions" }).click();
      await expect.poll(() => page.locator(".e-row").count()).toBe(1);
      await expect.poll(() => spoken(page).textContent()).toMatch(/^1 record/);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Decisions");
      await page.getByLabel("Search the records").pressSequentially("nobody", { delay: 20 });
      await page.getByText("No record from today fits.").waitFor();
      expect(data.asked.filter((at) => at.includes("&q=")).length).toBeLessThan(3);
      expect(data.asked.at(-1)).toMatch(/kind=decision.*q=nobody/);
      await page.getByRole("button", { name: "Show all of today" }).click();
      await expect.poll(() => page.locator(".e-row").count()).toBe(DAY.length);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("e-q");
      expect(trouble).toEqual([]);
    });
  });

  test("goes back page by page, first through today and then to older days", () => {
    const old = Array.from({ length: 120 }, (_, at) => record(at + 1500));
    return open(fake({ records: [...DAY, ...old] }), async ({ page }) => {
      await page.getByRole("button", { name: "All records of today" }).click();
      await expect.poll(() => page.locator(".e-row").count()).toBe(6);
      for (const many of [56, 106, 126]) {
        await page.getByRole("button", { name: "Show older records" }).click();
        await expect.poll(() => page.locator(".e-row").count()).toBe(many);
      }
      await page.getByText("These are all of them.").waitFor();
      expect(await page.evaluate(() => document.activeElement?.getAttribute("href"))).toBe("./evidence?record=ev_1600");
      expect(await sideways(page)).toBe(0);
    });
  });

  test("older records with important ones among them never hide the others", () => {
    const quiet = DAY.map((item) => ({ ...item, front: false }));
    const old = [record(1500, { front: true }), record(1501), record(1502)];
    return open(fake({ records: [...quiet, ...old] }), async ({ page }) => {
      await page.getByRole("heading", { name: "What AMC recorded today" }).waitFor();
      await page.getByRole("button", { name: "Show older records" }).click();
      await expect.poll(() => page.locator(".e-row").count()).toBe(9);
      expect(await page.locator("#e-head").textContent()).toBe("What AMC recorded");
    });
  });

  test("an answer for older records that comes after a new search is dropped", () => {
    const data = fake({ records: [...DAY, record(1500), record(1501)] });
    return open(data, async ({ page }) => {
      await page.getByRole("button", { name: "All records of today" }).click();
      let letGo = () => {};
      const held = new Promise<void>((done) => { letGo = done; });
      await page.route(/\/evidence\/records\?.*until=/, async (route) => { await held; await route.fallback(); });
      await page.getByRole("button", { name: "Show older records" }).click();
      await page.getByRole("button", { name: "Decisions" }).click();
      await expect.poll(() => page.locator(".e-row").count()).toBe(1);
      letGo();
      await page.waitForTimeout(400);
      expect(await page.locator(".e-row").count()).toBe(1);
    });
  });

  test("after a long pause with many new records the list begins anew, and has no hole", () => {
    const data = fake({ records: DAY.map((item) => ({ ...item, front: false })) });
    return withLook(browser, async ({ page, console: at }) => {
      await page.clock.install();
      await speakFor(page, data);
      await page.goto(`${at}/evidence`);
      await expect.poll(() => page.locator(".e-row").count()).toBe(6);
      data.records = [...Array.from({ length: 60 }, (_, no) => record(no, { id: `new_${no}`, at: DAY[0]!.at + 60_000 - no * 100 })), ...data.records];
      await page.clock.fastForward(31_000);
      await expect.poll(() => page.locator(".e-row").count()).toBe(50);
      await page.getByRole("button", { name: "Show more of today" }).click();
      await expect.poll(() => page.locator(".e-row").count()).toBe(66);
    });
  });

  test("a list open over midnight is no longer called today", () => withLook(browser, async ({ page, console: at }) => {
    await page.clock.install({ time: new Date().setHours(23, 30, 0, 0) });
    await speakFor(page, fake({ records: DAY.map((item) => ({ ...item, front: false })) }));
    await page.goto(`${at}/evidence`);
    await page.getByRole("heading", { name: "What AMC recorded today" }).waitFor();
    await page.clock.fastForward(3_600_000);
    await expect.poll(() => page.locator("#e-head").textContent()).toBe("What AMC recorded");
  }));

  test("a search that fails takes the old list away, says so, and can be tried again", () => {
    const data = fake();
    return open(data, async ({ page }) => {
      data.instead = (path) => (path === "/api/v1/evidence/records" ? { status: 500, body: { ok: false, error: "/secret/path" } } : undefined);
      await page.getByRole("button", { name: "Decisions" }).click();
      await page.getByRole("alert").getByText("AMC could not load these records.").waitFor();
      expect(await page.locator(".e-row").count()).toBe(0);
      data.instead = undefined;
      await page.locator("#e-list").getByRole("button", { name: "Try again" }).click();
      await expect.poll(() => page.locator(".e-row").count()).toBe(1);
    });
  });

  test("on the first day it leads to the example, and the empty drawer says why it is empty", () => open(
    fake({ records: [], total: 0, firstAt: null, files: [], chain: null }), async ({ page, trouble }) => {
      await page.getByRole("heading", { level: 1, name: "Nothing is recorded yet." }).waitFor();
      await page.getByText("No case file yet.").waitFor();
      await page.getByText("Nothing was recorded today.").waitFor();
      await page.getByText("AMC has not checked the chain yet.").waitFor();
      expect(await page.locator(".btn.go").allTextContents()).toEqual(["Go on with the example"]);
      await page.waitForTimeout(400);
      await picture(page, "evidence-first-day");
      expect(trouble).toEqual([]);
    }));

  test("a person who may only look is not offered what the server would refuse", () => open(fake(), async ({ page }) => {
    await page.getByText("An owner can make a case file.").waitFor();
    expect(await page.getByRole("link", { name: "Make a case file" }).count()).toBe(0);
    await page.getByRole("link", { name: "Check a file" }).waitFor();
  }, {}, { me: { userId: "v", username: "vera", roles: ["VIEWER"] } }));

  test("case files that do not load say so, and a second try brings them", () => {
    const data = fake();
    data.instead = (path) => (path === "/audit/binders" ? { status: 500, body: { error: "/secret/path" } } : undefined);
    return open(data, async ({ page }) => {
      await page.getByText("AMC could not load the case files.").waitFor();
      expect(await page.locator("main").textContent()).not.toContain("secret");
      expect(await page.locator(".e-row").count()).toBeGreaterThan(0);
      data.instead = undefined;
      await page.getByRole("button", { name: "Try again" }).click();
      await page.getByRole("link", { name: /Billing helper Sealed on/ }).first().waitFor();
    });
  });

  test("a broken chain shows the broken seal and leads to the first record that does not fit", () => open(
    fake({ elsewhere: true, chain: { ...CHAIN, ok: false, problem: { recordId: "ev_9", words: "Someone changed a record." } } }), async ({ page }) => {
      await page.getByRole("img", { name: "Broken seal" }).waitFor();
      await page.getByText("Someone changed a record.").waitFor();
      expect(await page.getByRole("link", { name: "Open the first record that does not fit" }).getAttribute("href")).toBe("./evidence?record=ev_9");
      await page.getByText("This list does not show all chats.").waitFor();
    }));

  test("the list stays when AMC stops answering, and says how old it is", () => {
    const data = fake();
    return withLook(browser, async ({ page, console: at }) => {
      await page.clock.install();
      await speakFor(page, data);
      await page.goto(`${at}/evidence`);
      await page.getByRole("link", { name: /Claims helper Sealed on/ }).waitFor();
      data.instead = () => "gone";
      await page.clock.fastForward(31_000);
      await page.getByText(/^This is from \d/).waitFor();
      expect(await page.locator(".e-row").count()).toBe(4);
    });
  });

  test("names from outside stay words, and long ones stay inside the page", () => {
    const names = [EVIL, "W".repeat(1000), "\u05e9\u05dc\u05d5\u05dd \u202e abc", "\ud83e\udd16 helper"];
    const records = names.map((agentName, at) => record(at, { agentName, sentence: `${agentName} asked.`, front: true }));
    return open(fake({ records, files: names.map((scopeId, at) => ({ file: "", scopeType: "AGENT", scopeId, binderId: `binder_${at}`, generatedTs: Date.now(), sha256: "" })) }), async ({ page }) => {
      await page.getByText("Sealed today").first().waitFor();
      expect(await page.locator("main img").count()).toBe(0);
      expect(await sideways(page)).toBe(0);
      await page.waitForTimeout(300);
      await picture(page, "evidence-long-names");
    });
  });

  for (const [width, height] of [[1366, 768], [1024, 768], [1920, 1080], [720, 450]] as const) {
    test(`everything can be read and pressed in a window of ${width} px`, () => open(fake(), async ({ page }) => {
      await page.getByRole("link", { name: /Claims helper Sealed on/ }).waitFor();
      expect(await sideways(page)).toBe(0);
      const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("main :is(a, button, input, select, summary)")]
        .filter((element) => element.getClientRects().length && Math.min(element.offsetHeight || 99, element.offsetWidth || 99) < 44)
        .filter((element) => element.id !== "e-q").map((element) => element.outerHTML.slice(0, 90)));
      expect(small).toEqual([]);
      await page.waitForTimeout(400);
      await picture(page, `evidence-${width}`);
      await page.goto(`${page.url()}?record=ev_0`);
      await page.getByRole("button", { name: "Check it again" }).waitFor();
      expect(await sideways(page)).toBe(0);
      await page.waitForTimeout(400);
      await picture(page, `record-${width}`);
    }, { viewport: { width, height } }));
  }

  test("Pro shows fingerprints, saves the records of an agent, and opens the closer lists one by one", () => {
    const data = fake();
    data.instead = (path) => {
      if (path === "/api/v1/evidence/export") return { status: 200, body: { ok: true, data: "[]" } };
      if (path === "/api/v1/evidence/episodes") return { status: 200, body: { ok: true, data: { episodes: [{ episodeId: EVIL, runId: "run_1", source: "live", createdAt: "2026-12-20T10:00:00Z" }] } } };
      return path === "/api/v1/evidence/decisions" ? { status: 403, body: { ok: false, error: "nope" } } : undefined;
    };
    return withLook(browser, async ({ page, console: at }) => {
      await asPro(page);
      await speakFor(page, data);
      await page.goto(`${at}/evidence?agent=claims`);
      await page.getByRole("heading", { name: "What AMC recorded about Claims helper" }).waitFor();
      expect(await page.locator(".e-print").first().textContent()).toMatch(/^[0-9a-f]{16}$/);
      expect(await page.getByRole("combobox", { name: "Agent" }).inputValue()).toBe("claims");
      const file = page.waitForEvent("download");
      await page.getByRole("button", { name: "Save its records as JSON" }).click();
      expect((await file).suggestedFilename()).toBe("evidence-claims.json");
      expect(data.asked.some((path) => path.includes("/evidence/episodes"))).toBe(false);
      expect(await page.getByRole("link", { name: "Search the traces of this agent" }).getAttribute("href")).toMatch(/\/trace-investigation\?agent=claims$/);
      expect(await page.getByRole("link", { name: "Records you were asked to judge" }).getAttribute("href")).toMatch(/\/trace-reviews$/);
      await page.getByText("Episodes", { exact: true }).click();
      await page.getByRole("rowheader", { name: EVIL }).waitFor();
      expect(await page.locator("main img").count()).toBe(0);
      await page.locator("#g-decisions summary").click();
      await page.locator("#g-decisions [role=alert]").waitFor();
      expect(await sideways(page)).toBe(0);
      await page.locator(".e-closer").scrollIntoViewIfNeeded();
      await picture(page, "evidence-pro");
      expect(await barriers(page)).toEqual([]);
      await page.goto(`${at}/evidence?record=ev_0`);
      await page.getByRole("button", { name: "Copy: This record" }).waitFor();
      expect(await sideways(page)).toBe(0);
      await page.locator(".e-pro").scrollIntoViewIfNeeded();
      await picture(page, "record-pro");
    });
  });

  describe("one record", () => {
    test("is checked again on a press, and says what fits", () => open(fake(), async ({ page, trouble }) => {
      await page.getByRole("button", { name: "Check it again" }).click();
      const answer = page.locator("[data-result]");
      await answer.waitFor();
      expect(await answer.textContent()).toMatch(/fits/i);
      expect(await page.getByRole("button", { name: "Check it once more" }).evaluate((element) => element === document.activeElement)).toBe(true);
      await page.waitForTimeout(500);
      await picture(page, "record-checked");
      expect(trouble).toEqual([]);
    }, {}, {}, "?record=ev_0"));

    test("has a whole seal only after a check of AMC, and one that does not fit says so without a press", async () => {
      const data = fake();
      let given: ReturnType<NonNullable<Fake["instead"]>> = { status: 409, body: { ok: false, error: "busy" } };
      data.instead = (path) => (path.endsWith("/check") ? given : undefined);
      await open(data, async ({ page }) => {
        await page.getByRole("img", { name: "Grey seal: AMC has not checked this record yet" }).waitFor();
        given = undefined;
        await page.getByRole("button", { name: "Check it again" }).click();
        await page.getByRole("img", { name: "Whole seal: AMC checked it now" }).waitFor();
        given = { status: 200, body: { ok: true, data: { ok: false, checkedAt: Date.now(), seal: "broken", text: "fits", before: "fits", after: "last", keyPinned: true } } };
        await page.reload();
        await page.locator("#main").getByText("The seal does not fit this record.").waitFor();
        await page.getByRole("img", { name: /Broken seal/ }).waitFor();
      }, {}, {}, "?record=ev_0");
    });

    test("that does not fit any more shows a broken seal after a press", () => {
      const data = fake();
      return open(data, async ({ page }) => {
        await page.getByRole("img", { name: "Whole seal: AMC checked it now" }).waitFor();
        data.instead = (path) => (path.endsWith("/check") ? { status: 200, body: { ok: true, data: { ok: false, checkedAt: Date.now(), seal: "broken", text: "changed", before: "fits", after: "broken", keyPinned: true } } } : undefined);
        await page.getByRole("button", { name: "Check it again" }).click();
        await page.getByRole("img", { name: /Broken seal/ }).waitFor();
        await page.waitForTimeout(500);
        await picture(page, "record-broken");
      }, {}, {}, "?record=ev_0");
    });

    test("another check in progress is said in words, and the page stays", () => {
      const data = fake();
      data.instead = (path) => (path.endsWith("/check") ? { status: 409, body: { ok: false, error: "AMC is checking already. Try again in a moment." } } : undefined);
      return open(data, async ({ page }) => {
        await page.getByRole("button", { name: "Check it again" }).click();
        await page.locator("#toast").getByText("AMC is checking already. Try again in a moment.").waitFor();
        await page.getByRole("heading", { name: "What it says" }).waitFor();
      }, {}, {}, "?record=ev_0");
    });

    test("without a signature has no seal, and names from outside stay words", () => {
      const data = fake();
      const item = record(0, { sentence: `${EVIL} said no.`, agentName: "W".repeat(1000), signed: false });
      data.instead = (path) => (path.endsWith("/ev_0") ? { status: 200, body: { ok: true, data: detailOf(item, { signed: false, facts: [{ name: "Reason", value: EVIL }], words: EVIL, metadata: { a: EVIL }, before: null }) } } : undefined);
      return open(data, async ({ page }) => {
        await page.getByText("AMC made this record while signing was switched off.").waitFor();
        await page.getByText("This is the first record of the chain.").waitFor();
        expect(await page.locator("main img").count()).toBe(0);
        expect(await page.locator("main .seal").count()).toBe(0);
        expect(await sideways(page)).toBe(0);
      }, {}, {}, "?record=ev_0");
    });

    test("that AMC does not have leads back to all records", () => open(fake(), async ({ page }) => {
      await page.getByRole("heading", { level: 1, name: "AMC does not have this record." }).waitFor();
      expect(await page.getByRole("link", { name: "See all records" }).getAttribute("href")).toBe("./evidence");
    }, {}, {}, "?record=nothing"));
  });

  test("AMC not running, and nobody signed in: the list and one record say so and show nothing", async () => {
    for (const search of ["", "?id=anything"]) {
      const silent = fake();
      silent.instead = () => "gone";
      await withLook(browser, async (look) => {
        await speakFor(look.page, silent);
        await look.page.goto(`${look.console}/evidence${search}`);
        await look.page.getByText(/AMC did not answer/).first().waitFor();
        expect(await look.page.locator(".e-row, .e-open").count()).toBe(0);
      });
      await withLook(browser, async (look) => {
        await speakFor(look.page, fake());
        await look.page.goto(`${look.console}/evidence${search}`);
        await look.page.getByText("You are signed out.").first().waitFor();
        expect(await look.page.locator(".e-row, .e-open").count()).toBe(0);
      }, {}, { me: null });
    }
  });

  test("less motion and more contrast: nothing moves, and everything can be read", () => withLook(browser, async (look) => {
    await speakFor(look.page, fake());
    await look.page.goto(`${look.console}/evidence`);
    await look.page.locator(".e-row").first().waitFor();
    expect(await look.page.evaluate(() => document.getAnimations().filter((move) => move.playState === "running" && Number(move.effect?.getComputedTiming().duration) > 20).length)).toBe(0);
    expect(await barriers(look.page)).toEqual([]);
  }, { reducedMotion: "reduce", contrast: "more" }));
});
