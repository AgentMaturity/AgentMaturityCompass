import { Command } from "commander";
import { createServer, type ServerResponse } from "node:http";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { registerEvalDatasetCommands } from "../src/cli-eval-dataset-commands.js";
import {
  datasetHistory,
  editDataset,
  readDatasetRevision,
} from "../src/eval/datasetRevisions.js";
import { pullDatasetPages } from "../src/eval/remoteDatasetPages.js";
import { sha256Hex } from "../src/utils/hash.js";

const cleanup: (() => Promise<void> | void)[] = [];
const cwd = process.cwd(),
  exit = process.exitCode;
afterEach(async () => {
  process.chdir(cwd);
  process.exitCode = exit;
  vi.restoreAllMocks();
  for (const f of cleanup.splice(0).reverse()) await f();
});

async function source() {
  const workspace = mkdtempSync(join(tmpdir(), "amc-pinned-source-"));
  cleanup.push(() => rmSync(workspace, { recursive: true, force: true }));
  const token = "synthetic.reader",
    bearerFile = join(workspace, "bearer");
  writeFileSync(bearerFile, token, { mode: 0o600 });
  const files = new Map<string, Buffer>();
  const requested: string[] = [];
  const overrides = new Map<string, (res: ServerResponse) => void>();
  const pages = ["a", "b", "c"].map((id) => {
    const bytes = Buffer.from(
      JSON.stringify({
        data: {
          dataset_id: "support",
          version_id: "v2",
          examples: [{ id, input: { q: id }, output: { a: id } }],
        },
      })
    );
    files.set("/snapshot/" + id + ".json", bytes);
    return {
      file: id + ".json",
      sha256: sha256Hex(bytes),
      bytes: bytes.length,
    };
  });
  const manifest = Buffer.from(
    JSON.stringify({
      schema: "amc.dataset.pages.v1",
      datasetId: "support",
      versionId: "v2",
      pages,
    })
  );
  files.set("/snapshot/index.json", manifest);
  const server = createServer((req, res) => {
    const path = req.url!;
    requested.push(path);
    if (req.headers.authorization !== "Bearer " + token) {
      res.writeHead(401).end();
      return;
    }
    const override = overrides.get(path);
    if (override) return override(res);
    const bytes = files.get(path);
    if (bytes) res.writeHead(200).end(bytes);
    else res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("port unavailable");
  const url = "http://127.0.0.1:" + addr.port + "/snapshot/index.json";
  const options = {
    manifestSha256: sha256Hex(manifest),
    bearerFile,
    inputKey: "q",
    expectedKey: "a",
  };
  return { workspace, files, requested, overrides, options, url, token };
}

it("uses the registered CLI to resume and atomically publish a pinned authenticated snapshot", async () => {
  const f = await source();
  process.chdir(f.workspace);
  const out = vi.spyOn(console, "log").mockImplementation(() => {});
  const cli = async (...flags: string[]) => {
    const c = new Command().exitOverride();
    registerEvalDatasetCommands(c, () => undefined);
    await c.parseAsync([
      "node",
      "amc",
      "dataset",
      "pull",
      "target",
      "--manifest-url",
      f.url,
      "--manifest-sha256",
      f.options.manifestSha256,
      "--bearer-file",
      f.options.bearerFile,
      "--input-key",
      "q",
      "--expected-key",
      "a",
      "--create-only",
      ...flags,
    ]);
    return JSON.parse(out.mock.lastCall![0]);
  };
  const preview = await cli("--dry-run");
  expect(preview).toMatchObject({
    status: "preview",
    added: 3,
    revision: null,
  });
  f.requested.length = 0;
  const start = await cli("--max-pages", "1");
  expect(start).toMatchObject({ status: "more-pages", nextPage: 2 });
  expect(f.requested).toEqual(["/snapshot/index.json", "/snapshot/a.json"]);
  f.overrides.set("/snapshot/b.json", (r) => {
    r.writeHead(503).end();
  });
  const waiting = await cli("--cursor", start.cursor);
  expect(waiting).toMatchObject({ status: "waiting-for-page", nextPage: 2 });
  expect(process.exitCode).toBe(2);
  expect(existsSync(join(f.workspace, ".amc/datasets/target.json"))).toBe(
    false
  );
  f.overrides.clear();
  const done = await cli("--cursor", waiting.cursor);
  expect(await cli("--cursor", waiting.cursor)).toMatchObject({
    revision: done.revision,
    added: 0,
    unchanged: 3,
  });
  expect(datasetHistory(f.workspace, "target")).toHaveLength(1);
  expect(
    JSON.stringify(readDatasetRevision(f.workspace, "target"))
  ).not.toContain(f.token);
});

it("refuses unexpected bytes, unsafe addresses, authentication errors and redirects without forwarding credentials", async () => {
  const f = await source();
  const pull = (url = f.url, options = f.options) =>
    pullDatasetPages(f.workspace, "target", url, options);
  await expect(
    pull(f.url, { ...f.options, manifestSha256: "a".repeat(64) })
  ).rejects.toThrow(/expected digest/);
  expect(f.requested).toEqual(["/snapshot/index.json"]);
  await expect(pull("http://remote.invalid/index.json")).rejects.toThrow(
    /HTTPS/
  );
  await expect(pull(f.url + "?token=secret")).rejects.toThrow(/HTTPS/);
  f.overrides.set("/snapshot/b.json", (res) => {
    res.writeHead(302, { Location: "/private" }).end();
  });
  await expect(pull()).rejects.toThrow(/302/);
  expect(f.requested).not.toContain("/private");
  f.overrides.set("/snapshot/b.json", (res) => {
    res.writeHead(200);
    res.write("x".repeat(1000));
    res.end();
  });
  await expect(pull()).rejects.toThrow(/byte limit/);
  f.overrides.clear();
  writeFileSync(f.options.bearerFile, "wrong");
  await expect(pull()).rejects.toThrow(/401/);
  expect(existsSync(join(f.workspace, ".amc/datasets/target.json"))).toBe(
    false
  );
});

it("holds the destination revision across network waits and checks all pinned bytes on resume", async () => {
  const f = await source(),
    pull = () => pullDatasetPages(f.workspace, "target", f.url, f.options);
  f.overrides.set("/snapshot/index.json", (res) => {
    editDataset(f.workspace, "target", "new", "create", () => {});
    res.end(f.files.get("/snapshot/index.json"));
  });
  await expect(pull()).rejects.toThrow(/revision changed/i);
  f.overrides.clear();
  f.overrides.set("/snapshot/c.json", (res) => {
    editDataset(f.workspace, "target", "existing", "append", (d) => {
      d.description = "other writer";
    });
    res.end(f.files.get("/snapshot/c.json"));
  });
  await expect(pull()).rejects.toThrow(/revision/i);
  expect(readDatasetRevision(f.workspace, "target").dataset.cases).toHaveLength(
    0
  );
  f.overrides.clear();
  const first = await pullDatasetPages(f.workspace, "target", f.url, {
    ...f.options,
    maxPages: 1,
  });
  if (!("cursor" in first)) throw Error("Missing cursor");
  const corrupt = f.files.get("/snapshot/a.json")!;
  corrupt[0] = corrupt[0]! ^ 1;
  await expect(
    pullDatasetPages(f.workspace, "target", f.url, {
      ...f.options,
      cursor: first.cursor,
    })
  ).rejects.toThrow(/pinned bytes/);
});
