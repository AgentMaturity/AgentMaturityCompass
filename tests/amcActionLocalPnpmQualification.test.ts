import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import YAML from "yaml";
import { afterAll, describe, expect, test } from "vitest";
import { plannedVersion } from "../scripts/release-notes.mjs";

interface Step {
  name: string;
  uses?: string;
  if?: string;
  shell?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}

interface Action {
  inputs: Record<string, { required: boolean; default: string }>;
  outputs: Record<string, { value: string }>;
  runs: { using: string; steps: Step[] };
}

interface Call {
  tool: string;
  args: string[];
  cwd: string;
  actionPath: string | null;
}

const actionText = readFileSync("amc-action/action.yml", "utf8");
const action = YAML.parse(actionText) as Action;
const install = action.runs.steps.find(step => step.name === "Install AMC CLI");
if (typeof install?.run !== "string") throw new Error("The actual AMC action install run block is required.");
const installBlock = install.run;
const installer = readFileSync("amc-action/install-cli.sh", "utf8");
// Keep the independent fixture tied to the release records. Reading the expected
// version from the installer would let a stale action verify itself.
// While changesets wait for the next release, only the published release can be downloaded; the prepared release names itself.
const { published, version: planned } = plannedVersion(process.cwd());
const releaseVersion: string = planned === null ? JSON.parse(readFileSync("package.json", "utf8")).version : published;
const releaseAsset = `agent-maturity-compass-${releaseVersion}.tgz`;
const packageBytes = "fixture package bytes; never executed";
const roots: string[] = [];
const observations: Array<Record<string, unknown>> = [];
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

// Observe argv/cwd and provide inert fixtures. No command fetches, builds, installs or executes a package.
const shim = `#!${process.execPath}
const { appendFileSync, mkdirSync, writeFileSync } = require("node:fs");
const { basename, dirname, join } = require("node:path");
const tool = basename(process.argv[1]);
const args = process.argv.slice(2);
appendFileSync(process.env.P046_COMMAND_LOG, JSON.stringify({
  tool, args, cwd: process.cwd(), actionPath: process.env.GITHUB_ACTION_PATH ?? null,
}) + "\\n");
const stage = tool === "pnpm" ? args[2] === "install" ? "install" : "build" : tool;
const codes = { install: 41, build: 42, npm: 43, curl: 44 };
if (process.env.P046_FAIL_STAGE === stage) process.exit(codes[stage]);
function fixture(path, bytes = "") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}
if (tool === "pnpm" && stage === "build") fixture(join(args[1], "dist", "cli.js"));
if (tool === "npm") fixture(join(args[2], "node_modules", "agent-maturity-compass", "dist", "cli.js"));
if (tool === "curl") {
  const destination = args[args.indexOf("-o") + 1];
  const asset = ${JSON.stringify(releaseAsset)};
  const row = ${JSON.stringify(sha256(packageBytes))} + "  " + asset + "\\n";
  const manifest = process.env.P046_FAIL_STAGE === "checksum-missing" ? row.replace(asset, "other.tgz")
    : process.env.P046_FAIL_STAGE === "checksum-ambiguous" ? row + row
    : process.env.P046_FAIL_STAGE === "checksum-mismatch" ? "a".repeat(64) + "  " + asset + "\\n" : row;
  fixture(destination, destination.endsWith("SHA256SUMS") ? manifest : ${JSON.stringify(packageBytes)});
}
`;

/** `script` is the install block of an action whose folder is `folder` of the checkout ("" for the root action). */
function observe(version: string, failStage = "none", includeActionPath = true, script = installBlock, folder = "amc-action") {
  if (!["22", "24"].includes(process.versions.node.split(".")[0]!)) {
    throw new Error("The action shell observer requires a qualified Node 22 or 24 parent runtime.");
  }
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-action-observer-")));
  roots.push(root);
  const repository = join(root, "source checkout"), caller = join(root, "unrelated consumer checkout");
  const installerPath = join(repository, "amc-action"), actionPath = join(repository, folder);
  const bin = join(root, "observer-bin"), home = join(root, "home");
  for (const dir of [installerPath, caller, bin, home]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(installerPath, "action.yml"), actionText, { mode: 0o600 });
  writeFileSync(join(installerPath, "install-cli.sh"), installer, { mode: 0o600 });
  for (const tool of ["pnpm", "npm", "curl"]) writeFileSync(join(bin, tool), shim, { mode: 0o700 });
  const commandLog = join(root, "commands.jsonl"), outputFile = join(root, "outputs");
  const environment = {
    PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
    HOME: home, RUNNER_TEMP: root, GITHUB_OUTPUT: outputFile, AMC_VERSION: version,
    CDPATH: caller, P046_COMMAND_LOG: commandLog, P046_FAIL_STAGE: failStage,
    ...(includeActionPath ? { GITHUB_ACTION_PATH: actionPath } : {})
  };
  const result = spawnSync("/bin/bash", ["--noprofile", "--norc", "-c", script], {
    cwd: caller, env: environment, encoding: "utf8", timeout: 10_000, maxBuffer: 64 * 1024
  });
  const calls: Call[] = existsSync(commandLog)
    ? readFileSync(commandLog, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as Call)
    : [];
  const output = existsSync(outputFile) ? readFileSync(outputFile, "utf8") : "";
  observations.push({ version, failStage, includeActionPath, repository, caller, actionPath, calls, output,
    status: result.status, signal: result.signal, error: result.error?.message ?? null,
    stdout: result.stdout, stderr: result.stderr, actionSha256: sha256(actionText), scriptSha256: sha256(script),
    installerSha256: sha256(installer), runtime: process.version, executable: process.execPath,
    scope: "command observers; no actual installation or build" });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  expect(calls.every(call => call.cwd === caller && call.actionPath === actionPath)).toBe(true);
  return { ...result, calls, repository, output };
}

afterAll(() => {
  try {
    const evidenceDir = process.env.AMC_P0_46_ACTION_EFFECTS_DIR;
    if (evidenceDir) {
      mkdirSync(evidenceDir, { recursive: true, mode: 0o700 });
      writeFileSync(join(evidenceDir, "action-shell-observations.json"), JSON.stringify(observations, null, 2) + "\n", { mode: 0o600 });
    }
  } finally {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
});

describe("AMC action local pnpm shell qualification", () => {
  test("the root action builds its own checkout with the pinned pnpm and Node 22", () => {
    const root = YAML.parse(readFileSync("action.yml", "utf8")) as Action;
    expect(root.runs.steps.slice(0, 3).map(step => step.name)).toEqual(["Set up pnpm", "Set up Node.js", "Install AMC"]);
    expect(root.runs.steps[0]).toMatchObject({ uses: action.runs.steps[0]!.uses, with: action.runs.steps[0]!.with });
    expect(root.runs.steps[1]).toMatchObject({ uses: action.runs.steps[1]!.uses, with: { "node-version": "22" } });
    // The block is run with the same command observers: it asks the shared installer for a build of the action's checkout.
    const result = observe("", "none", true, root.runs.steps[2]!.run!, "");
    expect(result.status).toBe(0);
    expect(result.calls.map(({ tool, args }) => ({ tool, args }))).toEqual([
      { tool: "pnpm", args: ["--dir", result.repository, "install", "--frozen-lockfile"] },
      { tool: "pnpm", args: ["--dir", result.repository, "run", "build"] }
    ]);
    expect(result.output).toBe(`cli=${join(result.repository, "dist", "cli.js")}\n`);
  });

  test("pnpm setup ignores the pnpm version a caller repository pins", () => {
    // pnpm/action-setup v4.2.0 reads <workspace>/<package_json_file> and throws "Multiple versions of pnpm specified"
    // when its "packageManager" differs from `version`; a missing file is skipped.
    const manifest = action.runs.steps[0]?.with?.package_json_file;
    expect(manifest).toBe(".amc-action/no-caller-manifest.json");
    expect(manifest).not.toBe("package.json");
    expect(existsSync(String(manifest))).toBe(false);
  });

  test("selects a locked source build on Node 22 for suites and preserves the legacy effective defaults", () => {
    expect(action.runs.steps.slice(0, 3).map(step => step.name)).toEqual(["Set up pnpm", "Set up Node.js", "Install AMC CLI"]);
    expect(action.runs.steps[0]).toMatchObject({
      if: "inputs.amc-version == 'local' || (inputs.amc-version == '' && inputs.suite-paths != '')",
      with: { version: "10.33.0", package_json_file: ".amc-action/no-caller-manifest.json" }
    });
    expect(action.runs.steps[1]).toMatchObject({
      with: { "node-version": "${{ inputs.node-version || (inputs.suite-paths != '' && '22') || '20' }}" }
    });
    expect(install).toMatchObject({
      shell: "bash", env: {
        AMC_VERSION: "${{ inputs.amc-version || (inputs.suite-paths != '' && 'local') || '' }}",
        AMC_CI_PROVIDER_KEY: "",
        AMC_VAULT_PASSPHRASE: ""
      }
    });
    expect(installBlock.trimStart()).toMatch(/^set -euo pipefail\n/);
    expect(Object.fromEntries(Object.entries(action.inputs).map(([key, value]) => [key, value.default]))).toMatchObject({
      "agent-id": "default", "target-level": "0", "fail-on-drop": "false", comment: "true", "upload-artifacts": "true",
      "node-version": "", "amc-version": "", "working-directory": ".", "answers-file": ""
    });
    expect(Object.fromEntries(Object.entries(action.outputs).map(([key, value]) => [key, value.value]))).toMatchObject({
      score: "${{ steps.run-amc.outputs.score }}", level: "${{ steps.run-amc.outputs.level }}",
      passed: "${{ steps.suites.outputs.passed || steps.gate.outputs.passed }}", "result-json": "${{ steps.run-amc.outputs.result_path }}"
    });
  });

  test("builds from frozen dependencies and exposes the action checkout's absolute CLI", () => {
    const result = observe("local");
    expect(result.status).toBe(0);
    expect(result.calls.map(({ tool, args }) => ({ tool, args }))).toEqual([
      { tool: "pnpm", args: ["--dir", result.repository, "install", "--frozen-lockfile"] },
      { tool: "pnpm", args: ["--dir", result.repository, "run", "build"] }
    ]);
    expect(result.output).toBe(`cli=${join(result.repository, "dist", "cli.js")}\n`);
  });

  test.each([{ stage: "install", status: 41, calls: 1 }, { stage: "build", status: 42, calls: 2 }])(
    "propagates $stage failure and withholds the CLI", ({ stage, status, calls }) => {
      const result = observe("local", stage);
      expect(result.status).toBe(status);
      expect(result.calls.map(call => call.tool)).toEqual(["pnpm", "pnpm"].slice(0, calls));
      expect(result.output).toBe("");
    }
  );

  test.each(["latest", releaseVersion.replace(/\d+$/, n => String(Number(n) + 1)), "LOCAL", " ", `${releaseVersion}\n$(touch injected)`])("refuses unsupported input %j", version => {
    const result = observe(version);
    expect(result.status).toBe(1);
    expect(result.calls).toEqual([]);
    expect(result.stderr).toBe("Unsupported AMC release input. Set the pinned release or use local.\n");
  });

  test("refuses a missing action path before executing package commands", () => {
    const result = observe("local", "none", false);
    expect(result.status).not.toBe(0);
    expect(result.calls).toEqual([]);
    expect(result.stderr).toContain("GITHUB_ACTION_PATH: unbound variable");
  });

  test.each(["", releaseVersion])("downloads the pinned release for %j and verifies its checksum before installation", (version) => {
    const result = observe(version);
    const urls = result.calls.slice(0, 2).map(call => call.args.at(-1));
    const base = `https://github.com/AgentMaturity/AgentMaturityCompass/releases/download/v${releaseVersion}`;
    expect(result.status).toBe(0);
    expect(result.calls.map(call => call.tool)).toEqual(["curl", "curl", "npm"]);
    expect(urls).toEqual([`${base}/SHA256SUMS`, `${base}/${releaseAsset}`]);
    expect(result.output).toBe(`cli=${join(result.calls[2]!.args[2]!, "node_modules", "agent-maturity-compass", "dist", "cli.js")}\n`);
  });

  test.each([
    { stage: "checksum-missing", status: 1, tools: ["curl"] },
    { stage: "checksum-ambiguous", status: 1, tools: ["curl"] },
    { stage: "checksum-mismatch", status: 1, tools: ["curl", "curl"] },
    { stage: "curl", status: 44, tools: ["curl"] },
    { stage: "npm", status: 43, tools: ["curl", "curl", "npm"] }
  ])("blocks installation or CLI output after $stage failure", ({ stage, status, tools }) => {
    const result = observe(releaseVersion, stage);
    expect(result.status).toBe(status);
    expect(result.calls.map(call => call.tool)).toEqual(tools);
    expect(result.output).toBe("");
  });
});
