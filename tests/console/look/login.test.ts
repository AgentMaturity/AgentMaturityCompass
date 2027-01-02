/// <reference types="node" />
import { readFileSync } from "node:fs";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { issueStartCode } from "../../../src/auth/startCodes.js";
import { authenticatorCode } from "../../../src/auth/totp.js";
import { studio } from "../../front/studio.js";
import { BUSY_MAC, startBrowser, withLook, type Look } from "./standIn.js";

const limited = { userId: "local", username: "local", roles: ["OPERATOR"], thisComputer: true, account: false };
const code = () => crypto.randomUUID().replaceAll("-", "");
const reply = (status: number, body: unknown) => ({ status, body });

async function openLink(page: Page, url: string, kind: "owner" | "start", value: string) {
  // Do not include the private address in an assertion or navigation error.
  const loaded = await page.goto(url + "#" + kind + "=" + value).catch(() => null);
  expect(loaded?.ok()).toBe(true);
  await page.waitForFunction(() => !location.hash);
}

async function fits(page: Page) {
  expect(await page.locator("main h1").count()).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll("input,button,summary,main a")].filter(el => el.getClientRects().length)
      .every(el => el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth))).toBe(true);
}

async function owner({ page, console: base, answers }: Look) {
  answers.me = limited;
  const calls: string[] = [];
  let pending = false;
  answers.instead = (path, method) => {
    if (!path.startsWith("/auth/") || path === "/auth/here") return false;
    calls.push(method + " " + path);
    if (path === "/auth/first-owner") return method === "POST" ? reply(201, { created: true }) : reply(200, { setup: "command" });
    if (path === "/auth/login") { pending = true; return reply(202, { check: true }); }
    if (path === "/auth/owner-check" && method === "GET" && pending) return reply(200, {
      step: "enroll", username: "alex", qr: ["10", "01"], manualKey: code(), recoveryCodes: Array.from({ length: 8 }, code)
    });
    if (path === "/auth/owner-check" && method === "POST") {
      answers.me = { userId: limited.userId, username: "alex", roles: ["OWNER"] };
      return reply(200, { ok: true });
    }
    return false;
  };
  const setup = code();
  let valid = true;
  page.on("request", request => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname;
    if (path === "/auth/first-owner") valid &&= request.postDataJSON().code === setup;
    if (path === "/auth/login") valid &&= request.postDataJSON().ownerSetup === setup;
    if (path === "/auth/owner-check") valid &&= /^\d{6}$/.test(request.postDataJSON().oneTimeCode);
  });
  await openLink(page, base + "/login?next=chat", "owner", setup);
  await page.locator("#loginUser").fill("alex");
  expect(await page.locator("#firstOwnerCode").getAttribute("type")).toBe("hidden");
  await page.locator("#loginPass").fill(crypto.randomUUID());
  await page.getByText("Show it", { exact: true }).click();
  expect(await page.locator("#loginPass").getAttribute("type")).toBe("text");
  await page.getByText("Hide it", { exact: true }).click();
  await fits(page);
  await page.locator("#loginPass").press("Enter");
  await page.locator("#ownerQr").waitFor();
  await page.locator("#ownerManual").click();
  await fits(page);
  await page.locator("#ownerCode").fill("123 456");
  expect(await page.locator("#ownerCode").evaluate(input => input.scrollLeft + input.parentElement!.scrollLeft)).toBe(0);
  expect(await page.locator('h1[tabindex="-1"]').evaluate(h => {
    (h as HTMLElement).focus();
    return getComputedStyle(h).outlineStyle;
  })).toBe("none");
  await page.locator("#ownerContinue").click();
  await page.locator("#ownerBackup").waitFor();
  expect(await page.locator("#ownerBackup code").count()).toBe(8);
  expect(await page.locator("#ownerConfirm").isDisabled()).toBe(true);
  await fits(page);
  await page.locator("#ownerKept").check();
  await page.locator("#ownerConfirm").click();
  await page.waitForURL("**/console/chat");
  expect(calls.filter(x => x.startsWith("POST"))).toEqual(["POST /auth/first-owner", "POST /auth/login", "POST /auth/owner-check"]);
  expect(valid).toBe(true);
}

test("the page starts its own module", () => {
  expect(readFileSync("src/console/pages/login.html", "utf8")).toContain("./assets/login.js");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the first minute", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); }, BUSY_MAC);
  afterAll(async () => { await browser?.close(); });

  for (const [width, height, colorScheme] of [[1440,900,"dark"],[1440,900,"light"],[1366,768,"light"],
    [1024,768,"dark"],[1920,1080,"light"],[720,450,"dark"]] as const) {
    test("name, authenticator and recovery codes " + width + " " + colorScheme, () =>
      withLook(browser, owner, { viewport: { width, height }, colorScheme, reducedMotion: "reduce" }), BUSY_MAC);
  }

  for (const colorScheme of ["dark", "light"] as const) test("password, recovery, a refusal and throttling " + colorScheme, () =>
    withLook(browser, async ({ page, console: base, answers }) => {
      answers.me = null;
      let attempts = 0;
      answers.instead = (path, method) => {
        if (path === "/auth/first-owner") return reply(200, { setup: "closed" });
        if (path === "/auth/login") return ++attempts === 1 ? reply(401, { error: "invalid credentials" }) : reply(202, { check: true });
        if (path === "/auth/owner-check") return method === "POST" ? reply(429, { error: "Too many attempts" }) :
          reply(200, attempts > 1 ? { step: "code", username: "alex" } : {});
        return false;
      };
      await page.goto(base + "/login");
      await page.locator("#loginForgot summary").click();
      await page.getByText("Ask an owner of this workspace.").waitFor();
      await fits(page);
      await page.locator("#loginForgot summary").click();
      await page.locator("#loginUser").fill("alex");
      for (let n = 0; n < 2; n++) {
        await page.locator("#loginPass").fill(crypto.randomUUID());
        await page.locator("#loginPass").press("Enter");
        if (!n) await page.locator("#ownerError").filter({ hasText: "Check both" }).waitFor();
      }
      await page.locator("#ownerSwitch").click();
      await page.getByLabel("Recovery code", { exact: true }).fill(code());
      await page.locator("#ownerContinue").click();
      await page.getByText(/Too many attempts/).waitFor();
      await page.locator("#ownerSwitch").click();
      await page.locator("#ownerCode").fill("123-456");
      expect(await page.locator(".tk.done").count()).toBe(32);
      await fits(page);
    }, { colorScheme }), BUSY_MAC);

  for (const mac of [true, false]) test("a spent link leaves the session alone " + mac, () =>
    withLook(browser, async ({ page, console: base, answers }) => {
      let logouts = 0;
      answers.instead = path => {
        if (path === "/auth/logout") logouts++;
        return path === "/auth/start" ? reply(403, { ok: false, code: "START_LINK_DONE", error: "This link has done its work. Type amc up." }) : false;
      };
      await openLink(page, base + "/chat", "start", code());
      await page.getByText(mac ? "Open the app again." : "Type amc up.").waitFor();
      expect(logouts).toBe(0);
      await fits(page);
    }, { userAgent: mac ? "AMCStudio/1" : "test" }), BUSY_MAC);

  test("a limited session sees an account sheet only after a press", () => withLook(browser, async ({ page, console: base, answers }) => {
    answers.me = limited;
    answers.instead = path => path === "/auth/first-owner" ? reply(200, { setup: "command" }) :
      path === "/auth/owner-check" ? reply(200, {}) : false;
    await page.goto(base + "/login");
    await page.getByText("Keep my work").waitFor();
    expect(await page.getByRole("dialog").count()).toBe(0);
    await page.getByText("Keep my work").click();
    const sheet = page.getByRole("dialog");
    await sheet.getByText("Type this in the terminal. AMC then opens a page for your name and a password.", { exact: true }).waitFor();
    expect(await sheet.locator("code").innerText()).toBe("amc account");
    await sheet.getByRole("button", { name: "Not now" }).click();
    expect(await page.getByRole("dialog").count()).toBe(0);
  }), BUSY_MAC);

  test("a refused background read is quiet, an explicit press names the action and a 401 ends the link", () =>
    withLook(browser, async ({ page, console: base, answers }) => {
      answers.me = limited;
      let ended = false;
      const refused = reply(403, { ok: false, code: "ACCOUNT_NEEDED", error: "This needs an account, so that AMC knows who decided." });
      answers.instead = path => path === "/users" ? ended ? reply(401, { error: "missing or invalid token" }) : refused : false;
      answers.files = {
        "/console/assets/chat.js": { type: "text/javascript", text: `
          import { start } from "./look/frame.js";
          import { apiGet } from "./api.js";
          import { html } from "./look/html.js";
          import { keepMyWork } from "./look/parts/account.js";
          start({ page: "chat", title: "Chat",
            async load({ me }) { await apiGet("/users").catch(() => null); return { me }; },
            render({ me }) { return html\`<h1>Chat</h1>\${keepMyWork(me)}<button data-act="people">Invite people</button>\`; },
            acts: { people: () => apiGet("/users") }
          });` }
      };
      await page.goto(base + "/chat");
      await page.getByText("Kept on this computer.", { exact: false }).waitFor();
      expect(await page.getByRole("dialog").count()).toBe(0);
      await page.getByRole("button", { name: "Invite people" }).click();
      await page.getByRole("dialog", { name: "Invite people" }).waitFor();
      await page.keyboard.press("Escape");
      ended = true;
      await page.getByRole("button", { name: "Invite people" }).click();
      await page.getByText("Type amc up.", { exact: false }).waitFor();
    }), BUSY_MAC);

  test("a full account can read and acknowledge the exact chat-link notice", () =>
    withLook(browser, async ({ page, console: base, answers }) => {
      const ts = Date.now();
      const person = { userId: "owner", username: "alex", roles: ["OWNER"], ownerNotices: [{ kind: "chat-link", ts, username: "alex" }] };
      answers.me = person;
      answers.instead = (path, method) => path === "/users/notices/read" && method === "POST" ? reply(200, { ok: true }) : false;
      await page.goto(base + "/chat");
      await page.getByText("A chat link was used on this computer").waitFor();
      const seen = page.waitForRequest(request => new URL(request.url()).pathname === "/users/notices/read");
      await page.getByRole("button", { name: "I have read it" }).click();
      expect((await seen).postDataJSON()).toEqual({ seen: [ts] });
      await page.locator("#ownerNotices").waitFor({ state: "detached" });
    }), BUSY_MAC);

  test("a stopped Studio names the way back in the Mac app", () =>
    withLook(browser, async ({ page, console: base, answers }) => {
      answers.instead = path => ["/healthz", "/auth/me"].includes(path) ? "gone" : false;
      await page.goto(base + "/login");
      await page.getByText("AMC is not running.").waitFor();
      await page.getByText("Open the app again.", { exact: false }).waitFor();
      await page.getByRole("button", { name: "Retry" }).waitFor();
    }, { userAgent: "AMCStudio/1" }), BUSY_MAC);

  test("Studio keeps the same person and requires a real phone check before owner access", async () => {
    const f = await studio();
    const page = await browser.newPage({ serviceWorkers: "block" });
    try {
      await page.route("**/*", route => new URL(route.request().url()).origin === f.base ? route.continue() : route.abort());
      await openLink(page, f.base + "/console/chat", "start", await issueStartCode(f.workspace, "chat"));
      await page.locator("#c-in").waitFor();
      await openLink(page, f.base + "/console/login?next=chat", "owner", await issueStartCode(f.workspace, "owner"));
      await page.locator("#loginUser").fill("alex");
      await page.locator("#loginPass").fill(crypto.randomUUID());
      await page.locator("#loginBtn").click();
      await page.locator("#ownerManual").click();
      const key = (await page.locator("#ownerManualKey").innerText()).replaceAll(" ", "");
      const who = () => page.request.get(f.base + "/auth/me");
      expect((await who()).status()).toBe(401);
      await page.locator("#ownerCode").fill(authenticatorCode(key, Date.now()));
      await page.locator("#ownerContinue").click();
      await page.locator("#ownerBackup").waitFor();
      const identity = await (await who()).json() as { userId: string; roles: string[] };
      expect(identity.userId).toBe(f.user.userId);
      expect(identity.roles).toContain("OWNER");
      await page.locator("#ownerKept").check();
      await page.locator("#ownerConfirm").click();
      await page.waitForURL("**/console/chat");
    } finally { await page.close(); await f.close(); }
  }, BUSY_MAC);

  for (const [name, word] of [["sam", "sam"], ["Ann Lee", "'Ann Lee'"], ["O'Neil", "'O'\\''Neil'"], ["", ""]] as const)
    test("Copy the line uses the username field for " + (name || "an empty name"), () =>
      withLook(browser, async ({ page, console: base, answers }) => {
        answers.me = null;
        answers.instead = (path, method) => {
          if (method !== "GET") return false;
          if (path === "/auth/organisation") return reply(200, { message: null });
          if (path === "/auth/owner-check") return reply(200, {});
          return path === "/auth/first-owner" ? reply(200, { setup: "closed" }) : false;
        };
        await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: {
          writeText: async (text: string) => { document.body.dataset.copied = text; }
        } }));
        await page.goto(base + "/login");
        await page.locator("#loginUser").fill(name);
        await page.locator("#loginForgot summary").click();
        await page.getByRole("button", { name: "Copy the line" }).click();
        if (name) await expect.poll(() => page.locator("body").getAttribute("data-copied")).toBe("amc user password " + word + " --spare-code");
        else {
          await page.getByText("Type your username first. It belongs in the line.").waitFor();
          expect(await page.locator("#loginUser:focus").count()).toBe(1);
          expect(await page.locator("body").getAttribute("data-copied")).toBeNull();
        }
      }));
});
