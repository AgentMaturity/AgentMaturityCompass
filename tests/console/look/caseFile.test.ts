import { readFileSync } from "node:fs";
import { AxeBuilder } from "@axe-core/playwright";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { approval, binder, checkCode, checkOf, preview } from "./caseFileData.js";
import { fake, FILES, speakFor, type Fake } from "./evidenceData.js";
import { BUSY_MAC, picture, startBrowser, withLook, type Answers, type Look } from "./standIn.js";

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const barriers = async (page: Page) => (await new AxeBuilder({ page }).analyze()).violations
  .filter(({ id, impact }) => ["serious", "critical"].includes(impact ?? "") || /^(landmark-|heading-order)/.test(id))
  .map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target.join(" ")).join(", ")}`);
const EVIL = "<img src=x onerror=alert(1)>";
const SEALED = { ...FILES[0]!, checkCode, sha256: "ab".repeat(32) };

type Instead = NonNullable<Fake["instead"]>;
/** The routes that only this page uses. `more` comes first. */
const speaking = (more: Instead = () => undefined): Fake => fake({ instead: (path, url, method) => more(path, url, method)
  ?? (path === "/audit/binder/preview" ? { status: 200, body: preview() } : path === "/audit/binders" ? { status: 200, body: { exports: [SEALED], unreadable: [] } } : undefined)
  ?? (path === "/audit/binder/export" ? { status: 200, body: { outFile: SEALED.file, sha256: SEALED.sha256, checkCode, binder: binder({ id: SEALED.binderId }) } } : undefined)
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

  const read = async (page: Page): Promise<void> => {
    await press(page, "Read the 7 papers");
    for (let i = 0; i < 7; i++) await press(page, "Next paper");
    await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await page.getByLabel("I read what goes out").check();
  };

  for (const colorScheme of ["dark", "light"] as const) {
    test(`is looked at first, then made: ${colorScheme}`, () => {
      const data = speaking();
      return open(data, "", async ({ page, trouble }) => {
        await page.waitForTimeout(500);
        await picture(page, `casefile-new-${colorScheme}`);
        expect(await page.locator(".btn.go").allTextContents()).toEqual(["Read the papers"]);
        expect(await page.getByRole("button", { name: "Make the file" }).count()).toBe(0);
        await page.getByLabel("About").selectOption("claims");
        await press(page, "Read the papers");
        await page.getByText("1 passed, 1 failed, 2 without enough evidence").waitFor();
        expect(data.posts).toEqual([{ path: "/audit/binder/preview", body: preview().selection }]);
        await page.getByText("People, approvals, permissions").click();
        await page.getByText("No approval decision in the last 30 days.").waitFor();
        await page.waitForTimeout(300);
        await picture(page, `casefile-read-${colorScheme}`);
        expect(await page.getByRole("button", { name: "Make the file" }).isDisabled()).toBe(true);
        expect(await page.getByLabel("I read what goes out").isDisabled()).toBe(true);
        await read(page);
        expect(await page.locator(".btn.go").allTextContents()).toEqual(["Make the file"]);
        expect(await barriers(page)).toEqual([]);
        expect(await sideways(page)).toBe(0);
        await press(page, "Make the file");
        await page.waitForURL(`**/auditBinder?binderId=${SEALED.binderId}`);
        expect(data.posts.at(-1)).toEqual({ path: "/audit/binder/export", body: { reviewId: preview().reviewId, digest: preview().digest, externalShare: false } });
        expect(trouble.filter((line) => !line.includes("422"))).toEqual([]);
      }, { colorScheme });
    });

    test(`that is sealed says what the seal shows and what it does not: ${colorScheme}`, () => open(speaking(), `?binderId=${SEALED.binderId}`, async ({ page }) => {
      await page.locator("#main").getByText("Nothing changed since it was sealed.").waitFor();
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
    await press(page, "Read the papers");
    await read(page);
    await press(page, "Change the choices");
    await page.getByLabel("About").selectOption("*");
    await press(page, "Read the papers");
    expect(await page.getByRole("button", { name: "Make the file" }).isDisabled()).toBe(true);
    expect(await page.getByLabel("I read what goes out").isChecked()).toBe(false);
    await page.getByText("The whole workspace", { exact: true }).waitFor();
  }));

  test("an unknown agent in the address is not taken over", () => open(speaking(), `?agent=${encodeURIComponent(EVIL)}`, async ({ page }) => {
    expect(await page.getByLabel("About").inputValue()).toBe("");
    await page.getByText(/AMC does not know an agent/).waitFor();
    expect(await page.locator("main img").count()).toBe(0);
  }));

  test("two quick presses make one file", () => {
    const data = speaking();
    data.slow = 300;
    return open(data, "", async ({ page }) => {
      await page.getByRole("button", { name: "Read the papers" }).dblclick();
      await page.getByText("AMC puts it together. This can take a minute.").waitFor();
      await page.locator("main").getByText("7 papers from the last 30 days.").waitFor();
      expect(data.posts.length).toBe(1);
    });
  });

  test("a refusal says why in words, and the page stays as it is", () => open(speaking((path) => (path === "/audit/binder/preview" ? { status: 500, body: { error: "/secret/path" } } : undefined)), "", async ({ page }) => {
    await press(page, "Read the papers");
    await page.getByText(/Check Evidence before trying again/).waitFor();
    expect(await page.locator("body").textContent()).not.toContain("secret");
    expect(await page.getByRole("button", { name: "Read the papers" }).isEnabled()).toBe(true);
  }));

  test("sending it outside asks two people first, and only their yes brings the button", () => {
    let status = "PENDING";
    const data = speaking((path) => {
      if (path === "/audit/binder/preview") return { status: 200, body: preview(true) };
      if (path === "/audit/binder/export" && status === "PENDING") return { status: 202, body: { requestId: "r", approvalRequestId: "apr_1", intentId: "i" } };
      return path === "/approvals/requests/apr_1/view" ? { status: 200, body: approval(status) } : undefined;
    });
    return open(data, "", async ({ page }) => {
      await page.getByLabel(/Someone who is not/).check();
      await press(page, "Read the papers");
      await read(page);
      await press(page, "Ask to send it outside");
      await page.waitForURL("**/auditBinder?approval=apr_1");
      expect(data.posts.at(-1)!.body).toEqual({ reviewId: preview().reviewId, digest: preview().digest, externalShare: true });
      await page.getByRole("heading", { name: "Two people must say yes." }).waitFor();
      await page.getByText("Lena said yes, one is missing.").waitFor();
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
    speaking((path) => (path === "/approvals/requests/apr_1/view" ? { status: 200, body: approval("QUORUM_MET") } : undefined)), "?approval=apr_1", async ({ page }) => {
      await page.getByText("An owner can make the file now. Their yes counts once.").waitFor();
      expect(await page.getByRole("button", { name: "Make the file" }).count()).toBe(0);
    }, {}, { me: { userId: "a", username: "ann", roles: ["AUDITOR"] } }));

  test("custom dates, a private paper and a changed copy keep the choices", () => {
    let attempts = 0;
    const data = speaking(path => {
      if (path === "/audit/binder/preview") {
        if (!attempts++) return { status: 409, body: { code: "BINDER_PRIVATE_TEXT", error: EVIL, parts: ["job"], types: ["EMAIL"] } };
        const copy = preview(false, ["job"]);
        return { status: 200, body: { ...copy, selection: data.posts.at(-1)?.body } };
      }
      return path === "/audit/binder/export" ? { status: 409, body: { code: "BINDER_CHANGED", error: EVIL } } : undefined;
    });
    return open(data, "?agent=claims", async ({ page }) => {
      await page.getByRole("combobox", { name: "For", exact: true }).selectOption("authority");
      await page.getByLabel("Reader’s name").fill("North");
      await page.getByLabel("Which days").selectOption("custom");
      await page.getByLabel("From", { exact: true }).fill("2025-03-09");
      await page.getByLabel("Through", { exact: true }).fill("2025-03-09");
      await press(page, "Read the papers");
      await page.getByText(/email address in “Its job”/).waitFor();
      expect(await page.locator("main").innerText()).not.toContain(EVIL);
      await press(page, "Leave this paper out");
      await page.getByText("Mina left out “Its job”.").waitFor();
      expect(data.posts.at(-1)?.body).toEqual({ ...preview().selection, reader: { kind: "authority", name: "North" }, omit: ["job"],
        fromTs: Date.UTC(2025, 2, 9, 5), throughTs: Date.UTC(2025, 2, 10, 4) - 1 });
      expect(await page.locator(".f-missing [data-act=toggle]").count()).toBe(0);
      await press(page, "Read the 6 papers");
      for (let i = 0; i < 6; i++) await press(page, "Next paper");
      await press(page, "Done");
      await page.getByLabel("I read what goes out").check();
      await press(page, "Make the file");
      await page.getByText(/Something changed since you read it/).waitFor();
      expect(await page.getByLabel("Reader’s name").inputValue()).toBe("North");
      expect(await page.getByLabel("Through", { exact: true }).inputValue()).toBe("2025-03-09");
      expect(await page.getByLabel("About").inputValue()).toBe("claims");
    }, { timezoneId: "America/New_York", viewport: { width: 720, height: 450 } });
  });

  test("leaving out a paper invalidates the tick and Pro shows the actual file", () => {
    let omitted = false;
    const data = speaking(path => path === "/audit/binder/preview" ? { status: 200, body: preview(false, omitted ? ["rules"] : []) } : undefined);
    return open(data, "?agent=claims", async ({ page }) => {
      await page.evaluate(() => localStorage.setItem("amc-depth", "pro"));
      await page.reload();
      await press(page, "Read the papers");
      await page.getByRole("button", { name: "Show the file" }).nth(1).click();
      await page.locator("dialog pre").getByText(/Read <b>letters/).waitFor();
      expect(await page.locator("dialog pre b").count()).toBe(0);
      await page.keyboard.press("Escape");
      await read(page);
      omitted = true;
      await press(page, "Leave this out Its rules");
      await page.getByText(/Mina left out/).waitFor();
      expect(await page.getByLabel("I read what goes out").isDisabled()).toBe(true);
      expect(await page.getByLabel("I read what goes out").isChecked()).toBe(false);
      expect(data.posts.at(-1)?.body).toMatchObject({ omit: ["rules"] });
      expect(await sideways(page)).toBe(0);
    });
  });

  test("an expired look can be repeated with the same choices", () => {
    let again = false;
    const data = speaking(path => path === "/audit/binder/preview" ? { status: 200, body: preview(false, [], again ? Date.now() + 900000 : Date.now() - 1) } : undefined);
    return open(data, "?agent=claims", async ({ page }) => {
      await press(page, "Read the papers");
      await page.getByText(/This look has ended/).waitFor();
      again = true;
      await press(page, "Look again");
      await page.getByText(/This look has ended/).waitFor({ state: "detached" });
      expect(data.posts[0]).toEqual(data.posts[1]);
    });
  });

  for (const [button, decision] of [["Say yes", "APPROVE_EXECUTE"], ["Say no", "DENY"]] as const) {
    test(`an eligible auditor can read and answer ${button} once`, () => {
      const copy = preview(true);
      let answered = false;
      const data = speaking(path => {
        if (path.endsWith("/view")) {
          const state = approval(answered && decision === "DENY" ? "DENIED" : "PENDING");
          if (answered) state.decisions.push({ userId: "a", username: "ann", decision });
          return { status: 200, body: state };
        }
        if (path === "/audit/binder/reviews/apr_1") return { status: 200, body: copy };
        if (path.endsWith("/decide")) {
          answered = true;
          return { status: 200, body: { approval: { approvalRequestId: "apr_1", status: decision === "DENY" ? "DENIED" : "PENDING" } } };
        }
        return undefined;
      });
      return open(data, "?approval=apr_1", async ({ page }) => {
        expect(await page.getByRole("button", { name: "Say yes" }).isDisabled()).toBe(true);
        expect(await page.locator("[data-act=toggle]").count()).toBe(0);
        await read(page);
        await page.getByLabel("Reason").fill("Reviewed");
        await press(page, button);
        await page.locator("#main").getByText(/You said (yes|no)/).waitFor();
        expect(data.posts).toEqual([{ path: "/approvals/requests/apr_1/decide", body: { decision, reason: "Reviewed",
          expectedRequestDigestSha256: copy.requestDigestSha256 } }]);
      }, {}, { me: { userId: "a", username: "ann", roles: ["AUDITOR"] } });
    });
  }

  test("a different request fingerprint has no yes or no", () => open(speaking(path => {
    if (path.endsWith("/view")) return { status: 200, body: approval("PENDING") };
    if (path.includes("/reviews/")) return { status: 200, body: { ...preview(true), requestDigestSha256: "cd".repeat(32) } };
    return undefined;
  }), "?approval=apr_1", async ({ page }) => {
    await page.getByText(/Something changed since you read it/).waitFor();
    expect(await page.locator("[data-act=yes], [data-act=no]").count()).toBe(0);
  }, {}, { me: { userId: "a", username: "ann", roles: ["AUDITOR"] } }));

  test("a download refusal keeps the check and gives the next step", () => open(speaking(path => path.endsWith("/file")
    ? { status: 403, body: { code: "SHARE_REQUIRED", error: EVIL } } : undefined), "?binderId=binder_0", async ({ page }) => {
    await press(page, "Save the file");
    await page.getByText(/Ask the owner to request approval/).waitFor();
    expect(await page.locator(".f-key code").textContent()).toBe(checkCode);
    expect(await page.locator("main img").count()).toBe(0);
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
    await page.locator("#main").getByText("It was changed after it was sealed, or damaged.").waitFor();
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
    for (const [role, buttons] of [["VIEWER", 0], ["APPROVER", 0], ["AUDITOR", 0], ["OPERATOR", 0]] as const) await open(speaking(), "", async ({ page }) => {
      expect(await page.locator(".f-words button").count(), role).toBe(buttons);
      await page.getByText("Only an owner at this computer can make a case file.").waitFor();
    }, {}, { me: { userId: "x", username: "x", roles: [role] } });
  });

  test("a locked AMC says so before anybody presses", () => open(speaking((path) => (path === "/api/v1/vault/status" ? { status: 200, body: { ok: true, data: { unlocked: false } } } : undefined)), "", async ({ page }) => {
    await page.getByText("AMC is locked. An owner opens it with amc vault unlock.").waitFor();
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
    await open(speaking((path) => (path === "/audit/binder/preview" ? "gone" : undefined)), "", async ({ page }) => {
      await press(page, "Read the papers");
      await page.locator("#toast").getByText(/AMC did not answer/).waitFor();
      expect(await page.getByRole("button", { name: "Read the papers" }).isEnabled()).toBe(true);
    });
  });

  test("every refusal of the server has its own words", async () => {
    let refused = { status: 423, body: { error: "vault locked" } as Record<string, string> };
    await open(speaking((path) => (path === "/audit/binder/preview" ? refused : undefined)), "", async ({ page }) => {
      for (const [status, body, words] of [
        [423, { error: "vault locked" }, /AMC is locked/], [429, { error: "slow down" }, /That was a lot at once/],
        [409, { error: "x", code: "KEY_REVOKED" }, /AMC may not use its signing key/], [403, { error: "requires role OWNER" }, /Only an owner at this computer/]
      ] as const) {
        refused = { status, body };
        await press(page, "Read the papers");
        await page.locator("main").getByText(words).waitFor();
      }
    });
  });

  test("a no, a kept copy that does not fit, and a workspace that may not write are said before anybody presses", async () => {
    await open(speaking((path) => (path === "/approvals/requests/apr_1/view" ? { status: 200, body: approval("DENIED") } : undefined)), "?approval=apr_1", async ({ page }) => {
      await page.getByRole("heading", { name: "Somebody said no." }).waitFor();
      expect(await page.getByRole("button", { name: "Make the file" }).count()).toBe(0);
    });
    await open(speaking((path) => (path === "/audit/binders" ? { status: 200, body: { exports: FILES, cache: { status: "HELD" } } } : undefined)), "", async ({ page }) => {
      await page.getByRole("alert").getByText("The kept copy does not fit its seal. Make a new file.").waitFor();
      expect(await page.getByRole("button", { name: "Read the papers" }).isEnabled()).toBe(true);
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
