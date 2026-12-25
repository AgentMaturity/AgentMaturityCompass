/// <reference types="node" />
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { allowStudioCors } from "../../src/studio/studioCors.js";
import { openapiGenerateCli, studioApiDocument } from "../../src/studio/openapi.js";

const roots: string[] = [];
const folder = (prefix: string) => { const path = mkdtempSync(join(tmpdir(), prefix)); roots.push(path); return path; };
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const other = "https://reader.invalid";
function check(origin?: string, url?: string, method?: string, host?: string, forwarded = false) {
  const req = new IncomingMessage(new Socket());
  req.headers = { origin, host, "x-forwarded-proto": "https" };
  req.url = url;
  req.method = method;
  const res = new ServerResponse(req);
  const proceed = allowStudioCors(req, res, { host: "localhost", port: 0, corsAllowedOrigins: [other] }, forwarded);
  return { proceed, status: res.statusCode, allowed: res.getHeader("access-control-allow-origin") };
}

test("origin-free callers pass through and malformed origins are denied without credentials", () => {
  expect(check()).toMatchObject({ proceed: true, allowed: undefined });
  expect(check("bad origin")).toMatchObject({ proceed: false, status: 403, allowed: undefined });
  expect(check(other)).toMatchObject({ proceed: true, allowed: other });
  expect(check(other, "/", "OPTIONS")).toMatchObject({ proceed: false, status: 204, allowed: other });
});

test.each(["/leases", "/api/v1/watch/hooks?limit=1"])("connection read %s requires the actual origin", path => {
  expect(check(other, path, "GET", "studio.invalid", true).status).toBe(403);
  expect(check(other, path, "GET", "reader.invalid").status).toBe(403);
  expect(check(other, path, "GET", "reader.invalid", true)).toMatchObject({ proceed: true, allowed: other });
});

test("the CLI writes JSON or the same YAML that Studio serves and can return the spec in memory", () => {
  const dir = folder("studio-spec-");
  const memory = openapiGenerateCli({});
  expect(memory.path).toBeNull();
  expect(memory.spec.openapi).toBe("3.1.0");
  expect(memory.spec.paths).toHaveProperty(["/openapi.yaml"]);
  const out = join(dir, "nested", "spec.json");
  expect(openapiGenerateCli({ out }).path).toBe(out);
  expect(JSON.parse(readFileSync(out, "utf8")).info).toEqual(memory.spec.info);
  const served = studioApiDocument();
  expect(served).toContain("openapi: 3.1.0");
  for (const ext of [".yml", ".yaml"]) {
    const file = join(dir, "spec" + ext);
    openapiGenerateCli({ out: file });
    expect(readFileSync(file, "utf8")).toBe(served);
  }
});

test("credentialed requests require the same scheme or an explicit origin", () => {
  expect(check("http://studio.invalid", "/", "GET", "studio.invalid", true).status).toBe(403);
  expect(check("https://studio.invalid", "/", "GET", "studio.invalid", true).proceed).toBe(true);
  expect(check("https://reader.invalid", "/", "GET", "studio.invalid").proceed).toBe(true);
});
