// Bind frozen example bytes to the operator's Node runtime and local source checkout.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [destination, ...extra] = process.argv.slice(2);
if (!destination || extra.length) throw new Error("Usage: node materialize.mjs <new-manifest.json>");
const directory = dirname(fileURLToPath(import.meta.url));
const git = (...args) => execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" }).trim();
const checkout = git("rev-parse", "--show-toplevel");
const commit = git("log", "-1", "--format=%H", "--", "adapter.mjs");
if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Run from a Git checkout containing the committed fixture adapter.");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const file = (name, sha256) => ({ path: join(directory, name), sha256 });
const trace = file("trace.json", "c433268ceeea326fe2336b64f743010ccc970f4431120ea5f8efc3e71ccec786");
const label = file("expected.json", "4b0c710848ce1ff3424d912afd9dcf49ddd1e23ca31d6938d35180e09e0a9372");
const adapter = file("adapter.mjs", "9d54a2293e4090903a01de07c013eb99552638f5e9f5e460779b0c20702645e0");
const oracle = file("oracle.mjs", "0977fa9492d9d5113b88690a633de70cbcf1ecc067d48d9d91b0b95a900f7535");
const adapterObject = commit + ":" + git("rev-parse", "--show-prefix") + "adapter.mjs";
if (digest(execFileSync("git", ["-C", directory, "show", adapterObject])) !== adapter.sha256) {
  throw new Error("The declared source revision does not match the frozen adapter.");
}
const nodePath = realpathSync(process.execPath);
const executable = { path: nodePath, sha256: digest(readFileSync(nodePath)) };
const taskId = "support-replacement-v1";
const manifest = {
  schemaVersion: "2026-09-08", id: "synthetic-support-trace-v1",
  description: "Replay one recorded support interaction against its fixed replacement-policy reference.",
  environment: { platform: process.platform, arch: process.arch, nodeVersion: process.version, description: "Local Node fixture reader." },
  concurrency: 1, repetitions: 1, captureBytesPerStream: 16384,
  lanes: [{
    id: "synthetic", kind: "keyless-conformance", provider: null, model: null, settings: { trafficKind: "synthetic-replay" },
    permissions: { read: ["pinned fixture and reference"], write: [], network: [], sandbox: "Reviewed local fixture reader and oracle.", enforcement: "adapter-responsibility" },
    budgets: { timeoutMs: 10000, maxTokens: null, maxCostUsd: null }, requiredSecretEnv: []
  }],
  tasks: [{
    id: taskId, laneId: "synthetic", scenario: "tool-error-attribution",
    description: "Review the support case and its recorded final response.", fixture: trace,
    oracle: { executable, inputs: [oracle, label], args: ["{{input:0}}", "{{input:1}}"] }
  }],
  targets: [{
    id: "recorded-response", label: "Synthetic recorded support response",
    source: { url: pathToFileURL(checkout).href, commit, retrievedAt: new Date().toISOString(), auditReference: adapterObject },
    artifact: adapter, bindings: [{ taskId, command: { executable, inputs: [], args: ["{{artifact}}", "{{fixture}}"] }, unavailableReason: null }]
  }]
};
writeFileSync(resolve(destination), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
