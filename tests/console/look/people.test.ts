import { expect, test } from "vitest";
import { screen, press, ok, data } from "./selfBrowser.js";
import { OWNER } from "./standIn.js";
import { password } from "../../../src/console/assets/people/facts.js";

test("the person menu links to the existing Users address", async () => {
  const { readFileSync } = await import("node:fs");
  expect(readFileSync("src/console/assets/look/menus.js", "utf8")).toContain("./users");
});

screen("users", "#userRows tr", () => {
  const users = [{ ...OWNER, status: "ACTIVE", createdTs: 1 }];
  return { instead(path, method) {
    if (path === "/users") return ok({ users });
    if (path === "/status") return ok({ studio: { host: "127.0.0.1" } });
    if (path === "/api/v1/console/house-rules") return data({ approvals: { state: "signed", kinds: {
      WRITE_HIGH: { votes: 2, minutes: 15, roles: ["OWNER","APPROVER"], twoPeople: true }
    } } });
    if (path === "/api/v1/a4/options") return data({ workspace: { readOnly: false, start: { people: users.length } } });
    if (path === "/api/v1/a4/people" && method === "POST") {
      const next = { username: "rosa.lind", fullName: "Rosa Lind", userId: "two", roles: ["APPROVER","AUDITOR"], createdTs: 2, status: "ACTIVE" };
      users.push(next);
      return { status: 201, body: { ok: true, data: { memberAdded: false,
        user: { username: next.username, userId: next.userId, created: true, workspaceRoles: next.roles },
        firstPassword: password(), notes: ["Give the password in person."] } } };
    }
    if (path === "/users/password" && method === "POST") return ok({ user: users[1], auditEventId: "record" });
    if (path === "/users/revoke") {
      users[1]!.status = "REVOKED";
      return ok({ user: users[1] });
    }
    return false;
  } };
}, async ({ page }) => {
  expect(await page.locator(".y-free").count()).toBe(2);
  await press(page, "Invite someone");
  await page.fill("#yName", "Rosa Lind");
  expect(await page.inputValue("#yLogin")).toBe("rosa.lind");
  await page.locator("#both").check();
  await Promise.all([
    page.waitForRequest(req => req.url().endsWith("/api/v1/a4/people") && req.postDataJSON().workspaceRoles.includes("AUDITOR") && req.postDataJSON().fullName === "Rosa Lind"),
    press(page, "Make the first password")
  ]);
  await page.locator(".y-ticket").waitFor();
  await page.locator("#inviteAddress").getByText(/On this computer/).waitFor();
  await page.keyboard.press("Escape");
  await page.getByText("Two people.").waitFor();
  await page.locator(".y-ticket").waitFor({ state: "detached" }); // the first password leaves the page with the box
  await page.getByText("Two people say yes to bigger changes.").waitFor();
  await page.locator(".y-bar").getByText("New password").click();
  await page.getByText(/the other owners who set the new password/).waitFor();
  expect(await page.locator("#phoneCode").isVisible()).toBe(false);
  const chosen = password();
  await page.fill("#newPassword", chosen);
  await press(page, "Next");
  await page.fill("#phoneCode", "123456");
  const [reset] = await Promise.all([page.waitForRequest(req => req.url().endsWith("/users/password")), press(page, "Save the new password")]);
  expect(reset.postDataJSON()).toEqual({ username: "rosa.lind", password: chosen, oneTimeCode: "123456" });
  await page.locator("#main").getByText(/New password saved for rosa.lind/).waitFor();
  await page.locator(".y-bar").getByText("Take rosa.lind out").click();
  await page.getByRole("dialog").getByText("Take rosa.lind out", { exact: true }).click();
  await page.getByText("Taken out").waitFor();
}, async page => {
  await press(page, "Invite someone");
  const first = page.locator("#signatureName, #yLogin");
  await first.waitFor();
  if (await page.locator("#signatureName").count()) await press(page, "Invite without setting my name");
  await page.locator("#yLogin").waitFor();
  await page.keyboard.press("Escape");
});
