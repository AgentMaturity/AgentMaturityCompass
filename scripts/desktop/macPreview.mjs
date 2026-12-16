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

// Optional. Never download a model implicitly or package an arbitrary local inference executable.
function includeLocalModel(resources, run) {
  if (!process.env.AMC_PREVIEW_INFERENCE) return undefined;
  const input = realpathSync(process.env.AMC_PREVIEW_INFERENCE);
  const engine = join(input, "server.tgz"), model = join(input, "Qwen3-4B-Instruct-2507-Q4_K_M.gguf"), license = join(input, "QWEN-LICENSE");
  const inference = join(resources, "inference");
  const modelSha256 = "3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597";
  const engineSha256 = "2aabc6be47f7287c30c734c6af2118a765b8e1db17bde84af3a34c134561d84b";
  if (hash(engine) !== engineSha256 || hash(license) !== "832dd9e00a68dd83b3c3fb9f5588dad7dcf337a0db50f7d9483f310cd292e92e")
    throw new Error("Wrong llama.cpp build or model license.");
  mkdirSync(inference);
  const file = join(inference, "model.gguf");
  // Ask macOS for a copy-on-write clone of the large model. The app must also work on a separate volume.
  run("/bin/cp", ["-c", model, file]);
  const digest = run("/usr/bin/shasum", ["-a", "256", file]).stdout.split(/\s/)[0];
  if (digest !== modelSha256) throw new Error("The supplied model did not match the pinned Q4_K_M file.");
  const entries = run("/usr/bin/tar", ["tf", engine]).stdout.split("\n").filter(name =>
    /^llama-b13171\/(LICENSE|llama-server|libllama-server-impl\.dylib|lib(?:llama(?:-common)?|ggml(?:-cpu|-rpc|-base|-metal|-blas)?|mtmd)(?:[.0-9]+)?\.dylib)$/.test(name));
  run("/usr/bin/tar", ["xf", engine, "--strip-components", "1", "-C", inference, ...entries]);
  run(join(inference, "llama-server"), ["--version"]);
  cpSync(license, join(inference, "QWEN-LICENSE"));
  cpSync(join(here, "serve.mjs"), join(inference, "serve.mjs"));
  inspect(realpathSync(inference));
  return { model: "Qwen3-4B-Instruct-2507-Q4_K_M", modelSha256, license: "Apache-2.0",
    source: "https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/tree/a06e946bb6b655725eafa393f4a9745d460374c9",
    engine: "https://github.com/ggml-org/llama.cpp/releases/tag/b13171", engineSha256, engineLicense: "MIT" };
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
  const installed = JSON.parse(readFileSync(join(modules, pkg.name, "package.json"), "utf8"));
  if (pkg.amcDesktopProtocol !== "amc-studio-desktop/1" || installed.amcDesktopProtocol !== pkg.amcDesktopProtocol ||
      installed.name !== pkg.name || installed.version !== pkg.version) {
    throw new Error("The installed AMC package has an incompatible desktop protocol.");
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
    platform: process.platform, arch: process.arch, components, inference: includeLocalModel(resources, run) };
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
