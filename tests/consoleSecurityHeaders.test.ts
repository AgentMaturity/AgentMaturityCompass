import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { expect, test } from "vitest";
import { serveConsolePath } from "../src/console/consoleServer.js";

// M6 (2026-11-07 overseer): console responses carried no CSP and no other security headers.
const POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; "
  + "base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

function serve(pathname: string, agent?: string): { status: number; headers: Record<string, string>; body: string } {
  const headers: Record<string, string> = {};
  let body = "";
  const res = { statusCode: 0, setHeader: (name: string, value: string) => { headers[name.toLowerCase()] = value; }, end: (value?: string | Buffer) => { body = String(value ?? ""); } };
  expect(serveConsolePath(pathname, res as unknown as ServerResponse, "/console", agent)).toBe(true);
  return { status: res.statusCode, headers, body };
}

test("console pages, assets and misses carry the security headers", () => {
  for (const [pathname, status] of [["/console/", 200], ["/console/ops", 200], ["/console/assets/app.js", 200],
    ["/console/assets/a4Examples.js", 200], ["/console/assets/a4LocalChecks.js", 200], ["/console/assets/a4RecordHint.js", 200],
    ["/console/assets/a4SentenceHint.js", 200], ["/console/assets/a4RecordHint.ts", 404],
    ["/console/assets/a4LocalChecks.ts", 404], ["/console/assets/a4Examples.d.ts", 404],
    ["/console/missing", 404]] as const) {
    const { status: actual, headers } = serve(pathname);
    expect(actual, pathname).toBe(status);
    expect(headers, pathname).toMatchObject({
      "content-security-policy": POLICY,
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "same-origin"
    });
  }
});

test("an address without a page shows the way home in the look of the other pages", () => {
  const { status, body } = serve("/console/missing");
  expect(status).toBe(404);
  for (const part of ['<body data-look="new">', "<h1>There is no page at this address.</h1>", 'href="./home">Go to Home</a>', 'src="./assets/pageTransition.js"'])
    expect(body).toContain(part);
  for (const [, file] of body.matchAll(/(?:href|src)="\.\/(assets\/[^"]+)"/g)) expect(serve(`/console/${file}`).status, file).toBe(200);
});

test("the checker, whose script stands in the page, may run that script and nothing else", () => {
  const { status, headers, body } = serve("/console/assets/check-evidence.html"), policy = headers["content-security-policy"]!;
  const script = body.split("<script>")[1]!.split("</script>")[0]!;
  expect(status).toBe(200);
  expect(policy).toContain(`script-src 'sha256-${createHash("sha256").update(script).digest("base64")}';`);
  expect(policy).toMatch(/^default-src 'none';/);
  expect(policy).toMatch(/; frame-ancestors 'none'$/);
  expect(headers).toMatchObject({ "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin" });
});

test("old Studio links keep the workspace prefix and only the encoded agent selection", () => {
  for (const path of ["/console/dashboard", "/console/dashboard.html"]) {
    expect(serve(path)).toMatchObject({ status: 308, headers: { location: "./home" } });
  }
  expect(serve("/console/score", "one&next=two")).toMatchObject({
    status: 308, headers: { location: "./agent?agent=one%26next%3Dtwo&tab=score" }
  });
  expect(serve("/console/score").headers.location).toBe("./agent?tab=score");
  expect(serve("/console/score.html").status).toBe(200);
});

test("no console page has an inline script or handler that script-src 'self' would block", () => {
  for (const file of readdirSync("src/console/pages")) {
    const html = readFileSync(`src/console/pages/${file}`, "utf8");
    expect(html.match(/<script(?![^>]*\ssrc=)[^>]*>/gi) ?? [], file).toEqual([]);
    expect(html, file).not.toMatch(/\son[a-z]+\s*=|javascript:/i);
  }
});

// 2026-11-12 go-live smoke: `amc up` prints `/console`; the page's `./assets/...` links then resolved to
// `/assets/...` (401 JSON), so the console rendered unstyled and without its scripts.
test("/console redirects to /console/ so the pages' relative asset links resolve", () => {
  const { status, headers } = serve("/console");
  expect(status).toBe(308);
  expect(headers.location).toBe("console/");
});

test("a reader that copies a Studio stylesheet can still load each of its relative imports", () => {
  for (const file of readdirSync("src/console/assets").filter(name => name.endsWith(".css"))) {
    const sheet = readFileSync(`src/console/assets/${file}`, "utf8");
    for (const [, child] of sheet.matchAll(/@import\s+url\(["']\.\/([^"'()]+\.css)["']\)/g)) {
      for (const url of [`/console/assets/${child}`, `/console/${child}`]) {
        expect(serve(url), url).toMatchObject({ status: 200, headers: { "content-type": "text/css; charset=utf-8" } });
      }
    }
  }
  expect(serve("/console/missing.css").status).toBe(404);
});

test.each(["styles.css", "a4.css"])("serves %s with the theme included even when a reader copies the sheet", file => {
  const path = `/console/assets/${file}`;
  const response = serve(path);
  const original = readFileSync(`src/console/assets/${file}`, "utf8");
  const expected = original.replace(/@import url\("\.\/([a-zA-Z0-9]+\.css)"\);/g, (_line, name) =>
    serve(`/console/assets/${name}`).body);
  expect(response.body).not.toMatch(/@import\s/);
  expect(response.body === expected).toBe(true);
  if (file === "a4.css") expect(response.body).toContain(".a4-hub");
});
