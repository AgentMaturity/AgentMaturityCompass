/**
 * safeTarArchive.ts limit and shape refusals, on small archives the system tar builds under os.tmpdir().
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertSafeTarMemberPath, createTarGzipArchive, extractValidatedTarGzipArchive, inspectTarGzipArchive, readSmallArchive, readTarGzipFiles, type TarArchiveLimits
} from "../src/security/safeTarArchive.js";

vi.mock("node:child_process", async original => {
  const module = await original<typeof import("node:child_process")>();
  return { ...module, spawnSync: vi.fn(module.spawnSync) };
});

const LIMITS: TarArchiveLimits = { maxEntries: 50, maxCompressedBytes: 1_000_000, maxEntryBytes: 100_000, maxTotalBytes: 200_000, maxPathBytes: 200 };
let root = "";
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "amc-safe-tar-"))); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** Build `<root>/<name>.tgz` from tar arguments run in `<root>/src`. */
function archive(name: string, files: Record<string, string>, members: string[] = ["."]): string {
  const src = join(root, `src-${name}`);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(src, path, ".."), { recursive: true });
    writeFileSync(join(src, path), body);
  }
  mkdirSync(src, { recursive: true });
  const out = join(root, `${name}.tgz`);
  const result = spawnSync("tar", ["-czf", out, "-C", src, ...members], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return out;
}

describe("safe tar archive limits", () => {
  it("bounds every archive read, including both listings and the in-memory contents", () => {
    const bytes = readFileSync(archive("bounded", { "note.txt": "fictional" }));
    const tar = vi.mocked(spawnSync);
    tar.mockClear();
    expect(readTarGzipFiles(bytes, "fixture", LIMITS).get("note.txt")?.bytes.toString()).toBe("fictional");
    expect(tar.mock.calls.map(call => call[1])).toEqual([["-tzf", "-"], ["-tvzf", "-"], ["-xOzf", "-"]]);
    for (const call of tar.mock.calls) expect(call[2]).toMatchObject({ timeout: 60_000, killSignal: "SIGKILL" });
  });

  it("also bounds creation and extraction to disk", () => {
    const source = join(root, "source"), dest = join(root, "out"), file = join(root, "copy.tgz");
    mkdirSync(source);
    mkdirSync(dest);
    writeFileSync(join(source, "draft.txt"), "draft");
    const tar = vi.mocked(spawnSync);
    tar.mockClear();
    createTarGzipArchive(source, file);
    extractValidatedTarGzipArchive({ file, label: "sample", limits: LIMITS, destination: dest });
    expect(readFileSync(join(dest, "draft.txt"), "utf8")).toBe("draft");
    expect(tar.mock.calls).toHaveLength(4);
    for (const call of tar.mock.calls) expect(call[2]).toMatchObject({ timeout: 60_000, killSignal: "SIGKILL" });
  });

  it("allows more time for nested entries and the bytes in a large copy", () => {
    const source = join(root, "source"), folder = join(source, "history"), file = join(folder, "data");
    mkdirSync(folder, { recursive: true });
    for (let i = 0; i < 198; i++) writeFileSync(join(folder, String(i)), "");
    writeFileSync(file, "");
    truncateSync(file, 2 * 1024 ** 3);
    const tar = vi.mocked(spawnSync);
    const failure = Object.assign(new Error("interrupted"), { code: "ETIMEDOUT" });
    // Node reads less than 2 GiB at once, so the archive program also packs files that are locked when they are this large.
    for (const locked of [false, true]) {
      tar.mockReturnValueOnce({
        pid: 42, signal: "SIGKILL", output: [], status: null, error: failure, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0)
      });
      expect(() => createTarGzipArchive(source, join(root, "copy.tgz"), locked)).toThrow("archive tool timed out after 1085 seconds");
      expect(tar.mock.lastCall?.[1]?.[0]).toBe("-czf");
      expect(tar.mock.lastCall?.[2]).toMatchObject({ timeout: 1_085_000, killSignal: "SIGKILL" });
    }
  });

  it("wraps files that are locked already, and the archive program of this computer opens them", () => {
    const source = join(root, "source"), dest = join(root, "out"), file = join(root, "copy.tgz"), body = "x".repeat(50_000);
    mkdirSync(source);
    mkdirSync(dest);
    writeFileSync(join(source, "locked"), body);
    createTarGzipArchive(source, file);
    expect(statSync(file).size).toBeLessThan(5_000);
    createTarGzipArchive(source, file, true);
    expect(statSync(file).size).toBeGreaterThan(50_000);
    extractValidatedTarGzipArchive({ file, label: "sample", limits: LIMITS, destination: dest });
    expect(readFileSync(join(dest, "locked"), "utf8")).toBe(body);
  });

  it("refuses a link in the source before starting the archive program", () => {
    const source = join(root, "source");
    mkdirSync(source);
    symlinkSync(root, join(source, "link"));
    const tar = vi.mocked(spawnSync);
    tar.mockClear();
    expect(() => createTarGzipArchive(source, join(root, "copy.tgz"))).toThrow("archive source contains an unsupported link");
    expect(tar).not.toHaveBeenCalled();
  });

  it("gives an archive from outside a minute for each step, and more only after its signature was checked", () => {
    const source = join(root, "source"), file = join(root, "copy.tgz"), destination = join(root, "out");
    mkdirSync(source);
    mkdirSync(destination);
    const data = randomBytes(2 * 1024 ** 2);
    writeFileSync(join(source, "data"), data);
    for (let i = 0; i < 198; i++) writeFileSync(join(source, String(i)), "");
    createTarGzipArchive(source, file);
    const bytes = readFileSync(file);
    const limits = { ...LIMITS, maxEntries: 200, maxCompressedBytes: bytes.length, maxEntryBytes: data.length, maxTotalBytes: data.length };
    const tar = vi.mocked(spawnSync);
    tar.mockClear();
    expect(readTarGzipFiles(bytes, "fixture", limits).get("data")?.bytes.equals(data)).toBe(true);
    extractValidatedTarGzipArchive({ file, label: "fixture", limits, destination });
    expect(readFileSync(join(destination, "data")).equals(data)).toBe(true);
    expect(readTarGzipFiles(bytes, "fixture", limits, true).size).toBe(199);
    // The count is known after the first listing.
    expect(tar.mock.calls.map(call => call[2])).toMatchObject(
      [60, 60, 60, 60, 60, 60, 61, 62, 62].map(seconds => ({ timeout: seconds * 1000, killSignal: "SIGKILL" }))
    );
  });

  it("stops a stalled program and reports the archive deadline even without error text", async () => {
    const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const tar = vi.mocked(spawnSync);
    const stalled = () => tar.mockImplementationOnce((_command, _args, options) =>
      actual.spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { ...options, timeout: 100 }));
    stalled();
    // Nobody checked this file. It can be at fault, so nothing is said about the computer.
    expect(() => readTarGzipFiles(Buffer.from("fixture"), "backup", LIMITS)).toThrow(/backup.*timed out after 60 seconds$/);
    expect(tar.mock.results.at(-1)?.value).toMatchObject({ signal: "SIGKILL", error: { code: "ETIMEDOUT" } });
    stalled();
    expect(() => readTarGzipFiles(Buffer.from("fixture"), "backup", LIMITS, true)).toThrow(/timed out after 60 seconds\. Try again when the computer is less busy\./);
  });

  const small = (file: string | Buffer, limits = { ...LIMITS, maxListingBytes: 100_000 }) =>
    readSmallArchive(typeof file === "string" ? readFileSync(file) : file, "fixture", limits);

  it.each([["the archive program of this computer", []], ["pax", ["--format=pax"]], ["ustar", ["--format=ustar"]]])(
    "reads the few files of a copy without the archive program, as packed by %s", (_name, format) => {
      archive("copy", { "root/list.json": "{}", "root/keys/one.pub": "key", "root/locked": "x".repeat(700), "root/empty": "" });
      const file = join(root, "again.tgz");
      expect(spawnSync("tar", [...format, "-czf", file, "-C", join(root, "src-copy"), "."]).status).toBe(0);
      const tar = vi.mocked(spawnSync);
      tar.mockClear();
      const files = small(file);
      expect(tar).not.toHaveBeenCalled();
      // A Mac packs what it notes about a file as a file of its own.
      const own = [...files].filter(([path]) => !/(?:^|\/)\._/.test(path)).map(([path, { bytes }]) => [path, bytes.toString()]);
      expect(Object.fromEntries(own)).toEqual({ "root/list.json": "{}", "root/keys/one.pub": "key", "root/locked": "x".repeat(700), "root/empty": "" });
    });

  it("refuses a prepared file at the first entry above the limit and never calls that a fault of the computer", () => {
    // One entry, spelled by hand: the name, the size in the twelve bytes from 124, and the type.
    const entry = (name: string, size: string | Buffer, body = "", type = "0"): Buffer => {
      const head = Buffer.alloc(512);
      head.write(name, 0);
      Buffer.from(size).copy(head, 124);
      head.write(type, 156);
      return Buffer.concat([head, Buffer.from(body), Buffer.alloc(-body.length & 511)]);
    };
    const list = entry("list.json", "00000000002", "{}");
    expect(small(gzipSync(list)).get("list.json")?.bytes.toString()).toBe("{}");
    const tar = vi.mocked(spawnSync);
    tar.mockClear();
    for (const [file, why] of [
      [gzipSync(entry("list.json", "77777777777")), "member size exceeds the 100000-byte limit"],
      // A size with its first bit set is spelled in bytes, because it is larger than the usual digits can say.
      [gzipSync(entry("list.json", Buffer.from("800000000400000000000000", "hex"))), "member size exceeds the 100000-byte limit"],
      [gzipSync(entry("list.json", "00000300000", "{}")), "is cut off"],
      [gzipSync(entry("list.json", "", "", "2")), "member size exceeds"],
      [gzipSync(entry("list.json", "00000000000", "", "2")), "unsupported link or special archive type"],
      [gzipSync(entry("note", "00000000020", "16 path=../other", "x")), "unsupported link or special archive type"],
      [gzipSync(entry("../list.json", "00000000002", "{}")), "escapes the extraction root"],
      [gzipSync(Buffer.concat([list, list])), "duplicate member paths"],
      [gzipSync(Buffer.alloc(1_000_000)), "failed to unpack fixture"],
      [gzipSync(list).subarray(0, 40), "failed to unpack fixture"],
      [Buffer.concat([Buffer.from("BZh9"), Buffer.alloc(100)]), "failed to unpack fixture"],
      [Buffer.alloc(LIMITS.maxCompressedBytes + 1), "compressed size exceeds"]
    ] as const) {
      const refused = (() => { try { return small(file); } catch (error) { return error as Error; } })();
      expect.soft(refused).toMatchObject({ message: expect.stringContaining(why) });
      expect.soft(refused).not.toHaveProperty("code");
      expect.soft((refused as Error).cause).toBeUndefined();
    }
    expect(tar).not.toHaveBeenCalled();
  });

  it("treats ./ and ./. as the archive root", () => {
    expect(assertSafeTarMemberPath({ rawPath: "./", label: "fixture", maxPathBytes: 10 })).toBe(".");
    expect(assertSafeTarMemberPath({ rawPath: "./.", label: "fixture", maxPathBytes: 10 })).toBe(".");
    expect(assertSafeTarMemberPath({ rawPath: "./a/b", label: "fixture", maxPathBytes: 10 })).toBe("a/b");
  });

  it("refuses an archive over the compressed size limit before listing it", () => {
    const file = archive("big", { "a.txt": "x".repeat(10) });
    expect(() => inspectTarGzipArchive({ file, label: "fixture", limits: { ...LIMITS, maxCompressedBytes: 1 } }))
      .toThrow("fixture compressed size exceeds the 1-byte limit");
  });

  it("refuses more members than the entry limit", () => {
    const file = archive("many", { "a.txt": "a", "b.txt": "b" }, ["a.txt", "b.txt"]);
    expect(() => inspectTarGzipArchive({ file, label: "fixture", limits: { ...LIMITS, maxEntries: 1 } }))
      .toThrow("fixture has an invalid member count: 2");
  });

  it("refuses duplicate member paths", () => {
    const file = archive("dup", { "a.txt": "a" }, ["a.txt", "a.txt"]);
    expect(() => inspectTarGzipArchive({ file, label: "fixture", limits: LIMITS })).toThrow("fixture contains duplicate member paths");
  });

  it("refuses an entry over the per-entry limit and a total over the total limit", () => {
    const file = archive("sizes", { "a.txt": "a".repeat(600), "b.txt": "b".repeat(600) }, ["a.txt", "b.txt"]);
    expect(() => inspectTarGzipArchive({ file, label: "fixture", limits: { ...LIMITS, maxEntryBytes: 500 } }))
      .toThrow("fixture member size exceeds the 500-byte limit");
    expect(() => inspectTarGzipArchive({ file, label: "fixture", limits: { ...LIMITS, maxTotalBytes: 1000 } }))
      .toThrow("fixture uncompressed size exceeds the 1000-byte limit");
    expect(inspectTarGzipArchive({ file, label: "fixture", limits: LIMITS })).toMatchObject({ members: ["a.txt", "b.txt"], totalBytes: 1200 });
  });

  it("refuses an archive that is not a tar listing", () => {
    const file = join(root, "junk.tgz");
    writeFileSync(file, "not a gzip archive");
    expect(() => inspectTarGzipArchive({ file, label: "fixture", limits: LIMITS })).toThrow(/^failed to list fixture/);
  });

  it("refuses a file that another member uses as a directory when reading in memory", () => {
    const a = join(root, "a"), b = join(root, "b");
    mkdirSync(join(b, "x"), { recursive: true });
    mkdirSync(a, { recursive: true });
    writeFileSync(join(a, "x"), "file");
    writeFileSync(join(b, "x", "y"), "nested");
    const out = join(root, "clash.tgz");
    const made = spawnSync("tar", ["-czf", out, "-C", a, "x", "-C", b, "x/y"], { encoding: "utf8" });
    expect(made.status).toBe(0);
    expect(() => readTarGzipFiles(readFileSync(out), "fixture", LIMITS)).toThrow("fixture contains a file used as a directory");
  });

  it("reads regular files with their contents in order", () => {
    const file = archive("read", { "a.txt": "alpha", "d/b.txt": "beta" }, ["a.txt", "d/b.txt"]);
    const files = readTarGzipFiles(readFileSync(file), "fixture", LIMITS);
    expect([...files.keys()]).toEqual(["a.txt", "d/b.txt"]);
    expect(files.get("d/b.txt")!.bytes.toString()).toBe("beta");
  });

  it("refuses an extracted tree over the entry count, with a link, or over the byte limits", () => {
    // One member "d/b.txt" extracts two entries (d and d/b.txt).
    const nested = archive("nested", { "d/b.txt": "beta" }, ["d/b.txt"]);
    const dest1 = join(root, "dest1"); mkdirSync(dest1);
    expect(() => extractValidatedTarGzipArchive({ file: nested, destination: dest1, label: "fixture", limits: { ...LIMITS, maxEntries: 1 } }))
      .toThrow("fixture extracted entry count exceeds the 1-entry limit");

    const flat = archive("flat", { "a.txt": "alpha" }, ["a.txt"]);
    const dest2 = join(root, "dest2"); mkdirSync(dest2);
    symlinkSync(join(root, "a"), join(dest2, "link"));
    expect(() => extractValidatedTarGzipArchive({ file: flat, destination: dest2, label: "fixture", limits: LIMITS }))
      .toThrow("fixture extracted an unsupported link or special entry");

    const dest3 = join(root, "dest3"); mkdirSync(dest3);
    writeFileSync(join(dest3, "already-there.bin"), "z".repeat(600));
    expect(() => extractValidatedTarGzipArchive({ file: flat, destination: dest3, label: "fixture", limits: { ...LIMITS, maxEntryBytes: 500 } }))
      .toThrow("fixture extracted size exceeds its configured byte limits");

    const dest4 = join(root, "dest4"); mkdirSync(dest4);
    expect(extractValidatedTarGzipArchive({ file: flat, destination: dest4, label: "fixture", limits: LIMITS }).members).toEqual(["a.txt"]);
    expect(readFileSync(join(dest4, "a.txt"), "utf8")).toBe("alpha");
  });

  it("names a failed extraction", () => {
    const flat = archive("flat2", { "a.txt": "alpha" }, ["a.txt"]);
    expect(() => extractValidatedTarGzipArchive({ file: flat, destination: join(root, "no-such-dir"), label: "fixture", limits: LIMITS }))
      .toThrow(/^failed to extract fixture/);
  });
});
