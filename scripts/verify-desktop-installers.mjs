#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { openDesktopZip } from "./lib/desktop-zip.mjs";
import { assertNoAppleMetadata } from "./lib/tar-metadata.mjs";

const root = resolve(process.cwd());
const outRoot = resolve(root, process.env.AMC_DESKTOP_PACKAGE_OUT || "dist/installers");
const manifestPath = join(outRoot, "manifest.json");

function fail(message) {
  throw new Error(message);
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// GNU tar (Git Bash on Windows) reads "D:" in D:\a\... as a remote host, so tar runs in the archive's own
// folder and get its bare file name, never a path with a drive letter.
function archiver(command, flags, archivePath, entries = []) {
  return spawnSync(command, [...flags, basename(archivePath), ...entries], {
    cwd: dirname(archivePath),
    encoding: null,
    timeout: 60_000,
    maxBuffer: 100 * 1024 * 1024
  });
}

function list(command, flags, archivePath) {
  const result = archiver(command, flags, archivePath);
  if (result.status !== 0) {
    fail(`${command} ${flags.join(" ")} ${archivePath} failed\n${String(result.stdout ?? "")}\n${String(result.stderr ?? result.error ?? "")}`);
  }
  return result.stdout.toString("utf8");
}

function readArchiveEntry(archivePath, entry, zip) {
  if (zip) return zip.read(entry);
  const result = archiver("tar", ["-xOzf"], archivePath, [entry]);
  if (result.status !== 0) {
    fail(`could not read ${entry} from ${archivePath}\n${String(result.stderr ?? result.error ?? "")}`);
  }
  return result.stdout;
}

function assertArchiveContains(archivePath, entries, zip) {
  const listing = zip ? null : list("tar", ["-tzf"], archivePath);
  for (const entry of entries) {
    if (!(zip ? zip.has(entry) : listing.includes(entry))) {
      fail(`${archivePath} is missing ${entry}`);
    }
  }
}

if (!existsSync(manifestPath)) {
  fail(`missing desktop installer manifest: ${manifestPath}`);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

if (manifest.legalPosture?.includesCompetitorCode !== false) {
  fail("manifest must state that competitor code is not bundled");
}
if (manifest.legalPosture?.includesGitHubRepoSourceSnapshots !== false) {
  fail("manifest must state that GitHub repository source snapshots are not bundled");
}
if (manifest.legalPosture?.includesAcademicPaperText !== false) {
  fail("manifest must state that academic paper text is not bundled");
}
if (manifest.legalPosture?.includesArxivPdfContent !== false) {
  fail("manifest must state that arXiv/PDF content is not bundled");
}
if (manifest.legalPosture?.includesElectronRuntime !== false) {
  fail("manifest must state that Electron is not bundled");
}
if (manifest.legalPosture?.includesBundledBrowserRuntime !== false) {
  fail("manifest must state that a browser runtime is not bundled");
}

const tarballPath = resolve(root, manifest.npmTarball.path);
if (!existsSync(tarballPath)) {
  fail(`missing npm tarball: ${tarballPath}`);
}
if (sha256(tarballPath) !== manifest.npmTarball.sha256) {
  fail("npm tarball hash mismatch");
}

const tarballListing = list("tar", ["-tzf"], tarballPath);
for (const entry of ["package/package.json", "package/dist/cli.js", "package/scripts/postinstall.js", "package/LICENSE"]) {
  if (!tarballListing.includes(entry)) {
    fail(`npm tarball is missing ${entry}`);
  }
}

const requiredPlatforms = new Set(["macos-universal", "linux-x64", "windows-x64"]);
for (const pkg of manifest.packages ?? []) {
  requiredPlatforms.delete(pkg.platform);
  const archivePath = resolve(root, pkg.archive.path);
  if (!existsSync(archivePath)) {
    fail(`missing archive for ${pkg.platform}: ${archivePath}`);
  }
  if (sha256(archivePath) !== pkg.archive.sha256) {
    fail(`archive hash mismatch for ${pkg.platform}`);
  }
  const base = `amc-${manifest.packageVersion}-${pkg.platform}`;
  const appResources = `${base}/Agent Maturity Compass Studio.app/Contents/Resources`;
  const platformEntries = pkg.kind === "windows"
    ? [
      `${base}/install.ps1`,
      `${base}/install.cmd`,
      `${base}/Agent Maturity Compass Studio.ps1`,
      `${base}/Agent Maturity Compass Studio.cmd`,
      `${base}/amc-studio.ico`,
      `${base}/README.md`,
      `${base}/LEGAL_NOTICE.md`,
      `${base}/agent-maturity-compass-${manifest.packageVersion}.tgz`
    ]
    : [
      `${base}/install.sh`,
      `${base}/README.md`,
      `${base}/LEGAL_NOTICE.md`,
      `${base}/agent-maturity-compass-${manifest.packageVersion}.tgz`,
      ...(pkg.platform === "macos-universal"
        ? [
          `${base}/Agent Maturity Compass Studio.app/Contents/Info.plist`,
          `${base}/Agent Maturity Compass Studio.app/Contents/PkgInfo`,
          `${base}/Agent Maturity Compass Studio.app/Contents/MacOS/Agent Maturity Compass Studio`,
          `${base}/Agent Maturity Compass Studio.app/Contents/Resources/README.md`,
          `${base}/Agent Maturity Compass Studio.app/Contents/Resources/launch-studio.sh`,
          `${appResources}/agent-maturity-compass-${manifest.packageVersion}.tgz`
        ]
        : [
          `${base}/launch-studio.sh`,
          `${base}/amc-studio.sh`,
          ...[48, 128, 256, 512].map((size) => `${base}/icons/hicolor/${size}x${size}/apps/agent-maturity-compass-studio.png`)
        ])
    ];
  const zip = archivePath.endsWith(".zip") ? openDesktopZip(archivePath) : null;
  assertArchiveContains(archivePath, platformEntries, zip);
  if (!zip) assertNoAppleMetadata(archivePath);
  const packageEntries = [`${base}/agent-maturity-compass-${manifest.packageVersion}.tgz`];
  if (pkg.platform === "macos-universal") {
    // The app carries its own copy so it still starts after it is moved out of the extracted folder.
    packageEntries.push(`${appResources}/agent-maturity-compass-${manifest.packageVersion}.tgz`);
  }
  for (const packageEntry of packageEntries) {
    const packagedTarball = readArchiveEntry(archivePath, packageEntry, zip);
    if (createHash("sha256").update(packagedTarball).digest("hex") !== manifest.npmTarball.sha256) {
      fail(`nested npm tarball hash mismatch for ${packageEntry}`);
    }
  }
  const installerEntry = `${base}/${pkg.kind === "windows" ? "install.ps1" : "install.sh"}`;
  const installer = readArchiveEntry(archivePath, installerEntry, zip).toString("utf8");
  if (!installer.includes(manifest.npmTarball.sha256)) {
    fail(`installer does not pin the nested npm tarball hash for ${pkg.platform}`);
  }
  if (pkg.kind === "windows" && !installer.includes("Get-FileHash")) {
    fail("Windows installer must verify the nested npm tarball with Get-FileHash");
  }
  if (pkg.kind !== "windows" && !installer.match(/sha256sum|shasum -a 256/)) {
    fail(`Unix installer must verify the nested npm tarball for ${pkg.platform}`);
  }
  // The Studio launchers install the runtime too, so each must pin the same digest.
  const launcherEntries = pkg.platform === "macos-universal"
    ? [`${appResources}/launch-studio.sh`]
    : pkg.kind === "windows" ? [`${base}/Agent Maturity Compass Studio.ps1`] : [`${base}/launch-studio.sh`];
  for (const entry of launcherEntries) {
    const launcher = readArchiveEntry(archivePath, entry, zip).toString("utf8");
    if (!launcher.includes(manifest.npmTarball.sha256)) {
      fail(`${entry} does not pin the nested npm tarball hash`);
    }
    // On upgrade a launcher stops the previous Studio only when that pid's command line is the Studio daemon:
    // a stale state file's pid may now belong to another program.
    if (!launcher.includes("_studio-daemon")) {
      fail(`${entry} does not check the _studio-daemon identity before stopping the previous Studio`);
    }
  }
  if (pkg.platform === "macos-universal" && !pkg.appLaunchers?.some((launcher) => launcher.kind === "macos-app-bundle")) {
    fail("macOS package must declare the Studio app launcher in appLaunchers");
  }
  if (pkg.kind === "windows" && !pkg.appLaunchers?.some((launcher) => launcher.kind === "windows-command-launcher")) {
    fail("Windows package must declare the Studio command launcher in appLaunchers");
  }
  if (pkg.platform === "linux-x64" && !pkg.appLaunchers?.some((launcher) => launcher.kind === "linux-terminal-launcher")) {
    fail("Linux package must declare the Studio launcher in appLaunchers");
  }
}

if (requiredPlatforms.size > 0) {
  fail(`missing platform package(s): ${[...requiredPlatforms].join(", ")}`);
}

console.log(JSON.stringify({
  status: "passed",
  manifest: manifestPath,
  packageVersion: manifest.packageVersion,
  packageCount: manifest.packages.length,
  platforms: manifest.packages.map((pkg) => pkg.platform)
}, null, 2));
