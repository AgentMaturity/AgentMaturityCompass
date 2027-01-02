import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { addUser } from "../../../src/auth/authApi.js";
import { passportCreateForApiAsync, passportPolicyForApiAsync } from "../../../src/passport/passportApi.js";
import { sha256Hex } from "../../../src/utils/hash.js";
import { lockVault, unlockVault } from "../../../src/vault/vault.js";
import { clearAgentMarkersForTest } from "../../helpers/agentMarkers.js";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, picture } from "./standIn.js";

/** The page Chat in the real Studio, after a real sign-in, beside other pages. The other files use a stand-in server. */
const NEW_PAGE = "src/console/pages/chat.html";

test("the page asks for the four sheets of the frame, then for the parts, then for its own", () => {
  const sheets = [...readFileSync(NEW_PAGE, "utf8").matchAll(/look\/([\w/]+)\.css/g)].map(([, name]) => name);
  expect(sheets.slice(0, 4)).toEqual(["tokens", "base", "frame", "boxes"]);
  const own = sheets.slice(4).findIndex((name) => !name!.startsWith("parts/")) + 4;
  expect(sheets.slice(4, own).length).toBeGreaterThan(0);
  expect(sheets.slice(own)).toEqual(expect.arrayContaining(["chat", "work"]));
  expect(sheets.slice(own).some((name) => name!.startsWith("parts/"))).toBe(false);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Chat in the real Studio", { timeout: BUSY_MAC }, () => {
  const watch = (page: Page): string[] => {
    const trouble: string[] = [];
    page.on("pageerror", (error) => trouble.push(`error: ${error.message}`));
    page.on("console", (message) => {
      // The helper blocks service workers, and Playwright says so on every old page.
      const known = message.text().includes("blocked by Playwright");
      if (["error", "warning"].includes(message.type()) && !known) trouble.push(`${message.type()}: ${message.text()}`);
    });
    page.on("response", (response) => { if (response.status() >= 400) trouble.push(`${response.status()} ${new URL(response.url()).pathname}`); });
    return trouble;
  };
  /** What a person sees of a page: is its main part there, and is it not left half faded? */
  const seen = (page: Page) => page.evaluate(() => {
    const main = document.querySelector<HTMLElement>("main")!;
    const box = main.getBoundingClientRect();
    return {
      theme: document.documentElement.dataset.theme,
      menu: Boolean(document.querySelector(".nav a[href='./chat'], nav a[href='./chat']")?.checkVisibility()),
      main: box.width > 300 && box.height > 200 && main.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    };
  });

  // The suite itself may run under a coding agent, and an agent may not start the person's own programs.
  beforeEach(() => clearAgentMarkersForTest());

  test("draws the frame and nothing of the old page, and every request gets its answer", () => withStudio(async (page, base) => {
    const trouble = watch(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/console/chat`);
    await page.locator("#c-in").waitFor();
    await page.waitForLoadState("networkidle");
    expect(await page.title()).toBe("Chat · AMC");
    const parts = (selector: string) => page.locator(selector).evaluateAll((all) => all.map((element) => element.id || element.classList[0] || element.tagName));
    expect(await parts("body > *:not(script)")).toEqual(["skip", "world", "pop", "toast", "live"]);
    expect(await parts(".world > *")).toEqual(["sky", "field", "top", "main", "tabs"]);
    expect(await parts("main > *")).toEqual(["stop-band", "page"]);
    expect(await page.locator(".stop-band").isVisible()).toBe(false); // nothing is stopped in a new workspace
    expect(await page.locator(".me").innerText()).toBe("O");
    expect(await page.locator(".count").count()).toBe(0); // nothing waits in a new workspace
    expect(trouble).toEqual([]);
    await picture(page, "studio-1440-light");
  }));

  test("from an expert page to Chat and back: the look stays, the menu leads there, and nothing stays faded", () => withStudio(async (page, base) => {
    const trouble = watch(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => localStorage.setItem("amc-theme", "light"));
    await page.goto(`${base}/console/score.html`);
    await page.locator("nav a[href='./chat']").first().click();
    await page.waitForURL(/\/console\/chat$/);
    await page.locator("#c-in").waitFor();
    await expect.poll(() => seen(page)).toEqual({ theme: "light", menu: true, main: true });
    expect(await page.locator("#c-in").evaluate((field) => field === document.activeElement)).toBe(true);

    await page.locator(".nav").getByRole("link", { name: "Agents" }).click();
    await page.waitForURL(/\/console\/fleet$/);
    await expect.poll(() => seen(page)).toEqual({ theme: "light", menu: true, main: true });
    await page.locator("link[href='./assets/look/agents.css']").waitFor({ state: "attached" });
    await page.locator(".a-page h1").waitFor();

    await page.goBack();
    await page.waitForURL(/\/console\/chat$/);
    await expect.poll(() => seen(page)).toEqual({ theme: "light", menu: true, main: true });
    await expect.poll(() => page.locator("h1").innerText()).toBe("What do you need?");
    await page.goBack();
    await page.waitForURL(/\/console\/score\.html$/);
    await expect.poll(() => seen(page)).toEqual({ theme: "light", menu: true, main: true });
    expect(trouble).toEqual([]);
  }));

  test("a page keeps AMC in the browser once, when it stands, and only for a person who signed in", () => withStudio(async (page, base) => {
    const asked: string[] = [];
    await page.exposeFunction("asksToKeep", (line: string) => { asked.push(line); });
    await page.addInitScript(() => {
      Object.defineProperty(Notification, "permission", { get: () => "granted" }); // notices need the same worker
      navigator.serviceWorker.register = (script, { scope } = {}) => {
        const early = document.querySelector(".wait-note, #app[inert]");
        return (window as unknown as { asksToKeep(line: string): Promise<never> }).asksToKeep(`${location.pathname.split("/").at(-1)}: ${script} for ${scope}${early ? ", too early" : ""}`);
      };
    });
    /** What a page asked for until it was quiet. */
    const open = async (name: string, end = name) => {
      asked.length = 0;
      await page.goto(`${base}/console/${name}`);
      await page.waitForURL(`${base}/console/${end}`);
      await page.waitForLoadState("networkidle");
      return asked;
    };
    for (const name of ["home", "chat", "evidence", "score.html", "evolve"]) expect(await open(name)).toEqual([`${name}: ./assets/sw.js for ./`]);

    // "Try again" opens the same page once more. The browser was asked already.
    await page.route("**/api/v1/folders", route => route.fulfill({ status: 500, json: { error: "made up" } }), { times: 1 });
    await open("folders");
    await page.locator(".trouble").getByRole("button", { name: "Try again" }).click();
    await page.getByRole("heading", { level: 1, name: "Folders" }).waitFor();
    await page.locator(".trouble").waitFor({ state: "detached" });
    await page.waitForLoadState("networkidle");
    expect(asked).toEqual(["folders: ./assets/sw.js for ./"]);

    // In a new browser the usual page only leads to the one that this person chose to begin with.
    await page.evaluate(() => { localStorage.clear(); });
    await page.route("**/auth/me", async route => {
      const answer = await route.fetch();
      await route.fulfill({ response: answer, json: { ...await answer.json(), settings: { "start.page": "approvals" } } });
    });
    expect(await open("", "approvals")).toEqual(["approvals: ./assets/sw.js for ./"]);

    await page.context().clearCookies();
    for (const [name, there] of [["chat", "#shellNotice"], ["score.html", "#shellNotice"], ["login", "#loginUser"]] as const) {
      expect(await open(name), name).toEqual([]);
      expect(await page.locator(there).isVisible(), name).toBe(true);
    }
  }));

  test("when AMC has stopped, Chat still opens for a person who opened nothing else before, and says what is wrong", () => withStudio(async (page, base) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/console/`);
    await page.waitForURL(`${base}/console/chat?chat=new`);
    await page.locator("#c-in").waitFor();
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state), { timeout: 20_000 }).toBe("activated");
    await page.context().setOffline(true);
    await page.reload();
    await page.getByText("AMC is not running.").waitFor();
    expect([await page.title(), await page.locator(".nav [aria-current=page]").innerText()]).toEqual(["Chat · AMC", "Chat"]);
    expect(await page.locator(".nav").getByRole("link").count()).toBe(6);
    await expect.poll(() => seen(page)).toEqual({ theme: "light", menu: true, main: true });
    await picture(page, "studio-stopped-1440-light");
  }, "allow"));

  test("Sign out ends the sign-in on the server, and Chat then says so", () => withStudio(async (page, base) => {
    await page.goto(`${base}/console/chat`);
    await page.locator("#c-in").waitFor();
    await page.locator(".me").click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(/\/console\/login/);
    expect((await page.request.get(`${base}/auth/me`)).status()).toBe(401);
    await page.goto(`${base}/console/chat`);
    await page.getByText("You are signed out.").waitFor();
    expect(await page.locator("#c-in").count()).toBe(0);
  }));

  test("sign-in explains how to open the keys and reaches Chat after AMC gets its passphrase", () => withStudio(async (page, base, workspace) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const password = crypto.randomUUID(), passphrase = process.env.AMC_VAULT_PASSPHRASE!;
    addUser({ workspace, username: "alex", roles: ["OPERATOR"], password });
    await page.context().clearCookies();
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    lockVault(workspace);
    await page.goto(`${base}/console/login?next=chat`);
    await page.locator("#loginUser").fill("alex");
    const field = page.locator("#loginPass");
    await field.fill(password);
    await page.locator("#loginBtn").click();
    const problem = page.locator("#ownerError");
    await problem.waitFor();
    expect(await problem.innerText()).toBe("AMC holds no passphrase now, so nobody can sign in. Whoever started AMC stops it and starts it again with: amc up");
    expect((await field.inputValue()).length).toBe(0);
    expect((await page.request.get(base + "/auth/me")).status()).toBe(401);

    unlockVault(workspace, passphrase);
    await field.fill(password);
    await page.locator("#loginBtn").click();
    await page.waitForURL("**/console/chat");
    await page.locator("#c-in").waitFor();
    const person = await (await page.request.get(base + "/auth/me")).json() as { username: string; roles: string[] };
    expect([person.username, person.roles]).toEqual(["alex", ["OPERATOR"]]);
  }));

  test("an owner saves one passport beside Chat and sees where to find the file", () => withStudio(async (page, base, workspace) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await passportPolicyForApiAsync(workspace);
    const made = await passportCreateForApiAsync({ workspace, scopeType: "AGENT", scopeId: "default" });
    await page.goto(`${base}/console/chat`);
    await page.locator("#s-tile-passport").click();
    const card = page.getByRole("region", { name: "Passport", exact: true });
    const files: string[] = [];
    page.on("download", file => files.push(file.suggestedFilename()));
    const [file] = await Promise.all([page.waitForEvent("download"), card.getByRole("button", { name: "Save the file" }).click()]);
    expect(sha256Hex(readFileSync(await file.path()))).toBe(made.sha256);
    await card.getByText("Saved default.amcpass to your downloads. You can give it to somebody else.", { exact: true }).waitFor();
    expect(files).toEqual(["default.amcpass"]);
  }));
});
