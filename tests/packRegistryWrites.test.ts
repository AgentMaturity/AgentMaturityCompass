import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { packInitCli, packPublishCli, packRegistryServeCli } from "../src/packs/packCli.js";
import { FileSystemPackRegistryStorage, PackRegistryServer, registryHostMatches } from "../src/packs/packRegistry.js";

test("HTTP permits omission of port 80 only for the configured host", () => {
  for (const host of ["127.0.0.1", "[::1]", "localhost"]) {
    expect(registryHostMatches(host, host + ":80")).toBe(true);
    expect(registryHostMatches(host + ":80", host + ":80")).toBe(true);
    expect(registryHostMatches(host, host + ":8080")).toBe(false);
    expect(registryHostMatches(host + ".invalid", host + ":80")).toBe(false);
    expect(registryHostMatches("user@" + host + ":80", host + ":80")).toBe(false);
  }
});

const token = randomBytes(32).toString("hex");
const authorized = { Authorization: `Bearer ${token}`, "content-type": "application/json" };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

function fixture() {
  const workspace = mkdtempSync(join(tmpdir(), "amc-pack-write-"));
  const packDir = join(workspace, "risk-review");
  expect(packInitCli({ directory: packDir, name: "risk-review" }).success).toBe(true);
  return { workspace, packDir };
}

function headersOnly(url: string, headers: Record<string, string>, method = "PUT") {
  return new Promise<number | undefined>((resolve, reject) => {
    const req = request(url, { method, headers, signal: AbortSignal.timeout(4000) }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    req.on("error", reject);
    req.flushHeaders();
  });
}

test("only the configured host and publisher can add a bounded, new version", async () => {
  const { workspace, packDir } = fixture();
  vi.stubEnv("AMC_PACK_PUBLISH_TOKEN", token);
  const { server, url } = await packRegistryServeCli({ workspace, port: 0 });
  try {
    const endpoint = url + "/risk-review";
    const read = await fetch(url);
    expect(read.status).toBe(200);
    expect.soft(read.headers.has("access-control-allow-origin")).toBe(false);
    const unauthenticated = await fetch(endpoint, { method: "PUT", body: "invalid" });
    expect.soft(unauthenticated.status).toBe(401);
    expect.soft(unauthenticated.headers.has("access-control-allow-origin")).toBe(false);
    expect.soft((await fetch(endpoint, { method: "PUT", body: "invalid", headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect.soft(await headersOnly(url, { host: "wrong.invalid" }, "GET")).toBe(403);
    expect.soft((await fetch(endpoint, { method: "PUT", body: "invalid", headers: { ...authorized, origin: "https://wrong.invalid" } })).status).toBe(403);
    expect(await headersOnly(endpoint, { "content-length": "50000000" })).toBe(401);
    expect(await headersOnly(endpoint, { ...authorized, "content-length": "50000000" })).toBe(413);
    const streamed = new Promise<number | undefined>((resolve, reject) => {
      const req = request(endpoint, { method: "PUT", headers: authorized }, response => {
        response.resume();
        resolve(response.statusCode);
      });
      req.on("error", reject);
      const chunk = Buffer.alloc(1024 * 1024);
      for (let i = 0; i < 16; i++) req.write(chunk);
      req.end("x");
    });
    expect(await streamed).toBe(413);
    vi.stubEnv("AMC_PACK_PUBLISH_ORIGIN", url);
    mkdirSync(join(packDir, ".amc"), { recursive: true });
    writeFileSync(join(packDir, ".amc", "local-only"), "local");
    writeFileSync(join(packDir, ".env"), "local");
    const params = { workspace, packDir, registry: url };
    const result = await packPublishCli(params);
    expect(result, result.message).toMatchObject({ success: true, published: true, version: "1.0.0" });
    const bundle = readFileSync(result.tarballPath!);
    const list = execFileSync("tar", ["-tzf", result.tarballPath!], { encoding: "utf8" });
    expect(list).toContain("package.json");
    expect(list).not.toMatch(/\.amc|\.env/);
    const info = await fetch(url + "/-/package/risk-review");
    expect(info.status).toBe(200);
    const contents = await info.text();
    expect(contents).not.toContain(token);
    expect(contents).not.toContain("_attachments");
    const metadata = JSON.parse(contents);
    expect(metadata.versions["1.0.0"].name).toBe("risk-review");
    const tarball = url + "/risk-review/-/1.0.0.tgz";
    const downloaded = await fetch(tarball);
    expect(downloaded.status).toBe(200);
    expect(Buffer.from(await downloaded.arrayBuffer()).equals(bundle)).toBe(true);
    const dist = metadata.versions["1.0.0"].dist;
    expect(dist.tarball).toBe(url + "/risk-review/-/risk-review-1.0.0.tgz");
    expect(dist.shasum).toBe(result.integrity);
    expect(Buffer.from(await (await fetch(dist.tarball)).arrayBuffer()).equals(bundle)).toBe(true);
    writeFileSync(join(packDir, "change.txt"), "This is different");
    const rejected = await packPublishCli(params);
    expect(rejected.success).toBe(false);
    expect(rejected.message).toContain("409");
    expect(Buffer.from(await (await fetch(tarball)).arrayBuffer()).equals(bundle)).toBe(true);
    const file = join(packDir, "package.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...manifest, version: "1.0.1" }));
    const concurrent = await Promise.all([packPublishCli(params), packPublishCli(params)]);
    expect(concurrent.filter(value => value.success)).toHaveLength(1);
    expect(concurrent.find(value => !value.success)?.message).toContain("409");
    expect(Object.keys((await (await fetch(url + "/-/package/risk-review")).json()).versions)).toEqual(["1.0.0", "1.0.1"]);
    writeFileSync(join(workspace, ".amc", "registry", "tarballs", "risk-review", "1.0.0.tgz"), "changed");
    expect((await fetch(dist.tarball)).status).toBe(409);
    expect((await fetch(tarball)).status).toBe(409);
  } finally { await server.stop(); }
}, 30_000);

test("the default registry is read-only even if a requester supplies credentials", async () => {
  const { workspace } = fixture();
  const registry = new PackRegistryServer(new FileSystemPackRegistryStorage(join(workspace, "local")), { port: 0 });
  const { url } = await registry.start();
  try {
    const response = await fetch(url + "/risk-review", { method: "PUT", headers: authorized, body: "{}" });
    expect(response.status).toBe(401);
  } finally { await registry.stop(); }
});

test("publish credentials are only offered to the configured registry address", async () => {
  const { workspace, packDir } = fixture();
  vi.stubEnv("AMC_PACK_PUBLISH_TOKEN", token);
  vi.stubEnv("AMC_PACK_PUBLISH_ORIGIN", "https://packs.example.test");
  const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 201 }));
  expect((await packPublishCli({ workspace, packDir, registry: "https://another.example.test" })).success).toBe(false);
  expect(send).not.toHaveBeenCalled();
  await packPublishCli({ workspace, packDir, registry: "https://packs.example.test" });
  expect(new Headers(send.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer " + token);
  expect(send.mock.calls[0]?.[1]?.redirect).toBe("manual");
});
