import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { screen, press, data, ok } from "./selfBrowser.js";

test("the profile uses the frame", () => {
  expect(readFileSync("src/console/pages/profile.html", "utf8")).toContain("./assets/profile.js");
});

screen("profile", ".y-badge", () => {
  const me = { userId: "owner", username: "owner", roles: ["OWNER"], issuedTs: 0, createdTs: 1, fullName: "" };
  let sessions = [true,false,false].map((here,i) => ({ here, since: i, until: i + 60000, id: String(i).repeat(64) }));
  return { me, instead(path, method) {
    if (path === "/pair/create" && method === "POST") return ok({ mode: "LAN_LOGIN", pairingId: "stand-in",
      expiresTs: Date.now() + 600000, code: String(Math.floor(1e8 + Math.random() * 1e8)) });
    if (path === "/auth/sessions") return ok(sessions);
    if (path === "/auth/logout" && method === "POST") {
      sessions = sessions.slice(0,-1);
      return ok({ ok: true, ended: 1 });
    }
    if (path === "/users/full-name") {
      me.fullName = "Jo Kay";
      return ok({ user: me, auditEventId: "record" });
    }
    if (path === "/api/v1/about-you") return data({ lines: [], allowed: true, on: true });
    if (path === "/api/v1/about-you/used") return data({ chats: [] });
    if (path === "/api/v1/native-tasks/options") return data({ providers: [
      { id: "anthropic", local: false, credential: { configured: true, ref: "anthropic", source: "file" }, model: "required" }
    ] });
    return false;
  } };
}, async ({ page }) => {
  const [pair] = await Promise.all([page.waitForRequest(r => r.url().endsWith("/pair/create")), press(page, "Create pairing code")]);
  expect(pair.postDataJSON()).toEqual({ ttlSeconds: 600 });
  const dialog = page.getByRole("dialog", { name: "Pair another device" });
  await dialog.getByText(/It expires on/).waitFor();
  expect(await dialog.locator("strong").count()).toBe(1);
  await press(page, "Done");
  await page.locator("#pop strong").waitFor({ state: "detached" });
  await press(page, "Set my name for signatures");
  await page.getByText(/only once/).waitFor();
  await page.fill("#signatureName", "Jo Kay");
  // For five seconds after its own save the page says nothing about a change.
  await expect.poll(async () => {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("amc-house-changed", { detail: { type: "USERS_CHANGED" } })));
    return page.locator("#toast").innerText();
  }, { timeout: 20_000, interval: 500 }).toContain("This changed. Look again.");
  expect(await page.inputValue("#signatureName")).toBe("Jo Kay");
  await press(page, "Save my name");
  await page.locator(".y-badge").getByText("Jo Kay").waitFor();
  const [one] = await Promise.all([page.waitForRequest(r => r.url().endsWith("/auth/logout")),
    page.getByRole("button", { name: "End it" }).last().click()]);
  expect(one.postDataJSON()).toEqual({ id: "2".repeat(64) });
  await page.locator("#main").getByText("This sign-in has ended.").waitFor();
  const [others] = await Promise.all([page.waitForRequest(r => r.url().endsWith("/auth/logout")), press(page, "End all the others")]);
  expect(others.postDataJSON()).toEqual({ everywhere: true });
  await page.locator("#main").getByText("All other sign-ins have ended.").waitFor();
  await page.getByText("Anthropic", { exact: true }).waitFor();
  await press(page, "Change it");
  const password = page.getByRole("dialog", { name: "Change your password" });
  await password.getByLabel("The password you have now").waitFor();
  expect(await password.getByLabel("Your new password (at least 12 characters)").getAttribute("minlength")).toBe("12");
  await password.getByLabel("The six numbers from your phone").waitFor();
  await password.getByText("amc user password owner --spare-code", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await press(page, "How to use another phone");
  await page.getByText(/The old phone stops working/).waitFor();
  await press(page, "Sign out now");
  await page.waitForURL(/\/login$/);
}, async page => {
  await page.locator(".y-session").filter({ hasText: "This window" }).getByRole("button", { name: "End it" }).click();
  await page.waitForURL(/\/login/);
  expect((await page.request.get(new URL("/auth/me", page.url()).href)).status()).toBe(401);
});
