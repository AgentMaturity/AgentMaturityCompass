/**
 * T-093: the plugin and bench registry servers answer only for the files a registry publishes, `init`
 * keeps the private key outside the served directory, and `serve` moves a key left there by an earlier build.
 */
import { createServer, request } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { handleToolsRoute } from "../src/api/toolsRouter.js";
import { initPluginRegistry, servePluginRegistry } from "../src/plugins/pluginRegistry.js";
import { initBenchRegistry, serveBenchRegistry } from "../src/bench/benchRegistryServer.js";
import { FileSystemPackRegistryStorage, PackRegistryServer } from "../src/packs/packRegistry.js";
import { initWorkspace } from "../src/workspace.js";
import { initBenchPolicy } from "../src/bench/benchPolicyStore.js";
import { createBenchArtifact } from "../src/bench/benchArtifact.js";
import { publishBenchToRegistry } from "../src/bench/benchRegistryServer.js";
import { callRoute } from "./helpers/routeCall.js";
import { pinWorkspaceMonitor } from "./helpers/trustContext.js";

const roots: string[] = [];
let amcHome = "";

function root(): string {
  const dir = mkdtempSync(join(tmpdir(), "amc-registry-key-"));
  roots.push(dir);
  return dir;
}

beforeEach(() => {
  amcHome = join(root(), "amc-home");
  process.env.AMC_HOME = amcHome;
});

afterEach(() => {
  vi.restoreAllMocks();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

async function pickPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  const address = server.address();
  await new Promise<void>((done) => server.close(() => done()));
  if (!address || typeof address === "string") throw new Error("failed to allocate port");
  return address.port;
}

/** A raw GET: the path is sent exactly as written, without the URL normalization a client library would apply. */
function get(port: number, path: string): Promise<{ status: number; body: Buffer }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET" }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolvePromise({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
    });
    req.on("error", rejectPromise);
    req.end();
  });
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : entry.isFile() ? [join(dir, entry.name)] : []);
}

function isInside(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith("/"));
}

const families = [
  { name: "plugin", content: "packages", artifact: "plugin.amcplug", id: "amc.plugin.fixture", version: "1.0.0",
    init: (dir: string, keyOut?: string) => initPluginRegistry({ dir, registryId: "fixture", keyOut }),
    serve: (dir: string, port: number) => servePluginRegistry({ dir, host: "127.0.0.1", port }) },
  { name: "bench", content: "benches", artifact: "bench.amcbench", id: "bench_fixture01", version: "2026-12-13T00:00:00.000Z",
    init: (dir: string, keyOut?: string) => initBenchRegistry({ dir, registryId: "fixture", keyOut }),
    serve: (dir: string, port: number) => serveBenchRegistry({ dir, host: "127.0.0.1", port }) }
] as const;

describe.each(families)("$name registry server", (family) => {
  test("serves the published files and answers 404 for everything else", async () => {
    const base = root(), dir = join(base, "registry");
    family.init(dir);
    // A published entry at the layout publish writes, with its checksum sidecar.
    const entryDir = join(dir, family.content, family.id, family.version);
    mkdirSync(entryDir, { recursive: true });
    writeFileSync(join(entryDir, family.artifact), "artifact bytes");
    writeFileSync(join(entryDir, `${family.artifact}.sha256`), "digest\n");
    // Files a registry never publishes, all holding a private-key marker.
    const secret = "-----BEGIN PRIVATE KEY-----\nnot served\n-----END PRIVATE KEY-----\n";
    writeFileSync(join(dir, "registry.key.bak"), secret);
    writeFileSync(join(entryDir, "registry.key"), secret);
    mkdirSync(join(dir, "keys"));
    writeFileSync(join(dir, "keys", "signing.pem"), secret);
    writeFileSync(join(dir, ".env"), secret);
    writeFileSync(join(dir, "index.json.lock"), secret);
    mkdirSync(join(dir, family.content, ".hidden", family.version), { recursive: true });
    writeFileSync(join(dir, family.content, ".hidden", family.version, family.artifact), secret);
    writeFileSync(join(base, "outside.txt"), secret);
    // Symbolic links that leave the directory: one for a file, one for a folder.
    symlinkSync(join(base, "outside.txt"), join(dir, family.content, family.id, "linked-file"));
    mkdirSync(join(entryDir, "..", "linked-version"));
    symlinkSync(join(base, "outside.txt"), join(entryDir, "..", "linked-version", family.artifact));
    mkdirSync(join(base, "outside-entry", family.version), { recursive: true });
    writeFileSync(join(base, "outside-entry", family.version, family.artifact), secret);
    symlinkSync(join(base, "outside-entry"), join(dir, family.content, "linked-dir"));

    const port = await pickPort();
    const server = await family.serve(dir, port);
    try {
      // Written after serve started, so only the allow list (not the legacy-key move) keeps it from being served.
      writeFileSync(join(dir, "registry.key"), secret);
      for (const path of [
        "/registry.key", "/registry.key.bak", `/${family.content}/${family.id}/${family.version}/registry.key`, "/keys/signing.pem",
        "/.env", "/index.json.lock", `/${family.content}/.hidden/${family.version}/${family.artifact}`,
        `/${family.content}/../registry.key.bak`, "/%2e%2e/outside.txt", `/${family.content}%2F..%2F..%2Foutside.txt`,
        `/${family.content}/${family.id}/linked-file`, `/${family.content}/${family.id}/linked-version/${family.artifact}`,
        `/${family.content}/linked-dir/${family.version}/${family.artifact}`, `/${family.content}/${family.id}/${family.version}/`,
        `/${family.content}/${family.id}/${family.version}`, "/index.json/", "/INDEX.JSON"
      ]) {
        const response = await get(port, path);
        expect({ path, status: response.status }).toEqual({ path, status: 404 });
        expect(response.body.toString("utf8")).toBe("not found");
      }
      // A malformed percent-encoding is a missing file, and the server keeps answering.
      expect((await get(port, "/%E0%A4%A")).status).toBe(404);
      expect((await get(port, "/index.json%")).status).toBe(404);
      expect((await get(port, "/index.json")).status).toBe(200);

      for (const [path, file] of [
        ["/", "index.json"], ["/index.json", "index.json"], ["/index.sig", "index.sig"], ["/registry.pub", "registry.pub"],
        [`/${family.content}/${family.id}/${family.version}/${family.artifact}`, join(family.content, family.id, family.version, family.artifact)],
        [`/${family.content}/${family.id}/${family.version}/${family.artifact}.sha256`, join(family.content, family.id, family.version, `${family.artifact}.sha256`)]
      ] as const) {
        const response = await get(port, path);
        expect({ path, status: response.status }).toEqual({ path, status: 200 });
        expect(response.body.equals(readFileSync(join(dir, file)))).toBe(true);
      }
    } finally {
      await server.close();
    }
  });

  test("init writes the private key outside the registry directory", () => {
    const dir = join(root(), "registry");
    const out = family.init(dir);
    for (const file of filesUnder(dir)) expect({ file, privateKey: readFileSync(file, "utf8").includes("PRIVATE KEY") }).toEqual({ file, privateKey: false });
    expect(isInside(dir, out.keyPath)).toBe(false);
    expect(readFileSync(out.keyPath, "utf8")).toContain("PRIVATE KEY");
    expect(statSync(out.keyPath).mode & 0o777).toBe(0o600);
    expect(out.keyPath).toBe(join(amcHome, "registry-keys", `${family.name}-registry-${out.fingerprint}.key`));
    expect(statSync(join(amcHome, "registry-keys")).mode & 0o777).toBe(0o700);
  });

  test("init refuses --key-out inside the registry directory and never replaces a key", () => {
    const base = root(), dir = join(base, "registry");
    mkdirSync(dir);
    expect(() => family.init(dir, join(dir, "nested", "registry.key"))).toThrow(/outside the registry directory/);
    expect(existsSync(join(dir, "nested", "registry.key"))).toBe(false);
    const chosen = join(base, "keys", "chosen.key");
    const first = family.init(dir, chosen);
    expect(first.keyPath).toBe(chosen);
    expect(statSync(chosen).mode & 0o777).toBe(0o600);
    const firstKey = readFileSync(chosen, "utf8"), other = join(base, "other-registry");
    expect(() => family.init(other, chosen)).toThrow(/refusing to replace/);
    expect(readFileSync(chosen, "utf8")).toBe(firstKey);
    expect(existsSync(join(other, "registry.pub"))).toBe(false);
  });

  test("init leaves a registry that is there as it is", () => {
    const dir = join(root(), "registry");
    family.init(dir);
    const files = () => Object.fromEntries([...filesUnder(dir), ...filesUnder(join(amcHome, "registry-keys"))].map((file) => [file, readFileSync(file, "utf8")]));
    const before = files();
    expect(() => family.init(dir)).toThrow(/already holds a registry/);
    expect(files()).toEqual(before);
    // What is left of a registry still says whose it is.
    rmSync(join(dir, "index.json"));
    expect(() => family.init(dir)).toThrow(/already holds a registry/);
    expect(existsSync(join(dir, "index.json"))).toBe(false);
  });

  test("serve moves a key left in the directory by an earlier build before it listens", async () => {
    const dir = join(root(), "registry");
    const out = family.init(dir);
    const keyBytes = readFileSync(out.keyPath);
    renameSync(out.keyPath, join(dir, "registry.key")); // the layout an earlier build wrote
    const port = await pickPort();
    const server = await family.serve(dir, port);
    try {
      expect(existsSync(join(dir, "registry.key"))).toBe(false);
      expect(server.movedLegacyKeyTo).toBe(out.keyPath);
      expect(readFileSync(out.keyPath).equals(keyBytes)).toBe(true);
      expect(statSync(out.keyPath).mode & 0o777).toBe(0o600);
      expect((await get(port, "/registry.key")).status).toBe(404);
    } finally {
      await server.close();
    }
  });

  test("serve reports the moved legacy key even when it then fails to listen", async () => {
    const dir = join(root(), "registry");
    const out = family.init(dir);
    renameSync(out.keyPath, join(dir, "registry.key"));
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { lines.push(args.join(" ")); });
    const busy = createServer();
    await new Promise<void>((done) => busy.listen(0, "127.0.0.1", () => done()));
    const address = busy.address();
    if (!address || typeof address === "string") throw new Error("failed to allocate port");
    try {
      await expect(family.serve(dir, address.port)).rejects.toThrow(/EADDRINUSE/);
    } finally {
      await new Promise<void>((done) => busy.close(() => done()));
    }
    expect(existsSync(join(dir, "registry.key"))).toBe(false);
    expect(lines.join("\n")).toContain(`Moved the registry private key out of the served directory to ${out.keyPath}`);
    expect(lines.join("\n")).toContain(`run \`amc ${family.name} registry rotate-key\``);
  });

  test("init on a directory that holds only a legacy key moves it out first", () => {
    const dir = join(root(), "registry");
    const first = family.init(dir);
    renameSync(first.keyPath, join(dir, "registry.key"));
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { lines.push(args.join(" ")); });
    for (const name of ["index.json", "index.sig", "registry.pub"]) rmSync(join(dir, name));
    const second = family.init(dir);
    expect(second.movedLegacyKeyTo).toBe(first.keyPath);
    expect(first.movedLegacyKeyTo).toBeNull();
    for (const file of filesUnder(dir)) expect({ file, privateKey: readFileSync(file, "utf8").includes("PRIVATE KEY") }).toEqual({ file, privateKey: false });
    expect(existsSync(first.keyPath)).toBe(true);
    expect(lines.join("\n")).toContain(`Moved the registry private key out of the served directory to ${first.keyPath}`);
  });

  test("serve refuses to start when the legacy key cannot be moved", async () => {
    const dir = join(root(), "registry");
    const out = family.init(dir);
    const keyBytes = readFileSync(out.keyPath);
    renameSync(out.keyPath, join(dir, "registry.key"));
    writeFileSync(out.keyPath, "a different key file", { mode: 0o600 });
    const port = await pickPort();
    await expect(family.serve(dir, port)).rejects.toThrow(/refusing to serve.*Move registry\.key out of the directory by hand/);
    expect(readFileSync(join(dir, "registry.key")).equals(keyBytes)).toBe(true);
    await expect(get(port, "/index.json")).rejects.toThrow(/ECONNREFUSED/);
    writeFileSync(join(dir, "registry.key"), "not a private key");
    rmSync(out.keyPath);
    await expect(family.serve(dir, port)).rejects.toThrow(/refusing to serve/);
    await expect(get(port, "/index.json")).rejects.toThrow(/ECONNREFUSED/);
  });
});

describe("bench registry init and publish leave no stray files", () => {
  test("init writes no key when its locked step is refused", () => {
    const dir = join(root(), "registry");
    let calls = 0;
    expect(() => initBenchRegistry({ dir, registryId: "fixture" }, { beforePublish: () => { calls += 1; if (calls === 2) throw new Error("guard"); } }))
      .toThrow(/guard/);
    expect(existsSync(join(amcHome, "registry-keys")) ? readdirSync(join(amcHome, "registry-keys")) : []).toEqual([]);
  });

  test("publish refuses a version that is not one path segment the server would serve", () => {
    const workspace = root();
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    pinWorkspaceMonitor(workspace);
    initBenchPolicy(workspace);
    const bench = createBenchArtifact({ workspace, scope: "workspace", outFile: "source.amcbench", windowDays: 30 }).outFile;
    const dir = join(workspace, "registry");
    const init = initBenchRegistry({ dir, registryId: "fixture" });
    for (const version of ["a/b", ".rc1", ".."]) {
      expect(() => publishBenchToRegistry({ dir, benchFile: bench, registryKeyPath: init.keyPath, version })).toThrow(/version/);
    }
    expect(readdirSync(join(dir, "benches"))).toEqual([]);
  });
});

test("the init route says that a folder holds a registry and changes nothing", async () => {
  const base = root(), dir = join(base, "registry");
  const init = () => callRoute(handleToolsRoute, base, "POST", "/api/v1/plugins/registry/init", { dir });
  expect((await init()).status).toBe(201);
  const index = readFileSync(join(dir, "index.json"), "utf8"), second = await init();
  expect(second).toMatchObject({ status: 409, json: { ok: false, error: expect.stringMatching(/^That folder already holds a registry .*Nothing was changed\. Name another folder/) } });
  expect(second.body).not.toContain(base);
  expect(readFileSync(join(dir, "index.json"), "utf8")).toBe(index);
});

describe("pack registry server", () => {
  test("answers 404 for key-like paths", async () => {
    const dir = join(root(), "pack-registry");
    const storage = new FileSystemPackRegistryStorage(dir);
    const secret = "-----BEGIN PRIVATE KEY-----\nnot served\n-----END PRIVATE KEY-----\n";
    writeFileSync(join(dir, "registry.key"), secret);
    writeFileSync(join(dir, "tarballs", "registry.key"), secret);
    const port = await pickPort();
    const server = new PackRegistryServer(storage, { host: "127.0.0.1", port });
    await server.start();
    try {
      for (const path of ["/registry.key", "/tarballs/registry.key", "/registry/-/registry.key", "/-/package/registry.key",
        "/..%2Fregistry.key", "/%2e%2e/registry.key", "/.env"]) {
        const response = await get(port, path);
        expect({ path, status: response.status }).toEqual({ path, status: 404 });
        expect(response.body.toString("utf8")).not.toContain("PRIVATE KEY");
      }
    } finally {
      await server.stop();
    }
  });
});
