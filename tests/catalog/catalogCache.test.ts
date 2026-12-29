import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { shippedLockDigest } from "../../src/a4/adaptPolicy.js";
import { loadAdmittedCatalog } from "../../src/catalog/admission/gate.js";
import { loadActiveCompiledPolicy } from "../../src/catalog/compiler/activate.js";
import { defaultCatalogRoot, loadCatalog } from "../../src/catalog/loader.js";
import * as lockfile from "../../src/catalog/lockfile.js";
import { catalogManifestSchema } from "../../src/catalog/schema.js";
import { A4Project, a4Workspace } from "../a4/a4Harness.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { activateStorageFixturePlan } from "../helpers/activateStorageFixturePlan.js";

// Give the default loader a private copy. Explicit roots still use the ordinary uncached path.
const copy = vi.hoisted(() => ({ root: "", reads: 0, unavailable: "" }));
vi.mock("node:url", async (original) => {
  const url = await original<typeof import("node:url")>();
  return { ...url, fileURLToPath: (...args: Parameters<typeof url.fileURLToPath>) => {
    const file = url.fileURLToPath(...args);
    return copy.root && file === join(process.cwd(), "catalog") + sep ? copy.root : file;
  } };
});
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
    if (copy.root && args[0] === join(copy.root, "catalog.yaml")) copy.reads++;
    return fs.readFileSync(...args);
  }, lstatSync: (...args: Parameters<typeof fs.lstatSync>) => {
    if (copy.unavailable && args[0] === copy.unavailable) throw new Error("metadata unavailable");
    return fs.lstatSync(...args);
  } };
});

const control = "layers/l0-baseline/controls/L0-IDN-01.yaml";
beforeEach(() => {
  const shipped = defaultCatalogRoot();
  copy.root = realpathSync(mkdtempSync(join(tmpdir(), "amc-catalog-cache-")));
  cpSync(shipped, copy.root, { recursive: true });
  copy.reads = 0;
  expect(defaultCatalogRoot()).toBe(copy.root);
});
afterEach(() => {
  cleanupGovernanceFixtures();
  rmSync(copy.root, { recursive: true, force: true });
  copy.root = copy.unavailable = "";
});

test("two readers parse one catalog and own separate maps and nested records", () => {
  const parse = vi.spyOn(catalogManifestSchema, "safeParse");
  const first = loadCatalog();
  const title = first.controls.get("L0-IDN-01")!.title;
  first.controls.get("L0-IDN-01")!.title = "local edit";
  first.packs.clear();
  const second = loadAdmittedCatalog();
  expect(second.controls.get("L0-IDN-01")?.title).toBe(title);
  expect(second.packs.size).toBeGreaterThan(0);
  expect(copy.reads).toBe(1);
  expect(parse).toHaveBeenCalledTimes(1);
  loadCatalog({ root: copy.root });
  expect(copy.reads).toBe(2);
  expect(parse).toHaveBeenCalledTimes(2);
});

test("the digest is calculated once for the same files and again for changed ones", () => {
  const path = join(copy.root, control), text = readFileSync(path, "utf8");
  const calculated = vi.spyOn(lockfile, "buildCatalogLock");
  try {
    const first = shippedLockDigest();
    // What a reader does with its own copy never reaches the digest.
    loadAdmittedCatalog().controls.clear();
    expect(shippedLockDigest()).toBe(first);
    expect(calculated).toHaveBeenCalledTimes(1);
    writeFileSync(path, text.replace(/^title:.*$/m, "title: Updated"));
    const second = shippedLockDigest();
    expect(second).not.toBe(first);
    expect(shippedLockDigest()).toBe(second);
    expect(calculated).toHaveBeenCalledTimes(2);
    writeFileSync(path, text);
    expect(shippedLockDigest()).toBe(first);
    expect(calculated).toHaveBeenCalledTimes(3);
    // Nobody reads the rules here, so AMC hands out no copy of them.
    const copied = vi.spyOn(globalThis, "structuredClone"), { reads } = copy;
    try {
      expect(shippedLockDigest()).toBe(first);
      expect(copied).not.toHaveBeenCalled();
    } finally { copied.mockRestore(); }
    // A file that AMC cannot look at calls for a fresh read, also for the digest.
    copy.unavailable = path;
    expect(shippedLockDigest()).toBe(first);
    expect(copy.reads).toBe(reads + 1);
  } finally { calculated.mockRestore(); }
});

test("the next read sees edited, added, removed and linked files", () => {
  const path = join(copy.root, control);
  const text = readFileSync(path, "utf8");
  loadCatalog();
  writeFileSync(path, text.replace(/^title:.*$/m, "title: Updated"));
  expect(loadCatalog().controls.get("L0-IDN-01")?.title).toBe("Updated");
  const key = "L0-IDN-01/positive/extra.json";
  const extra = join(copy.root, "fixtures", key);
  const fixture = join(copy.root, "fixtures/L0-IDN-01/positive/lease-and-principal.json");
  cpSync(fixture, extra);
  expect(loadCatalog().fixtures.has(key)).toBe(true);
  unlinkSync(extra);
  expect(loadCatalog().fixtures.has(key)).toBe(false);
  expect(shippedLockDigest()).toMatch(/^sha256:/);
  symlinkSync(fixture, extra);
  expect(() => shippedLockDigest()).toThrow("did not load cleanly");
  expect(loadCatalog().issues).toContainEqual(expect.objectContaining({ code: "CAT_STRAY_FILE", file: "fixtures/" + key }));
});

test("a file whose metadata cannot be checked calls for a fresh read", () => {
  loadCatalog();
  copy.unavailable = join(copy.root, control);
  expect(loadCatalog().controls.has("L0-IDN-01")).toBe(true);
  expect(copy.reads).toBe(2);
});

test.each(["reviewed", "qualified"])("a %s claim gets two independent loads at each admission", (support) => {
  const file = join(copy.root, "layers/l1-wealth-us/pack.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace("support: experimental", "support: " + support));
  for (const round of [1, 2]) {
    const admitted = loadAdmittedCatalog();
    expect(admitted.issues.some(issue => issue.code === "ADM_SUPPORT_DOWNGRADED")).toBe(true);
    expect(copy.reads).toBe(2 * round);
  }
  // The digest rests on the admission of this moment too.
  for (const round of [3, 4]) {
    shippedLockDigest();
    expect(copy.reads).toBe(2 * round);
  }
});

test("a project reads the signed plan against the current catalog even after a same-size edit", async () => {
  const path = join(copy.root, control);
  const text = readFileSync(path, "utf8");
  const edited = text.replace("Unique agent", "Single agent");
  expect(edited).not.toBe(text);
  expect(Buffer.byteLength(edited)).toBe(Buffer.byteLength(text));
  const stamp = new Date("2026-01-01T00:00:00Z");
  utimesSync(path, stamp, stamp);
  const { workspace, owner } = a4Workspace({ solo: true });
  const project = await A4Project.create(workspace, owner);
  activateStorageFixturePlan(workspace);
  const before = shippedLockDigest();
  expect(loadActiveCompiledPolicy(workspace)).not.toBeNull();
  copy.reads = 0;
  expect((await project.get(owner)).status).toBe(200);
  expect.soft(copy.reads).toBe(0);
  writeFileSync(path, edited);
  utimesSync(path, stamp, stamp);
  expect(() => loadActiveCompiledPolicy(workspace)).toThrow(expect.objectContaining({ code: "ACTIVE_PLAN_LOCK_MISMATCH" }));
  expect(shippedLockDigest()).not.toBe(before);
});
