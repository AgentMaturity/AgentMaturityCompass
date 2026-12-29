/**
 * Console page basics (LIVE-UX-05). score.html had no viewport meta (it rendered 980 px wide on a phone), no <main> and
 * no way back, and Home's first quick action promised it "runs diagnostics" while the page only lists CLI commands.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import vm from "node:vm";
import { describe, expect, test } from "vitest";
import { serveConsolePath } from "../../src/console/consoleServer.js";

const pages = readdirSync("src/console/pages").filter((file) => file.endsWith(".html"));

describe("every console page", () => {
  test.each(pages)("%s has a viewport meta, lang, a title and a <main>", (file) => {
    const html = readFileSync(`src/console/pages/${file}`, "utf8");
    expect(html).toMatch(/<meta name="viewport" content="width=device-width, initial-scale=1"/);
    expect(html).toMatch(/<html lang="en"/);
    expect(html).toMatch(/<title>[^<]*\S[^<]*<\/title>/);
    expect(html).toMatch(/<main[\s>]/);
  });
});

describe("the scoring commands page", () => {
  const score = readFileSync("src/console/pages/score.html", "utf8");

  test("names Studio, links home first and says where results appear", () => {
    expect(score).toContain("<title>Maturity score · AMC</title>");
    const main = score.slice(score.indexOf('<main id="main">'));
    expect(main.indexOf('<a href="./home">')).toBeGreaterThan(-1);
    expect(main.indexOf('<a href="./home">')).toBeLessThan(main.indexOf("<h2>"));
    expect(main).toContain("Scores run in the terminal; this page lists the commands.");
    // The audit found it sending people to dashboard.html (a stale copy of Home); a saved run shows on the Agent page.
    expect(main).toContain('its result appears on the <a href="./agent">Agent</a> page');
    expect(score).not.toContain("./dashboard");
  });

  test("has the shared tool frame, no emoji and no stale app.js query", () => {
    expect(score).toContain('<body data-look="new" data-page="score">');
    expect(score).not.toContain("<nav>");
    expect(score).toContain('href="./assets/look/tool.css"');
    expect(score).toContain('<div id="app">');
    expect(score).toMatch(/<script type="module" src="\.\/assets\/app\.js"><\/script>/);
    expect(score).not.toContain("20260711a");
    expect(score).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(readFileSync("src/console/assets/app.js", "utf8")).toContain('if (page === "score") return;');
  });

  test("Home's quick action calls it scoring commands, not diagnostics", () => {
    const app = readFileSync("src/console/assets/app.js", "utf8");
    const card = app.match(/<a class="quick-action-card" href="\.\/score\.html">.*?<\/a>/)?.[0] ?? "";
    expect(card).toContain("<em>scoring commands</em>");
    expect(card).not.toContain("run diagnostics");
  });
});

// LIVE-UX-12: one wrong precache path makes cache.addAll reject and the service worker never installs.
describe("service worker precache", () => {
  const worker = readFileSync("src/console/assets/sw.js", "utf8");
  const workerContext = vm.createContext({
    URL, self: { registration: { scope: "http://127.0.0.1/console/" }, addEventListener() {} }
  });

  const entries: string[] = vm.runInContext(`${worker}\nstaticAssets()`, Object.assign(workerContext, {
    importScripts(path: string) {
      expect(path).toBe("./look/noticeWorker.js");
      vm.runInContext(readFileSync("src/console/assets/look/noticeWorker.js", "utf8"), workerContext);
    }
  }));

  test("every precached asset exists", () => {
    const assets = entries.filter((entry) => entry.startsWith("/console/assets/"));
    expect(assets.length).toBeGreaterThan(10);
    expect(new Set(entries).size).toBe(entries.length);
    // Studio serves the built directory, including the generated A4 modules and shared tokens.
    expect(readFileSync("dist/console/assets/sw.js", "utf8")).toBe(worker);
    for (const entry of assets) expect(statSync(`dist${entry}`, { throwIfNoEntry: false })?.isFile(), entry).toBe(true);
    for (const entry of entries) {
      const response = { statusCode: 0, setHeader() {}, end() {} };
      expect(serveConsolePath(entry, response as unknown as ServerResponse), entry).toBe(true);
      expect(response.statusCode, entry).toBe(200);
    }
  });

  test("every page script is available offline", () => {
    const scripts = readdirSync("src/console/assets", { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".js") && name !== "sw.js");
    const cached = new Set(entries);
    expect(scripts.filter((name) => !cached.has(`/console/assets/${name.replaceAll("\\", "/")}`))).toEqual([]);
  });

  test("the shell, sign-in and round-2 modules are precached", () => {
    for (const name of ["assets/focusableScroll.js", "assets/industryPackView.js", "assets/ops.js", "assets/components/claimBadge.js",
      "assets/complianceEvidence.js", "assets/complianceEvidence.css", "compliance",
      "assets/shell.js", "assets/loginView.js"]) expect(entries, name).toContain(`/console/${name}`);
  });

  test("the cache name moved past v12, so upgraded consoles drop the old entries", () => {
    expect(worker).toMatch(/const CACHE_NAME = "amc-console-v(?:1[3-9]|[2-9]\d)";/);
  });
});
