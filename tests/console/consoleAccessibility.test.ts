import { readdirSync, readFileSync } from "node:fs";
import { AxeBuilder } from "@axe-core/playwright";
import { test, expect } from "vitest";
import { CANONICAL_NAV } from "../../src/console/assets/shell.js";
import { clearAgentMarkersForTest } from "../helpers/agentMarkers.js";
import { FakeDocument } from "./fakeDom.js";
import { checkPageMarkup } from "./pageAccessibility.js";
import { withStudio } from "./withStudio.js";

// A new owner's next step must be in the page itself. A global help or menu link is insufficient.
const firstSteps = new Map([
  ["home", "a#homeRunTile[href='./example']"],
  ["chat", "textarea#c-in:enabled"],
  ["a4", "button[data-a4-q-next]:enabled"],
  ["agent", "button#agentRunScore:enabled"],
  ["approvals", "button#approvalShowAll:enabled"],
  ["evidence", "a.btn.go[href='./a4?try=1']"],
  ["industrypacks", "button[data-station='']:enabled"],
  ["runtime", "code:has-text('amc connect --agent=')"],
]);
const routes = readdirSync("src/console/pages").filter(file => file.endsWith(".html")).sort();
test.each(routes)("%s has one title heading, ordered sections and named controls before scripts run", file => {
  const doc = new FakeDocument();
  doc.body.innerHTML = readFileSync(`src/console/pages/${file}`, "utf8").replace(/<!--[\s\S]*?-->/g, "");
  checkPageMarkup(doc.body);
});

test("the browser gate includes all console pages and the four mobile journeys", () => {
  expect(routes.length).toBeGreaterThanOrEqual(73);
  expect(routes).toEqual(expect.arrayContaining(["home.html", "a4.html", "evidence.html", "users.html"]));
  const primary = CANONICAL_NAV.filter(link => !("group" in link && link.group) && !("person" in link && link.person))
    .map(link => link.href.replace(/^\.\//, "").replace(/\.html$/, ""));
  expect([...firstSteps.keys()].sort()).toEqual(primary.sort());
  expect(routes).toEqual(expect.arrayContaining(primary.map(name => name + ".html")));
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("every Studio route passes axe and mobile controls are large enough", async () => {
  const { errors } = await import("@playwright/test");
  clearAgentMarkersForTest(); // Studio serves a person here, even when a coding agent starts Vitest.
  await withStudio(async (page, base) => {
    const failures: string[] = [];
    const location = () => new URL(page.url()).pathname;
    const streams = new Set<import("@playwright/test").Request>();
    const outgoing = new WeakSet<import("@playwright/test").Request>();
    const visit = (file: string) => {
      // WebKit reports close() in the departing page's pagehide handler as cancellation.
      // Only previously opened 200 event streams qualify, never a failed connection.
      for (const request of streams) outgoing.add(request);
      streams.clear();
      return page.goto(base + "/console/" + file);
    };
    page.on("console", msg => {
      if (msg.type() === "error") failures.push(location() + " console " + msg.text().slice(0, 160));
    });
    page.on("response", response => {
      if (response.status() >= 400) failures.push(location() + " " + response.status() + " " + new URL(response.url()).pathname);
      if (response.url() === base + "/events/org" && response.status() === 200 &&
          response.headers()["content-type"]?.startsWith("text/event-stream")) streams.add(response.request());
    });
    page.on("requestfailed", request => {
      const error = request.failure()?.errorText;
      if (outgoing.has(request) && error === "cancelled") return;
      failures.push(location() + " " + new URL(request.url()).pathname + " " + error);
    });
    page.on("pageerror", error => failures.push(new URL(page.url()).pathname + " " + (error.stack ?? error.message).slice(0, 380)));
    async function checkView(file: string, step?: string) {
      if (step) {
        // A quiet network can precede the first action. Use withStudio's bounded page timeout.
        try {
          await page.locator("main").locator(step).first().waitFor({ state: "visible" });
        } catch (error) {
          if (!(error instanceof errors.TimeoutError)) throw error;
          failures.push(file + " missing first step " + step);
        }
      }
      const { violations } = await new AxeBuilder({ page }).analyze();
      for (const rule of violations) {
        if (!["serious", "critical"].includes(rule.impact ?? "") && !/^(landmark-|heading-order)/.test(rule.id)) continue;
        failures.push(file + " " + rule.id + " " + rule.nodes.slice(0, 6).map(n => n.target.join(" ")).join(", "));
      }
      console.log("axe", file, failures.length);
    }
    async function checkTargets(name: string) {
      const small = await page.locator("a[href], button, select, input, textarea, summary, [role=button], [tabindex='0']").evaluateAll(nodes =>
        nodes.flatMap(el => {
          // A4's visually hidden radio delegates taps to the whole visible card. Measure that actual target.
          const card = el.matches('input[type="radio"]') ? el.closest("label.picture-card") : null;
          const box = (card ?? el).getBoundingClientRect();
          if (!box.height || !box.width || getComputedStyle(el).visibility !== "visible" || (box.height >= 24 && box.width >= 24)) return [];
          return [el.tagName + "#" + el.id + "." + el.className + " " + Math.floor(box.width) + "x" + Math.floor(box.height)];
        }));
      if (small.length) failures.push(name + " mobile " + [...new Set(small)].join(", "));
    }
    for (const file of routes) {
      const response = await visit(file);
      if (!response?.ok()) { failures.push(file + " HTTP " + response?.status()); continue; }
      await page.waitForLoadState("networkidle");
      const actual = new URL(page.url()).pathname.replace(/\.html$/, "");
      // Dashboard is the documented permanent redirect to Home. Extensionless score redirects to My agent.
      const expected = "/console/" + (file === "dashboard.html" ? "home" : file === "native-tasks.html" ? "chat" : file.slice(0, -5));
      if (actual !== expected) failures.push(file + " unexpected destination " + actual);
      const step = file === "a4.html" ? "button#saveFirstRules:enabled" : firstSteps.get(file === "native-tasks.html" ? "chat" : file.slice(0, -5));
      await checkView(file, step);
    }
    await page.setViewportSize({ width: 375, height: 812 });
    for (const name of ["evidence", "users", "a4", "home"]) {
      await visit(name);
      await page.waitForLoadState("networkidle");
      await checkTargets(name);
      if (name === "a4") {
        // The direct API starts with no approval policy. Check the owner setup as well as the project form.
        await page.locator("main button#saveFirstRules").click();
        await page.locator("main button[data-a4-q-next]:enabled").first().waitFor({ state: "visible", timeout: 20_000 });
        await page.waitForLoadState("networkidle");
        await checkTargets("a4 after setup");
        await checkView("a4 after setup", firstSteps.get("a4"));
      }
    }
    for (const failure of failures) console.error("DEFECT", failure);
    expect(failures).toEqual([]);
  }, "allow"); // Playwright's worker-blocking script reads navigator.serviceWorker inside the sandboxed report iframe.
}, 600_000);
