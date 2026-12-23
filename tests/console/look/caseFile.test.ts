import { readFileSync } from "node:fs";
import { AxeBuilder } from "@axe-core/playwright";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { binder, checkOf } from "./caseFileData.js";
import { fake, FILES, speakFor, type Fake } from "./evidenceData.js";
import { BUSY_MAC, picture, startBrowser, withLook, type Answers, type Look } from "./standIn.js";

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const barriers = async (page: Page) => (await new AxeBuilder({ page }).analyze()).violations
  .filter(({ id, impact }) => ["serious", "critical"].includes(impact ?? "") || /^(landmark-|heading-order)/.test(id))
  .map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target.join(" ")).join(", ")}`);
const EVIL = "<img src=x onerror=alert(1)>";
const SEALED = FILES[0]!;

type Instead = NonNullable<Fake["instead"]>;
/** The routes that only this page uses. `more` comes first. */
const speaking = (more: Instead = () => undefined): Fake => fake({ instead: (path, url, method) => more(path, url, method)
  ?? (path === "/audit/binder/create" ? { status: 200, body: { binder: binder(), cache: {}, transparencyHash: "x" } } : undefined)
  ?? (path === "/audit/binder/export" ? { status: 200, body: { outFile: SEALED.file, sha256: "x", binder: binder({ id: SEALED.binderId }) } } : undefined)
  ?? (/^\/audit\/binders\/.+\/verify$/.test(path) ? { status: 422, body: checkOf(SEALED) } : undefined)
  ?? (path === "/api/v1/vault/status" ? { status: 200, body: { ok: true, data: { unlocked: true } } } : undefined)
  ?? (path === "/api/v1/a4/options" ? { status: 200, body: { ok: true, data: { workspace: { readOnly: false } } } } : undefined) });

test("the page asks for the four sheets of the frame before its own", () => {
  const sheets = [...readFileSync("src/console/pages/auditBinder.html", "utf8").matchAll(/look\/(?:parts\/)?(\w+)\.css/g)].map(([, name]) => name);
  expect(sheets).toEqual(["tokens", "base", "frame", "boxes", "facts", "seal", "casefile"]);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("a case file", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  const open = (data: Fake, search: string, run: (look: Look) => Promise<void>, options: Parameters<typeof withLook>[2] = {}, answers: Partial<Answers> = {}) =>
    withLook(browser, async (look) => {
      await speakFor(look.page, data);
      await look.page.goto(`${look.console}/auditBinder${search}`);
      await look.page.locator(".f-two, .f-asked").waitFor();
      await run(look);
    }, options, answers);
  const press = (page: Page, name: string) => page.getByRole("button", { name }).click();

  for (const colorScheme of ["dark", "light"] as const) {
    test(`is looked at first, then made: ${colorScheme}`, () => {
      const data = speaking();
      return open(data, "", async ({ page, trouble }) => {
        await page.waitForTimeout(500);
        await picture(page, `casefile-new-${colorScheme}`);
        expect(await page.locator(".btn.go").allTextContents()).toEqual(["Look at it first"]);
        expect(await page.getByRole("button", { name: "Make the file" }).isDisabled()).toBe(true);
        expect(await page.getByLabel("I read what goes out").isDisabled()).toBe(true);
        await page.getByLabel("About").selectOption("claims");
        await press(page, "Look at it first");
        await page.getByText("1 passed, 1 failed, 2 without enough evidence").waitFor();
        expect(data.posts).toEqual([{ path: "/audit/binder/create", body: { scopeType: "AGENT", scopeId: "claims" } }]);
        await page.getByText("People, approvals, permissions").click();
        await page.getByText("No approval decision in the last 30 days.").waitFor();
        await page.waitForTimeout(300);
        await picture(page, `casefile-read-${colorScheme}`);
        await page.getByLabel("I read what goes out").check();
        expect(await page.locator(".btn.go").allTextContents()).toEqual(["Make the file"]);
        expect(await barriers(page)).toEqual([]);
        expect(await sideways(page)).toBe(0);
        await press(page, "Make the file");
        await page.waitForURL(`**/auditBinder?binderId=${SEALED.binderId}`);
        expect(data.posts.at(-1)).toEqual({ path: "/audit/binder/export", body: { scopeType: "AGENT", scopeId: "claims" } });
        expect(trouble.filter((line) => !line.includes("422"))).toEqual([]);
      }, { colorScheme });
    });

    test(`that is sealed says what the seal shows and what it does not: ${colorScheme}`, () => open(speaking(), `?binderId=${SEALED.binderId}`, async ({ page }) => {
      await page.getByText("Nothing changed since it was sealed.").waitFor();
      await page.getByText(/so AMC cannot say who sealed it/).waitFor();
      await page.getByText("Billing helper", { exact: true }).waitFor();
      await page.getByText("2.4 of 5").waitFor();
      await page.waitForTimeout(700);
      await picture(page, `casefile-sealed-${colorScheme}`);
      expect(await barriers(page)).toEqual([]);
      await press(page, "Check it again");
      await page.locator("[data-result]").waitFor();
    }, { colorScheme }));
  }

  test("another agent means reading again", () => open(speaking(), "?agent=claims", async ({ page }) => {
    expect(await page.getByLabel("About").inputValue()).toBe("claims");
    await press(page, "Look at it first");
    await page.getByLabel("I read what goes out").check();
    await page.getByLabel("About").selectOption("*");
    expect(await page.getByRole("button", { name: "Make the file" }).isDisabled()).toBe(true);
    expect(await page.getByLabel("I read what goes out").isChecked()).toBe(false);
    await page.getByRole("heading", { level: 1, name: "One file about the workspace." }).waitFor();
  }));

  test("an unknown agent in the address is not taken over", () => open(speaking(), `?agent=${encodeURIComponent(EVIL)}`, async ({ page }) => {
    expect(await page.getByLabel("About").inputValue()).toBe("default");
    expect(await page.locator("main img").count()).toBe(0);
  }));

  test("two quick presses make one file", () => {
    const data = speaking();
    data.slow = 300;
    return open(data, "", async ({ page }) => {
      await page.getByRole("button", { name: "Look at it first" }).dblclick();
      await page.getByText("AMC puts it together. This can take a minute.").waitFor();
      await page.locator("main").getByText("This is what AMC would put in now.").waitFor();
      expect(data.posts.length).toBe(1);
    });
  });

  test("a refusal says why in words, and the page stays as it is", () => open(speaking((path) => (path === "/audit/binder/create" ? { status: 500, body: { error: "/secret/path" } } : undefined)), "", async ({ page }) => {
    await press(page, "Look at it first");
    await page.locator("#toast").getByText("Perhaps it found a mail address or a file path in it.").waitFor();
    expect(await page.locator("body").textContent()).not.toContain("secret");
    expect(await page.getByRole("button", { name: "Look at it first" }).isEnabled()).toBe(true);
  }));

  test("sending it outside asks two people first, and only their yes brings the button", () => {
    let status = "PENDING";
    const data = speaking((path) => {
      if (path === "/audit/binder/export" && status === "PENDING") return { status: 202, body: { requestId: "r", approvalRequestId: "apr_1", intentId: "i" } };
      return path === "/approvals/requests/apr_1/view" ? { status: 200, body: { status } } : undefined;
    });
    return open(data, "", async ({ page }) => {
      await press(page, "Look at it first");
      await page.getByLabel("I read what goes out").check();
      await press(page, "Ask to send it outside");
      await page.waitForURL("**/auditBinder?approval=apr_1");
      expect(data.posts.at(-1)!.body).toEqual({ scopeType: "AGENT", scopeId: "default", externalShare: true });
      await page.getByRole("heading", { name: "Two people must agree first." }).waitFor();
      await page.getByText("One of them must be an owner, the other an owner or an auditor. Whoever asked cannot say yes.").waitFor();
      expect(await page.getByRole("button", { name: "Make the file" }).count()).toBe(0);
      expect(await page.getByRole("link", { name: "Open the question" }).getAttribute("href")).toBe("./approvals?agent=default&approval=apr_1");
      await picture(page, "casefile-asked");
      status = "QUORUM_MET";
      await press(page, "Look again");
      await press(page, "Make the file");
      await page.waitForURL("**/auditBinder?binderId=binder_0");
      expect(data.posts.at(-1)!.body).toEqual({ approvalRequestId: "apr_1" });
    });
  });

  test("an auditor who opens an agreed question is told who can make the file, and gets no button for it", () => open(
    speaking((path) => (path === "/approvals/requests/apr_1/view" ? { status: 200, body: { status: "QUORUM_MET" } } : undefined)), "?approval=apr_1", async ({ page }) => {
      await page.getByText("An owner can make the file now. Their yes counts once.").waitFor();
      expect(await page.getByRole("button", { name: "Make the file" }).count()).toBe(0);
    }, {}, { me: { userId: "a", username: "ann", roles: ["AUDITOR"] } }));

  test("open lines lie flat, and the words stay beside them", () => open(speaking(), `?binderId=${SEALED.binderId}`, async ({ page }) => {
    for (const line of await page.locator(".f-list summary").all()) await line.click();
    await page.waitForTimeout(600);
    expect(await page.locator(".f-case").evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).m13)).toBeCloseTo(0);
    await page.locator(".f-list li").last().scrollIntoViewIfNeeded();
    expect(await page.getByRole("button", { name: "Check it again" }).evaluate((element) => element.getBoundingClientRect().top)).toBeGreaterThan(0);
    await picture(page, "casefile-open-lines");
  }));

  test("a changed file breaks the seal and hides what is in it", () => open(speaking((path) => (path.endsWith("/verify") ? { status: 422, body: checkOf(SEALED, "fail") } : undefined)), `?binderId=${SEALED.binderId}`, async ({ page }) => {
    await page.getByText("It was changed after it was sealed, or damaged.").waitFor();
    await page.getByRole("img", { name: "Broken seal" }).waitFor();
    expect(await page.locator("main").textContent()).not.toContain("2.4 of 5");
    await page.waitForTimeout(600);
    await picture(page, "casefile-broken");
  }));

  test("a damaged file is not called gone, and the drawer says that it does not open", () => {
    const damaged = { file: "/work/.amc/audit/binders/exports/agent/claims/9.amcaudit", scopeType: "AGENT", scopeId: "claims" };
    const data = speaking((path) => (path === "/audit/binders" ? { status: 200, body: { exports: [], unreadable: [damaged], cache: { status: "OK" } } } : undefined));
    return open(data, "?binderId=binder_9", async ({ page, console: at }) => {
      await page.getByRole("heading", { name: "AMC cannot open this file." }).waitFor();
      await page.getByText("1 case file does not open. It was changed or damaged. Do not rely on it.").waitFor();
      await page.goto(`${at}/evidence`);
      await page.getByRole("note").getByText("1 case file does not open. It was changed or damaged. Do not rely on it.").waitFor();
      expect(await page.getByText("No case file yet.").count()).toBe(0);
    });
  });

  test("a file that is gone leads back", () => open(speaking(), "?binderId=nothing", async ({ page }) => {
    await page.getByRole("heading", { level: 1, name: "AMC does not have this file any more." }).waitFor();
  }));

  test("who may only look gets no button that the server would refuse", async () => {
    for (const [role, buttons] of [["VIEWER", 0], ["APPROVER", 0], ["AUDITOR", 0], ["OPERATOR", 1]] as const) await open(speaking(), "", async ({ page }) => {
      expect(await page.locator(".f-words button").count(), role).toBe(buttons);
      await page.getByText(role === "OPERATOR" ? "An owner makes the file." : "An owner can make a case file.").waitFor();
    }, {}, { me: { userId: "x", username: "x", roles: [role] } });
  });

  test("a locked AMC says so before anybody presses", () => open(speaking((path) => (path === "/api/v1/vault/status" ? { status: 200, body: { ok: true, data: { unlocked: false } } } : undefined)), "", async ({ page }) => {
    await page.getByText("AMC is locked. An owner opens it with the passphrase.").waitFor();
    expect(await page.locator(".f-words button").count()).toBe(0);
  }));

  for (const [width, height] of [[1366, 768], [1024, 768], [1920, 1080], [720, 450]] as const) {
    test(`everything can be read and pressed in a window of ${width} px`, () => open(speaking(), `?binderId=${SEALED.binderId}`, async ({ page }) => {
      expect(await sideways(page)).toBe(0);
      const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("main :is(a, button, select, summary)")]
        .filter((element) => element.getClientRects().length && element.offsetHeight < 44).map((element) => element.outerHTML.slice(0, 90)));
      expect(small).toEqual([]);
      await page.waitForTimeout(600);
      await picture(page, `casefile-${width}`);
    }, { viewport: { width, height } }));
  }

  test("names and reasons from outside stay words, also in Pro, and long ones stay inside the page", () => {
    const data = speaking((path) => {
      if (path.startsWith("/api/v1/fleet/agents/")) return { status: 200, body: { ok: true, data: { agentName: `${EVIL}${"W".repeat(1000)}` } } };
      return path.endsWith("/verify") ? { status: 422, body: { ...checkOf(SEALED), binder: binder({ id: SEALED.binderId, reason: `${EVIL}${"W".repeat(1000)}` }) } } : undefined;
    });
    return withLook(browser, async ({ page, console: at }) => {
      await page.addInitScript(() => localStorage.setItem("amc-depth", "pro"));
      await speakFor(page, data);
      for (const search of ["", `?binderId=${SEALED.binderId}`]) {
        await page.goto(`${at}/auditBinder${search}`);
        await page.locator(".f-case").waitFor();
        for (const summary of await page.locator("main summary").all()) await summary.click();
        expect(await page.locator("main details[open]").count()).toBe(search ? 9 : 0);
        expect(await page.locator("main img").count()).toBe(0);
        expect(await sideways(page)).toBe(0);
        await page.waitForTimeout(400);
        await picture(page, `casefile-pro${search ? "-sealed" : ""}`);
      }
    });
  });

  test("AMC not running, no answer in between, and nobody signed in: the page says so and shows nothing", async () => {
    await withLook(browser, async (look) => {
      await speakFor(look.page, speaking(() => "gone"));
      await look.page.goto(`${look.console}/auditBinder`);
      await look.page.getByText(/AMC did not answer/).first().waitFor();
      expect(await look.page.locator(".f-two").count()).toBe(0);
    });
    await withLook(browser, async (look) => {
      await speakFor(look.page, speaking());
      await look.page.goto(`${look.console}/auditBinder`);
      await look.page.getByText("You are signed out.").first().waitFor();
      expect(await look.page.locator(".f-two").count()).toBe(0);
    }, {}, { me: null });
    await open(speaking((path) => (path === "/audit/binder/create" ? "gone" : undefined)), "", async ({ page }) => {
      await press(page, "Look at it first");
      await page.locator("#toast").getByText(/AMC did not answer/).waitFor();
      expect(await page.getByRole("button", { name: "Look at it first" }).isEnabled()).toBe(true);
    });
  });

  test("every refusal of the server has its own words", async () => {
    let refused = { status: 423, body: { error: "vault locked" } as Record<string, string> };
    await open(speaking((path) => (path === "/audit/binder/create" ? refused : undefined)), "", async ({ page }) => {
      for (const [status, body, words] of [
        [423, { error: "vault locked" }, /AMC is locked/], [429, { error: "slow down" }, /That was a lot at once/],
        [409, { error: "x", code: "KEY_REVOKED" }, /AMC may not use its signing key/], [403, { error: "requires role OWNER" }, /Only an owner can do this/]
      ] as const) {
        refused = { status, body };
        await press(page, "Look at it first");
        await page.locator("#toast").getByText(words).waitFor();
      }
    });
  });

  test("a no, a kept copy that does not fit, and a workspace that may not write are said before anybody presses", async () => {
    await open(speaking((path) => (path === "/approvals/requests/apr_1/view" ? { status: 200, body: { status: "DENIED" } } : undefined)), "?approval=apr_1", async ({ page }) => {
      await page.getByRole("heading", { name: "Somebody said no." }).waitFor();
      expect(await page.getByRole("button", { name: "Make the file" }).count()).toBe(0);
    });
    await open(speaking((path) => (path === "/audit/binders" ? { status: 200, body: { exports: FILES, cache: { status: "HELD" } } } : undefined)), "", async ({ page }) => {
      await page.getByRole("alert").getByText("The kept copy does not fit its seal. Make a new file.").waitFor();
      expect(await page.getByRole("button", { name: "Look at it first" }).isEnabled()).toBe(true);
    });
    await open(speaking((path) => (path === "/api/v1/a4/options" ? { status: 200, body: { ok: true, data: { workspace: { readOnly: true } } } } : undefined)), "", async ({ page }) => {
      await page.getByText("AMC cannot check its own settings, so it writes nothing now.").waitFor();
      expect(await page.locator(".f-words button").count()).toBe(0);
    });
  });

  test("a name in Arabic with emoji, less motion and more contrast", () => {
    const data = speaking((path) => (path.startsWith("/api/v1/fleet/agents/") ? { status: 200, body: { ok: true, data: { agentName: "\u0645\u0633\u0627\u0639\u062F \u0627\u0644\u0641\u0648\u0627\u062A\u064A\u0631 \u{1F9FE}" } } } : undefined));
    return open(data, `?binderId=${SEALED.binderId}`, async ({ page }) => {
      await page.getByText("\u{1F9FE}").first().waitFor();
      expect(await page.evaluate(() => document.getAnimations().filter((move) => move.playState === "running" && Number(move.effect?.getComputedTiming().duration) > 20).length)).toBe(0);
      expect(await barriers(page)).toEqual([]);
      expect(await sideways(page)).toBe(0);
      await picture(page, "casefile-arabic");
    }, { reducedMotion: "reduce", contrast: "more" });
  });
});
