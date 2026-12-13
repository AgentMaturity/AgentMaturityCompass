// Build a local, ad hoc signed Apple Silicon preview from the independently installed consumer tested by packed-install-check.
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const hash = (file, algorithm = "sha256", encoding = "hex") => createHash(algorithm).update(readFileSync(file)).digest(encoding);
const here = fileURLToPath(new URL(".", import.meta.url));

function inspect(dir) {
  for (const item of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = join(item.parentPath, item.name);
    if (item.isSymbolicLink()) {
      if (!realpathSync(file).startsWith(dir + sep)) throw new Error(`External runtime symlink at ${file}`);
    } else if (!item.isDirectory() && !item.isFile()) {
      throw new Error(`Unexpected file type at ${file}`);
    }
    if (/^(\.amc|\.npmrc|\.env(?:\..*)?)$|\.(?:sqlite|pem|p12|key|amcvault|log)$/i.test(item.name)) throw new Error(`Unexpected runtime file ${file}`);
  }
}

export function installPreviewRuntime(resources, tarball, run, pkg) {
  const consumer = realpathSync(process.env.AMC_PREVIEW_CONSUMER);
  const node = realpathSync(process.env.AMC_PREVIEW_NODE);
  const modules = join(consumer, "node_modules");
  inspect(modules);
  const lock = JSON.parse(readFileSync(join(consumer, "package-lock.json"), "utf8"));
  const packages = Object.entries(lock.packages).filter(([key]) => key.length > 0);
  const app = packages.filter(([key]) => key.endsWith("node_modules/" + pkg.name));
  if (app.length !== 1 || app[0][1].version !== pkg.version || app[0][1].integrity !== "sha512-" + hash(tarball, "sha512", "base64")) {
    throw new Error("The installed consumer must match the preview tarball exactly.");
  }
  const executable = join(node, "bin", "node");
  run("codesign", ["--verify", "--strict", executable]);
  if (!run("codesign", ["-dv", "--verbose=4", executable]).stderr.includes("TeamIdentifier=HX7739G8FX\n") ||
      hash(executable) !== hash(process.execPath) || !existsSync(join(node, "LICENSE"))) {
    throw new Error("Build with the same signed Node.js Foundation binary that passed the installed test, and supply its license.");
  }
  const runtime = join(resources, "runtime");
  mkdirSync(join(runtime, "bin"), { recursive: true });
  cpSync(executable, join(runtime, "bin/node"));
  cpSync(join(node, "LICENSE"), join(runtime, "NODE-LICENSE"));
  cpSync(join(here, "recorder.mjs"), join(resources, "recorder.mjs"));
  cpSync(modules, join(runtime, "node_modules"), {
    recursive: true, verbatimSymlinks: true,
    filter: file => ![".package-lock.json", ".cache", ".amc-abi-ok"].includes(basename(file))
  });
  // Keep the production component inventory without absolute paths from the staging machine.
  const components = packages.map(([key, { version, integrity, license }]) => ({
    name: key.split("node_modules/").pop(), version, integrity, license
  })).sort((a, b) => a.name.localeCompare(b.name));
  const record = { release: "local preview", packageSha256: hash(tarball), node: process.version, nodeSha256: hash(executable),
    platform: process.platform, arch: process.arch, components };
  writeFileSync(join(runtime, "components.json"), JSON.stringify(record, null, 2) + "\n");
  // Some subprocesses deliberately inherit no flags. Prevent optional caches and ABI stamps in the sealed bundle.
  for (const item of readdirSync(runtime, { withFileTypes: true, recursive: true })) {
    if (item.isSymbolicLink()) continue;
    const path = join(item.parentPath, item.name);
    chmodSync(path, statSync(path).mode & 0o555);
  }
  chmodSync(runtime, 0o555);
  writeFileSync(join(resources, "README.md"), `# AMC Preview

This local Apple Silicon build includes Node.js and AMC ${pkg.version}. It stores your workspace in ~/Library/Application Support/Agent Maturity Compass Preview and uses your login keychain. Start with fictional data. Choosing a connected model sends the request to that model. Review the output before using it.

This app has a local ad hoc signature. It has no Apple notarization or independent safety approval. See runtime/components.json for the package hashes and runtime/NODE-LICENSE for license details.
`);
}

export function buildPreview({ out, writeApp, name, run }) {
  if (process.platform !== "darwin" || process.arch !== "arm64" || !process.env.AMC_DESKTOP_PACKAGE_OUT ||
      !process.env.AMC_PREVIEW_CONSUMER || !process.env.AMC_PREVIEW_NODE || !process.env.AMC_DESKTOP_NPM_TARBALL) {
    throw new Error("Local Mac previews need an explicit fresh output directory, checked tarball, installed consumer and signed Node distribution.");
  }
  const archive = resolve(process.env.AMC_DESKTOP_NPM_TARBALL);
  const digest = hash(archive);
  mkdirSync(out, { mode: 0o700 }); // Refuse to replace even another preview.
  writeApp(out, basename(archive), digest);
  const path = join(out, name);
  run("codesign", ["--verify", "--deep", "--strict", path]);
  console.log(JSON.stringify({ packageSha256: digest, localMacPreview: path }));
}
