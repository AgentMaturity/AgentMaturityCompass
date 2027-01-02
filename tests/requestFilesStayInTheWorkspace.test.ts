import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { requestFile, type RequestFileUse } from "../src/api/requestFile.js";
import { REQUEST_FILE_REFUSED } from "../src/utils/pathSafety.js";
import { storeIdFixture, type StudioFixture } from "./helpers/storeIdFixture.js";

// A request names files of the workspace only. What a verifier looks at may lie among AMC's own exports; what goes out again,
// or is written, may not come near AMC's records, keys and sign-ins.
const fixture = storeIdFixture(), folders: string[] = [];
let f: StudioFixture;
beforeAll(async () => { f = await fixture.studio(); }, 60_000);
afterAll(async () => {
  await fixture.cleanUp();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

test("a request file lies in the workspace, whatever its name looks like and wherever a link leads", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "amc-request-file-"))), workspace = join(base, "ws"), outside = join(base, "elsewhere");
  folders.push(base);
  for (const folder of [join(workspace, "notes"), join(workspace, ".amc", "bench", "exports"), outside]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(outside, "letter.txt"), "a letter");
  symlinkSync(outside, join(workspace, "link"));
  symlinkSync(join(base, "gone"), join(workspace, "dangling"));
  const opens = (named: string, use: RequestFileUse): boolean => {
    try { return requestFile(workspace, named, use) === join(workspace, named) || requestFile(workspace, named, use) === named; }
    catch (error) { expect((error as Error).message).toBe(REQUEST_FILE_REFUSED); return false; }
  };
  for (const use of ["check", "content", "write"] as const) {
    expect(["notes", "notes/new/one.json", join(workspace, "notes", "one.json")].map((named) => opens(named, use)), use).toEqual([true, true, true]);
    for (const named of ["", ".", "..", "../elsewhere/letter.txt", join(outside, "letter.txt"), "notes/../../elsewhere", "link", "link/letter.txt", "dangling", "a\0b"]) {
      expect(opens(named, use), `${use} ${JSON.stringify(named)}`).toBe(false);
    }
  }
  const own = [".amc/keys/auditor_ed25519.pub", ".amc", ".git", "secrets", ".amc/bench/exports/new.amcbench", ".amc/transparency/proofs/x.amcproof", ".env", ".git/config", "keys/publisher.key"];
  expect(own.map((named) => opens(named, "check"))).toEqual(own.map(() => true));
  expect(own.map((named) => opens(named, "content"))).toEqual(own.map(() => false));
  expect(own.map((named) => opens(named, "write"))).toEqual([false, false, false, false, true, true, false, false, false]);
});

describe("over HTTP", () => {
  const refused = async (path: string, body: Record<string, unknown>) => {
    const answer = await f.post(path, body);
    expect([answer.status, (JSON.parse(answer.text) as { error: string }).error], `${path} ${JSON.stringify(body)}`).toEqual([400, REQUEST_FILE_REFUSED]);
  };
  test("nothing outside the workspace is read into a package, a record or a verdict", async () => {
    const away = join(f.scratch, "away");
    mkdirSync(join(away, "content"), { recursive: true });
    writeFileSync(join(away, "content", "private.md"), "private words");
    writeFileSync(join(f.workspace, "publisher.key"), "a key");
    for (const inputDir of [away, ".amc", ".amc/keys"]) await refused("/api/v1/plugins/pack", { inputDir, keyPath: "publisher.key", outFile: "one.amcplug" });
    await refused("/api/v1/plugins/verify", { file: join(away, "content", "private.md") });
    for (const inputPath of [join(away, "content", "private.md"), ".amc/studio", ".env"]) {
      await refused("/api/v1/evidence/collect", { inputPath, type: "generic_json" });
      await refused("/api/v1/imports/dry-run", { inputPath });
    }
    await refused("/passport/verify", { file: join(away, "content", "private.md") });
    await refused("/federation/import", { path: "../elsewhere.amcfed" });
    expect(existsSync(join(f.workspace, "one.amcplug"))).toBe(false);
  });
  test("a file that is not in the folder is a 400 that says so, without a full path", async () => {
    for (const [path, body] of [["/passport/verify", { file: "gone.amcpass" }], ["/federation/import", { path: "gone.amcfed" }], ["/benchmarks/ingest", { path: "gone.amcbench" }]] as const) {
      const answer = await f.post(path, body);
      expect([answer.status, JSON.parse(answer.text)], path).toEqual([400, { error: "That file was not found in the workspace. Check the path and try again.", code: "FILE_NOT_FOUND" }]);
    }
    // A folder is no file, and a file of another kind is no package.
    mkdirSync(join(f.workspace, "letters"), { recursive: true });
    writeFileSync(join(f.workspace, "letters", "letter.txt"), "a letter");
    const folder = await f.post("/passport/verify", { file: "letters" });
    expect([folder.status, JSON.parse(folder.text)]).toEqual([400, { error: "That file was not found in the workspace. Check the path and try again.", code: "FILE_NOT_FOUND" }]);
    for (const path of ["letters", "letters/letter.txt"]) {
      const answer = await f.post("/federation/import", { path });
      expect([answer.status, JSON.parse(answer.text)], path).toEqual([400, { error: "AMC cannot open this file as a package. Check the path and try again.", code: "BAD_INPUT" }]);
    }
    const nothing = await f.post("/passport/verify", {});
    expect([nothing.status, JSON.parse(nothing.text)]).toEqual([400, { error: "file or data is required" }]);
  });
  test("nothing is written outside the workspace, or over AMC's own records and keys", async () => {
    const before = readdirSync(f.scratch);
    const policy = readFileSync(join(f.workspace, ".amc", "tools.yaml"), "utf8");
    for (const place of [join(f.scratch, "made"), "../made", ".amc/tools.yaml", ".git/hooks/pre-commit", ".env"]) {
      await refused("/api/v1/plugins/keygen", { outDir: place });
      await refused("/api/v1/plugins/registry/init", { dir: place, registryId: "fixture" });
      await refused("/passport/create", { scopeType: "AGENT", scopeId: "default", outFile: place });
      await refused("/bench/create", { scope: "workspace", outFile: place });
      await refused("/federation/export", { out: place });
    }
    expect(readdirSync(f.scratch)).toEqual(before);
    expect(readFileSync(join(f.workspace, ".amc", "tools.yaml"), "utf8")).toBe(policy);
    expect(existsSync(join(f.workspace, ".git", "hooks"))).toBe(false);
  });
  test("a key that is there stays: the folder of a second key is another one", async () => {
    const make = () => f.post("/api/v1/plugins/keygen", { outDir: "publisher" }), key = join(f.workspace, "publisher", "publisher.key");
    expect((await make()).status).toBe(201);
    const made = readFileSync(key, "utf8"), again = await make();
    expect([again.status, (JSON.parse(again.text) as { error: string }).error]).toEqual([409, expect.stringContaining("Nothing was changed. Name another folder")]);
    expect(readFileSync(key, "utf8")).toBe(made);
  });
});

test("every route that takes a file asks for its place first", () => {
  const field = "(?:out(?:File|Dir|Path)|in(?:File|putDir|putPath)|[a-zA-Z]*(?:File|Dir|Path)|file|dir|path|bundle[AB])";
  const unasked = new RegExp(`(?:resolve\\((?:options\\.)?workspace, (?:body|parsed)\\.${field}\\b|\\b${field}: (?:body|parsed)\\.${field}\\b(?! \\?))`, "g");
  const found = ["src/api", "src/studio"].flatMap((folder) => readdirSync(folder).filter((name) => name.endsWith(".ts")).flatMap((name) =>
    [...readFileSync(join(folder, name), "utf8").matchAll(unasked)].map((match) => `${name}: ${match[0]}`)));
  // These have a stricter check of their own: a report's name, one folder for proofs, an agent's folder, files a schema may read. The last one is a message.
  expect(found.sort()).toEqual(["complianceRouter.ts: outFile: body.outFile", "cryptoRouter.ts: resolve(workspace, body.outFile",
    ...Array<string>(2).fill("enforceRouter.ts: manifestPath: body.manifestPath"), "studioServer.ts: file: parsed.file", "studioServer.ts: file: parsed.file"]);
});
