import { request } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { resolveDashboardFile, serveDashboard, type DashboardServerHandle } from "../src/dashboard/serve.js";

const OUTSIDE_BYTES = "outside-file-bytes-91c2";
const roots: string[] = [];
const servers: DashboardServerHandle[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

/** A workspace with a hand-built dashboard folder and a file beside it that the dashboard must never serve. */
function dashboardFixture(): { workspace: string; outDir: string; outsideFile: string } {
  const workspace = mkdtempSync(join(tmpdir(), "amc-dashboard-folder-"));
  roots.push(workspace);
  const outDir = join(workspace, "dash");
  mkdirSync(join(outDir, "components"), { recursive: true });
  writeFileSync(join(outDir, "index.html"), "<!doctype html><title>index page</title>");
  writeFileSync(join(outDir, "data.json"), JSON.stringify({ agentId: "default", overall: 2, generatedTs: Date.UTC(2026, 4, 22) }));
  writeFileSync(join(outDir, "components", "radar.js"), "export const radar = 1;\n");
  writeFileSync(join(outDir, "page.html"), "<!doctype html><title>extra page</title>");
  const outsideFile = join(workspace, "outside-file.txt");
  writeFileSync(outsideFile, OUTSIDE_BYTES);
  return { workspace, outDir, outsideFile };
}

async function start(fixture: { workspace: string; outDir: string }): Promise<DashboardServerHandle> {
  const server = await serveDashboard({ workspace: fixture.workspace, port: 0, outDir: fixture.outDir });
  servers.push(server);
  return server;
}

/** A raw GET: the request target is sent exactly as written, without the normalization a client library applies. */
function get(port: number, path: string): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET", timeout: 3000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolvePromise({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", rejectPromise);
    });
    req.on("timeout", () => req.destroy(new Error(`no answer for ${path}`)));
    req.on("error", rejectPromise);
    req.end();
  });
}

describe("the dashboard server serves only regular files inside its folder", () => {
  test("a path that names a folder answers 404 and the server keeps answering", async () => {
    const server = await start(dashboardFixture());
    const folder = await get(server.port, "/components");
    expect(folder.status).toBe(404);
    expect((await get(server.port, "/")).status).toBe(200);
  });

  test("a request target the address parser rejects answers 400 and the server keeps answering", async () => {
    const server = await start(dashboardFixture());
    const malformed = await get(server.port, "//[bad");
    expect(malformed.status).toBe(400);
    expect((await get(server.port, "/")).status).toBe(200);
  });

  test("a link inside the folder to a file outside it answers 404 without the outside bytes", async () => {
    const fixture = dashboardFixture();
    symlinkSync(fixture.outsideFile, join(fixture.outDir, "linked-outside.txt"));
    const server = await start(fixture);
    const linked = await get(server.port, "/linked-outside.txt");
    expect(linked.body).not.toContain(OUTSIDE_BYTES);
    expect(linked.status).toBe(404);
  });

  test("a file inside the folder that cannot be read answers 500 and the server keeps answering", async () => {
    const fixture = dashboardFixture();
    const unreadable = join(fixture.outDir, "unreadable.json");
    writeFileSync(unreadable, "{}");
    chmodSync(unreadable, 0o000);
    const server = await start(fixture);
    const response = await get(server.port, "/unreadable.json");
    chmodSync(unreadable, 0o644);
    expect(response.status).toBe(500);
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect((await get(server.port, "/")).status).toBe(200);
  });

  test("the resolver refuses a sibling folder whose name begins with the folder's name and returns a file inside", () => {
    const fixture = dashboardFixture();
    const sibling = `${fixture.outDir}-sibling`;
    mkdirSync(sibling);
    writeFileSync(join(sibling, "secret.json"), OUTSIDE_BYTES);
    expect(resolveDashboardFile(fixture.outDir, "/../dash-sibling/secret.json")).toBeNull();
    expect(resolveDashboardFile(fixture.outDir, "/data.json")?.path).toBe(realpathSync(join(fixture.outDir, "data.json")));
    expect(resolveDashboardFile(fixture.outDir, "/")?.path).toBe(realpathSync(join(fixture.outDir, "index.html")));
  });

  test("a link inside the folder is typed by the name that was asked for", async () => {
    const fixture = dashboardFixture();
    writeFileSync(join(fixture.outDir, "inner.txt"), "<!doctype html><title>linked page</title>");
    symlinkSync(join(fixture.outDir, "inner.txt"), join(fixture.outDir, "view.html"));
    const server = await start(fixture);
    const view = await get(server.port, "/view.html");
    expect(view.status).toBe(200);
    expect(String(view.headers["content-type"])).toContain("text/html");
    expect(String(view.headers["set-cookie"])).toContain("amc_dashboard_cap=");
  });

  test("an API route that takes an id is not answered by the API through the dashboard port", async () => {
    const server = await start(dashboardFixture());
    const response = await get(server.port, "/api/v1/evidence/episodes/some-run");
    expect(response.status).toBe(404);
    expect(String(response.headers["content-type"])).toContain("text/plain");
    expect(response.body).not.toContain('"ok"');
  });

  test("everything an honest user fetches is still served", async () => {
    const fixture = dashboardFixture();
    symlinkSync(join(fixture.outDir, "data.json"), join(fixture.outDir, "linked-data.json"));
    const server = await start(fixture);

    const index = await get(server.port, "/");
    expect(index.status).toBe(200);
    expect(index.body).toContain("index page");
    expect(String(index.headers["set-cookie"])).toContain("amc_dashboard_cap=");
    expect(index.headers["cache-control"]).toBe("no-store");

    const data = await get(server.port, "/data.json");
    expect(data.status).toBe(200);
    expect(JSON.parse(data.body).overall).toBe(2);

    const script = await get(server.port, "/components/radar.js");
    expect(script.status).toBe(200);
    expect(String(script.headers["content-type"])).toContain("text/javascript");

    const page = await get(server.port, "/page");
    expect(page.status).toBe(200);
    expect(page.body).toContain("extra page");

    const markdown = await get(server.port, "/export.md");
    expect(markdown.status).toBe(200);
    expect(markdown.body).toContain("AMC Dashboard Export");

    expect((await get(server.port, "/missing.json")).status).toBe(404);

    const linked = await get(server.port, "/linked-data.json");
    expect(linked.status).toBe(200);
    expect(JSON.parse(linked.body).overall).toBe(2);
  });
});
