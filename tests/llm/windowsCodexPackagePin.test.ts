/// <reference types="node" />
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { checkWindowsCodex, WINDOWS_CODEX_VERSION } from "../../src/llm/providers/codexWindows.js";

/** The official package cannot be a fixture. Empty files with its count and total size stand in for it, and only the
 * last step, the digest over the finished file list, answers with the published value. Everything else is real:
 * the walk, the sizes, the bytes read and the file identities. */
const listed = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock("node:crypto", async importOriginal => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  return { ...crypto, createHash: (name: string) => {
    const hash = crypto.createHash(name), update = hash.update.bind(hash);
    return Object.assign(hash, { update(data: string | Buffer) {
      if (typeof data === "string" && data.startsWith('[["bin/codex.exe",')) {
        listed.paths = (JSON.parse(data) as [string, number, string][]).map(([path]) => path);
        return { digest: () => "849aa8800991bd750e209d22764a89bcd53297dc9af8030d167124c17978472d" };
      }
      return update(data);
    } });
  } };
});

const LOADED_MS = 120_000;
const packageBytes = 507_989_213;
const refused = "AMC could not verify the installed Codex package.";
let home: string, base: string, release: string, helper: string;
beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), "windows-pin-")));
  base = join(home, ".codex", "packages", "standalone");
  release = join(base, "releases", WINDOWS_CODEX_VERSION + "-aarch64-pc-windows-msvc");
  helper = join(release, "lib", "helper-01.dll");
  mkdirSync(join(release, "bin"), { recursive: true });
  mkdirSync(join(release, "lib"));
  writeFileSync(join(release, "bin", "codex.exe"), "");
  truncateSync(join(release, "bin", "codex.exe"), packageBytes - 45);
  for (let i = 1; i <= 45; i++) writeFileSync(join(release, "lib", "helper-" + String(i).padStart(2, "0") + ".dll"), "x");
  symlinkSync(release, join(base, "current"), "junction");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("a checked package stays usable only while the selected version and every file stay the same", async () => {
  const checked = await checkWindowsCodex(home, "arm64");
  expect(checked.executable).toBe(join(release, "bin", "codex.exe"));
  expect(listed.paths).toHaveLength(46);
  expect(listed.paths).toContain("lib/helper-01.dll");
  checked.assertCurrent();

  // The installer selects another version during a turn. The first version is still there, unchanged.
  const next = join(base, "releases", "next");
  mkdirSync(join(next, "bin"), { recursive: true });
  writeFileSync(join(next, "bin", "codex.exe"), "");
  unlinkSync(join(base, "current"));
  symlinkSync(next, join(base, "current"), "junction");
  expect(() => checked.assertCurrent()).toThrow(refused);
  unlinkSync(join(base, "current"));
  symlinkSync(release, join(base, "current"), "junction");
  checked.assertCurrent();

  // A helper is exchanged for another file of the same size.
  writeFileSync(join(home, "substitute"), "y");
  renameSync(join(home, "substitute"), helper);
  expect(() => checked.assertCurrent()).toThrow(refused);
}, LOADED_MS);

test("one byte more, one file less or a linked helper is refused before any digest is compared", async () => {
  listed.paths = [];
  writeFileSync(helper, "xx");
  await expect(checkWindowsCodex(home, "arm64")).rejects.toThrow(refused);
  writeFileSync(helper, "x");
  symlinkSync(helper, join(release, "lib", "linked.dll"));
  await expect(checkWindowsCodex(home, "arm64")).rejects.toThrow(refused);
  unlinkSync(join(release, "lib", "linked.dll"));
  unlinkSync(helper);
  await expect(checkWindowsCodex(home, "arm64")).rejects.toThrow(refused);
  expect(listed.paths).toEqual([]);
}, LOADED_MS);
