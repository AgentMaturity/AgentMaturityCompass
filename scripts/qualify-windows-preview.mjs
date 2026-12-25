#!/usr/bin/env node
/** Run the embedded runtime on a matching Windows host. The interactive window is a separate acceptance step. */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { machine, release, tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { checkPackContents } from "./check-pack-contents.mjs";
import { isolatedInstallEnvironment } from "./packed-install-check.mjs";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const moduleName = "github.com/AgentMaturity/AgentMaturityCompass/scripts/desktop/windows";
const required = ["TestProtectedWindowsProfile", "TestWindowsEnvironmentAndJob", "TestPackagedEngine", "TestNativeStudioRestart"];
const node = "22.23.1", sqlite = "12.11.1";
const hashFile = file => createHash("sha256").update(readFileSync(file)).digest("hex");

// go test can exit successfully after skipping every opt-in check. Only count complete
// test results in the launcher package, never log messages or subtests.
export function requiredWindowsTests(output) {
  const events = output.trim().split(/\r?\n/).map(line => JSON.parse(line))
    .filter(event => event.Package === moduleName && ["pass", "fail", "skip"].includes(event.Action));
  for (const name of [...required, undefined]) {
    const results = events.filter(event => event.Test === name);
    if (results.length !== 1 || results[0].Action !== "pass") throw new Error(`Missing unique pass for ${name ?? "Windows package"}`);
  }
  return [...required];
}

function run(file, args, cwd, env) {
  const result = spawnSync(file, args, { cwd, env, encoding: "utf8", timeout: 16 * 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  if (result.error || result.status !== 0) {
    // A report never includes command output, local profile data or setup codes.
    if (file === "go" && args[0] === "test" && result.stdout) {
      const failures = result.stdout.split(/\r?\n/).flatMap(line => {
        try {
          const event = JSON.parse(line);
          return event.Action === "fail" && /^Test[A-Za-z\d_]+$/.test(event.Test) ? [event.Test] : [];
        } catch { return []; }
      });
      if (failures.length) console.error("Failed Windows checks", failures);
    } else if (file === "go" && result.stderr) console.error(result.stderr.slice(-2000));
    throw new Error(`${file === "go" ? "go" : "Build"} ${args[file === process.execPath ? 1 : 0]} failed (${result.error?.code ?? result.status})`);
  }
  return result.stdout;
}

async function fetchSources(dir) {
  for (const arch of ["x64", "arm64"]) {
    for (const url of [
      `https://nodejs.org/dist/v${node}/node-v${node}-win-${arch}.zip`,
      `https://github.com/WiseLibs/better-sqlite3/releases/download/v${sqlite}/better-sqlite3-v${sqlite}-node-v127-win32-${arch}.tar.gz`
    ]) {
      const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
      if (!response.ok) throw new Error(`Runtime download failed: ${response.status}`);
      writeFileSync(join(dir, url.split("/").at(-1)), new Uint8Array(await response.arrayBuffer()), { flag: "wx" });
    }
  }
}

function buildEnvironment() {
  const env = { ...process.env, GOWORK: "off", GOFLAGS: "-mod=readonly", CGO_ENABLED: "0" };
  for (const key of Object.keys(env)) {
    if (/^(AMC_|NODE_PATH$|NODE_OPTIONS$|GOOS$|GOARCH$)|(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)$/i.test(key)) delete env[key];
  }
  return env;
}

// This part can also be exercised on a cross-build host. No native pass is issued here.
/** @param {{arch: string, source?: string, root?: string, expectedCommit?: string}} options */
export async function buildWindowsPreview({ arch, source, root = process.cwd(), expectedCommit }) {
  if (!["x64", "arm64"].includes(arch)) throw new Error("Choose x64 or arm64");
  const npm = process.env.npm_execpath;
  if (!npm || !isAbsolute(npm) || !/[/\\]npm-cli\.js$/i.test(npm)) throw new Error("Use npm run qualify:windows-preview");
  const scratch = mkdtempSync(join(tmpdir(), "amc-preview-check-"));
  const home = join(scratch, "home"), consumer = join(scratch, "consumer"), out = join(scratch, "output");
  mkdirSync(home);
  mkdirSync(consumer);
  const env = buildEnvironment();
  const clean = isolatedInstallEnvironment(env, home);
  for (const file of [clean.npm_config_userconfig, clean.npm_config_globalconfig]) writeFileSync(file, "", { flag: "wx" });
  // Never attribute an ignored dist tree from another revision to this checkout.
  // Use the package's clean prebuild even when the invoking npm disabled lifecycle scripts.
  const candidate = windowsPreviewCommit(root, expectedCommit);
  run(process.execPath, [npm, "run", "build", "--ignore-scripts=false"], root, clean);
  windowsPreviewCommit(root, candidate);
  const pack = run(process.execPath, [npm, "pack", "--ignore-scripts", "--json", "--pack-destination", scratch], root, clean);
  const packages = JSON.parse(pack);
  if (packages.length !== 1 || !/^agent-maturity-compass-[\w.-]+\.tgz$/.test(packages[0].filename)) throw new Error("Unexpected packed files");
  const tarball = join(scratch, packages[0].filename);
  const scan = checkPackContents(root, tarball);
  if (scan.forbidden.length || scan.secretScan !== "PASS") throw new Error("The package did not pass the contents and secret checks");
  // The packer reads the locked archives directly from this private npm cache. It checks
  // their SHA-512 and adds the pinned SQLite binary separately, without running install scripts.
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ private: true, overrides: { "better-sqlite3": sqlite } }));
  run(process.execPath, [npm, "install", "--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev", tarball], consumer, clean);
  if (!source) await fetchSources(scratch);

  const dir = join(root, "scripts/desktop/windows");
  run("go", ["mod", "download"], dir, env);
  run("go", ["mod", "verify"], dir, env);
  run("go", ["vet", "./..."], dir, env);
  const build = run("go", ["run", "./pack"], dir, {
    ...env, AMC_PREVIEW_CONSUMER: consumer, AMC_DESKTOP_NPM_TARBALL: tarball,
    AMC_WINDOWS_RUNTIME_SOURCE: source ?? scratch, AMC_DESKTOP_PACKAGE_OUT: out
  });
  const folder = /^Build folder: (.+)$/m.exec(build)?.[1];
  if (!folder || !isAbsolute(folder) || !build.includes(` from package ${scan.sha256},`)) throw new Error("Unexpected Windows build or package digest");
  const payload = join(folder, arch, "runtime.zip");
  const exe = `AMC Preview Windows ${arch}.exe`;
  const runtime = hashFile(payload), launcher = hashFile(join(out, exe));
  const lines = build.split(/\r?\n/);
  if (!lines.includes(`${arch} runtime ${runtime} verified`) || !lines.includes(`${launcher}  ${exe}`)) {
    throw new Error("Windows build digests do not match");
  }
  return { payload, hashes: { package: scan.sha256, runtime, launcher } };
}

/** The builders copy sources and packaged assets, including files hidden by ignore rules. */
export function windowsPreviewCommit(root, expected) {
  const env = buildEnvironment();
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  const commit = run("git", ["rev-parse", "HEAD"], root, env).trim();
  // Include the verifier bundle and the manifest and receipt directories traversed by copy-build-assets.
  const inputs = ["scripts", "src", "catalog", "deploy/apparmor", "packages/verifier/src",
    "docs/adapters/manifests", ":(glob)qualification/*/*.json"];
  if (!/^[0-9a-f]{40}$/.test(commit) || (expected && expected !== commit) ||
      run("git", ["status", "--porcelain", "--untracked-files=all"], root, env).trim() ||
      run("git", ["ls-files", "--others", "--", ...inputs], root, env).trim()) {
    throw new Error("Build the clean candidate commit");
  }
  return commit;
}

async function qualify(arch) {
  const target = arch === "x64" ? "amd64" : "arm64";
  if (process.platform !== "win32" || !["x64", "arm64"].includes(arch) || process.arch !== arch ||
      machine() !== (arch === "x64" ? "x86_64" : "arm64")) {
    throw new Error("This check requires native Windows with the requested x64 or arm64 CPU.");
  }
  const env = buildEnvironment(), root = process.cwd(), dir = join(root, "scripts/desktop/windows");
  const tool = JSON.parse(run("go", ["env", "-json", "GOOS", "GOARCH", "GOHOSTARCH", "GOVERSION"], dir, env));
  if (tool.GOOS !== "windows" || tool.GOARCH !== target || tool.GOHOSTARCH !== target) throw new Error("Use native Windows Go for this CPU");
  const commit = windowsPreviewCommit(root, process.env.GITHUB_SHA);
  const folder = resolve("tmp/windows-preview");
  mkdirSync(resolve("tmp"), { recursive: true });
  mkdirSync(folder);
  const report = { schema: "amc.windows-preview/1", commit, platform: process.platform, arch, os: release(),
    node: process.version, go: tool.GOVERSION, status: "failed", interactiveWindow: "not-run", signedInstaller: "not-tested" };
  try {
    const { hashes, payload } = await buildWindowsPreview({ arch, root, expectedCommit: commit });
    report.sha256 = hashes;
    const output = run("go", ["test", "-count=1", "-timeout", "15m", "-json", "./..."], dir,
      { ...env, AMC_TEST_WINDOWS_PAYLOAD: payload, AMC_TEST_WINDOWS_HASH: hashes.runtime });
    windowsPreviewCommit(root, commit);
    report.passed = requiredWindowsTests(output);
    report.status = "passed";
  } finally {
    const body = JSON.stringify({ ...report, recordedAt: new Date().toISOString() }, null, 2);
    writeFileSync(join(folder, "report.json"), body + "\n", { flag: "wx" });
    console.log(body);
  }
}

if (isEntrypoint(import.meta.url)) await qualify(process.argv[2] ?? process.arch);
