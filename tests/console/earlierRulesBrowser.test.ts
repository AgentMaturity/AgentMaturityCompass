import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { BUSY_MAC, pageIsThere, startBrowser, withLook } from "./look/standIn.js";

pageIsThere("chat");
const review = "Review working rules", ask = "Ask an owner to review the working rules.";
const url = "./agent-rules?agent=default";
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
  test.each([false, true])("an owner can review the working rules from an earlier folder (firewall on: %s)", async enabled => {
    const { withStudio } = await import("./withStudio.js");
    const { writeRuntimeFirewallPolicy } = await import("../../src/runtime/firewall.js");
    const { initApprovalPolicy } = await import("../../src/approvals/approvalPolicyEngine.js");
    const { addUser } = await import("../../src/auth/authApi.js");
    await withStudio(async (page, base, workspace) => {
      initApprovalPolicy(workspace);
      if (enabled) writeRuntimeFirewallPolicy({ workspace, mode: "warn" });
      const chat = base + "/console/chat?chat=new";
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(chat);
      const start = page.locator(".c-start");
      const link = start.getByRole("link", { name: review });
      await link.waitFor();
      expect(await link.getAttribute("href")).toBe(url);
      expect(await start.innerText()).toContain("rules of an earlier AMC");
      await page.locator('[data-act="may"]').click();
      const folder = page.locator('#pop [data-val="folder"]');
      if (enabled) {
        expect(await folder.innerText()).toContain("./workspace/");
        expect(await folder.innerText()).toContain("tries out");
        const box = page.locator("#pop"), copy = box.locator('[data-act="copy-folder"]');
        expect(await copy.innerText()).toContain((await folder.innerText()).split("\n").at(-1));
        await copy.click(); // this folder has no Git, and a copy would not help here
        await box.getByText("in one place at most").waitFor();
        expect(await box.innerText()).not.toContain("Git");
        expect(await box.getByRole("link", { name: review }).getAttribute("href")).toBe(url);
      } else expect(await folder.isDisabled()).toBe(true);
      await page.keyboard.press("Escape");

      await page.locator("#s-tile-enforce").click();
      const card = page.getByRole("region", { name: "Enforce", exact: true });
      await card.getByRole("link", { name: review }).waitFor();
      expect(await card.locator(".actions a").first().getAttribute("href")).toBe(url);
      await card.getByRole("link", { name: review }).click();
      await page.getByRole("button", { name: review, exact: true }).click();
      await page.getByRole("button", { name: "Sign and switch on" }).waitFor();
      await page.getByRole("button", { name: "Cancel", exact: true }).click();

      await page.goto(base + "/console/settings");
      await page.locator("#set-over summary").click();
      const findings = page.locator("#set-over");
      expect(await findings.getByRole("link", { name: review }).getAttribute("href")).toBe(url);
      expect(await findings.locator("li").count()).toBeLessThanOrEqual(5);
      await page.goto(base + "/console/ai-rules");
      expect(await page.getByRole("link", { name: review }).getAttribute("href")).toBe(url);

      const username = "reader", password = randomUUID();
      addUser({ workspace, username, password, roles: ["OPERATOR"] });
      await page.context().clearCookies();
      expect((await page.request.post(base + "/auth/login", { data: { username, password } })).status()).toBe(200);
      await page.setViewportSize({ width: 1024, height: 768 });
      await page.goto(chat);
      await start.getByText(ask, { exact: false }).waitFor();
      expect(await link.count()).toBe(0);
    });
  }, BUSY_MAC);

  test("a file refusal leads to the review while the steps stay folded", async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, answers, console: base }) => {
        answers.chat.folder = true;
        const chat = answers.chat.add(["Write notes.txt", "The file did not change."], { tools: "workspace", toolsDigest: "f".repeat(64) });
        chat.events = [chat.events[0]!, { kind: "tool", cursor: 2, toolCallId: "file", text: "fs.write", evidence: "committed" },
          { kind: "tool-update", cursor: 3, toolCallId: "file", text: "[amc] guard denied: path './notes.txt' not in allowlist",
            refused: { by: "rule" }, status: "failed", evidence: "committed" },
          { ...chat.events[1]!, cursor: 4 }];
        chat.view = { ...chat.view, nextCursor: 4 };
        await page.route("**/native-tasks/options?*", async route => {
          const response = await route.fetch(), body = await response.json();
          await route.fulfill({ response, json: { ...body, data: { ...body.data, earlier: "The AI can read files only in ./workspace/.", earlierPaths: true } } });
        });
        await page.goto(base + "/chat?chat=" + chat.view.taskId);
        const answer = page.locator(".c-say");
        await answer.getByText("1 step · 1 not allowed", { exact: true }).waitFor();
        await answer.getByRole("link", { name: review }).waitFor();
        expect(await answer.locator("details[open] ol.c-work").count()).toBe(0);
      });
    } finally { await browser.close(); }
  }, BUSY_MAC);
}
