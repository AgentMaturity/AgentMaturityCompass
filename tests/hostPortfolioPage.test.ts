import { hostFixtureLogin } from "./helpers/ownerFactor.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createHostUser, createWorkspaceRecord, initHostDb } from "../src/workspaces/hostDb.js";
import { startWorkspaceRouter } from "../src/workspaces/workspaceRouter.js";

// LIVE-RUNTIME-15: the page of a company runs no inline script, carries the console CSP and gets every file it loads. A
// workspace name is data (what the page makes of it: tests/console/look/loginView.test.ts).
const roots: string[] = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("host portfolio page", () => {
  test("the sign-in page of the console, no inline script, the console CSP, every file it asks for, and names served as data", async () => {
    const hostDir = mkdtempSync(join(tmpdir(), "amc-host-page-"));
    roots.push(hostDir);
    initHostDb(hostDir);
    createHostUser({ hostDir, username: "admin", password: "admin-pass-123", isHostAdmin: true });
    createWorkspaceRecord({ hostDir, workspaceId: "ws-x", name: "<img src=x onerror=1>" });
    const router = await startWorkspaceRouter({ hostDir, host: "127.0.0.1", port: 0 });
    closers.push(() => router.close());
    const base = `http://127.0.0.1:${router.port}`;

    const page = await fetch(`${base}/host/console/host.html`);
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(html).toContain('<script type="module" src="./assets/login.js"></script>');
    expect(html.match(/<script(?![^>]*\bsrc=)[^>]*>/g)).toBeNull();
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");

    // Each script and style, and what those import in turn. One that the host does not serve would leave the page waiting.
    const seen = new Set<string>(), open = [...html.matchAll(/(?:src|href)="(\.\/assets\/[^"]+\.(?:js|css))"/g)].map(([, path]) => new URL(path!, page.url).href);
    for (let url = open.pop(); url; url = open.pop()) {
      if (seen.has(url)) continue;
      seen.add(url);
      const file = await fetch(url), text = await file.text();
      expect(file.status, url).toBe(200);
      for (const [, path] of text.matchAll(/(?:^import\b[^"';]*|\bfrom\s+|@import\s+(?:url\()?)["'](\.[^"']+)["']/gm)) open.push(new URL(path!, url).href);
    }
    expect(seen.size).toBeGreaterThan(20);
    for (const path of ["assets/nothing.js", "assets/..%2f..%2fconsoleServer.js", "assets/%2e%2e/pages/home.html"])
      expect((await fetch(`${base}/host/console/${path}`)).status, path).toBe(404);

    const login = await fetch(`${base}/host/api/login`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "admin-pass-123", ...hostFixtureLogin(hostDir) }) });
    const cookie = String(login.headers.get("set-cookie") ?? "").split(";", 1)[0]!;
    const list = await (await fetch(`${base}/host/api/workspaces`, { headers: { cookie } })).json() as { workspaces: Array<{ workspaceId: string; name: string }> };
    expect(list.workspaces.find((row) => row.workspaceId === "ws-x")?.name).toBe("<img src=x onerror=1>");
  }, 60_000);
});
