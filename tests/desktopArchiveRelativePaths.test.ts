import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openDesktopZip } from "../scripts/lib/desktop-zip.mjs";

// On windows-latest, GNU tar under Git Bash reads "D:" in D:\a\...\x.tar.gz as a remote host ("tar (child): Cannot
// connect to D: resolve failed"). This Mac/Linux stand-in guards tar and zip against absolute paths, and gives the
// verifier only the tools it needs for tarballs.
const dir = mkdtempSync(join(tmpdir(), "amc-archive-relative-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const repo = resolve(".");
const version = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version as string;

function guardedBin(): string {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  for (const tool of ["tar", "zip"]) {
    const real = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    expect(real, `${tool} must be installed`).not.toBe("");
    writeFileSync(join(bin, tool), `#!/bin/sh
for a in "$@"; do
  case "$a" in /*|[A-Za-z]:*) echo "${tool} (child): Cannot connect to \${a%%:*}: resolve failed" >&2; exit 2;; esac
done
exec "${real}" "$@"
`, { mode: 0o755 });
  }
  const gzip = spawnSync("sh", ["-c", "command -v gzip"], { encoding: "utf8" }).stdout.trim();
  expect(gzip, "gzip must be installed").not.toBe("");
  symlinkSync(gzip, join(bin, "gzip"));
  return bin;
}

function standInNpmTarball(): string {
  const src = join(dir, "src");
  for (const file of ["package/package.json", "package/dist/cli.js", "package/scripts/postinstall.js", "package/LICENSE",
    "package/THIRD_PARTY_NOTICES", "package/dist/console/assets/look/fonts/jbmono-latin.woff2", "package/dist/console/assets/look/fonts/OFL.txt"]) {
    mkdirSync(join(src, file, ".."), { recursive: true });
    writeFileSync(join(src, file), "{}\n");
  }
  const name = `agent-maturity-compass-${version}.tgz`;
  expect(spawnSync("tar", ["-czf", name, "package"], { cwd: src }).status).toBe(0);
  return join(src, name);
}

describe.skipIf(process.platform === "win32")("desktop archives", () => {
  it("are made and verified with relative archive paths only, with no unzip on the verifier PATH", () => {
    const bin = guardedBin();
    const env = {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      AMC_DESKTOP_NPM_TARBALL: standInNpmTarball(),
      AMC_DESKTOP_PACKAGE_OUT: join(dir, "out")
    };
    const pack = spawnSync(process.execPath, ["scripts/package-desktop-installers.mjs"], { cwd: repo, env, encoding: "utf8" });
    expect(pack.stderr).not.toMatch(/Cannot connect/);
    expect(pack.status, pack.stderr).toBe(0);
    const verifyEnv = { ...env, PATH: bin };
    expect(spawnSync("unzip", [], { env: verifyEnv }).error).toMatchObject({ code: "ENOENT" });
    const verify = spawnSync(process.execPath, ["scripts/verify-desktop-installers.mjs"], { cwd: repo, env: verifyEnv, encoding: "utf8" });
    expect(verify.status, verify.stderr).toBe(0);
    expect(JSON.parse(verify.stdout)).toMatchObject({ status: "passed", packageCount: 3 });
  }, 180_000);
});

// libarchive ZIP writer output: a directory followed by a deflated file with a signed data descriptor.
const streamedZip = Buffer.from(
  "504b03041400000000000000210000000000000000000000000004001400616d632f555401000075780b000104000000000400000000" +
  "504b0304140008000800000021000000000000000000050000000f001400616d632f696e7374616c6c2e707331555401000075780b000104000000000400000000cb48cdc9c90700504b070886a610360700000005000000" +
  "504b0102140314000000000000002100000000000000000000000000040014000000000000000000ed4100000000616d632f555401000075780b000104000000000400000000" +
  "504b010214031400080008000000210086a6103607000000050000000f0014000000000000000000a48136000000616d632f696e7374616c6c2e707331555401000075780b000104000000000400000000" +
  "504b05060000000002000200970000008e0000000000", "hex"
);

function zipFixture(name: string, bytes: Buffer) {
  const path = join(dir, `${name}.zip`);
  writeFileSync(path, bytes);
  return path;
}

describe("desktop ZIP verification", () => {
  it("reads libarchive's streamed entry and matches required names exactly", () => {
    const zip = openDesktopZip(zipFixture("streamed", streamedZip));
    expect(zip.has("amc/install.ps1")).toBe(true);
    expect(zip.has("install.ps1")).toBe(false);
    expect(zip.read("amc/install.ps1").toString()).toBe("hello");
    expect(() => zip.read("install.ps1")).toThrow(/missing entry/);
  });

  it("rejects truncated archives, traversing names and corrupted entry data", () => {
    expect(() => openDesktopZip(zipFixture("truncated", streamedZip.subarray(0, -1)))).toThrow(/missing end of central directory/);
    const traversal = Buffer.from(streamedZip);
    for (const offset of [traversal.indexOf("amc/install.ps1"), traversal.lastIndexOf("amc/install.ps1")]) traversal.write("../", offset);
    expect(() => openDesktopZip(zipFixture("traversal", traversal))).toThrow(/unsafe entry name/);
    const corrupted = Buffer.from(streamedZip);
    const wrongCrc = 0;
    corrupted.writeUInt32LE(wrongCrc, corrupted.indexOf(Buffer.from("504b0708", "hex")) + 4);
    corrupted.writeUInt32LE(wrongCrc, corrupted.lastIndexOf(Buffer.from("504b0102", "hex")) + 16);
    const zip = openDesktopZip(zipFixture("corrupted", corrupted));
    expect(() => zip.read("amc/install.ps1")).toThrow(/size or CRC mismatch/);
  });
});
