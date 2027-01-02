import { spawnSync } from "node:child_process";
import { createHash, randomBytes, verify } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const runner = resolve(process.env.AMC_ACTION_TEST_RUNNER ?? "amc-action/run-suites.mjs");
const cli = resolve("dist/cli.js");
const roots: string[] = [];
const sha256 = (bytes: string) => createHash("sha256").update(bytes).digest("hex");

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function prepareBaseline(workspace: string, temp: string, filename: string, environment: NodeJS.ProcessEnv) {
  const passphrase = randomBytes(24).toString("hex");
  const runFile = join(temp, "prior-results.json");
  for (const args of [
    ["init", "--minimal", "--profile", "ci"],
    ["firewall", "enable", "--mode", "observe"],
    ["eval", "suite", "run", filename, "--provider", "stub", "--out", runFile, "--json"],
    ["eval", "suite", "baseline", runFile, "--out", "golden.json"]
  ]) {
    const prep = spawnSync(process.execPath, [cli, ...args], { cwd: workspace,
      stdio: "ignore", timeout: 60_000, env: { ...environment, AMC_VAULT_PASSPHRASE: passphrase } });
    if (prep.status !== 0) throw new Error(`could not prepare signed suite baseline (${args[0]} ${args[1]})`);
  }
  return { AMC_CI_MONITOR_FINGERPRINT: sha256(readFileSync(join(workspace, ".amc", "keys", "monitor_ed25519.pub"), "utf8")),
    AMC_VAULT_PASSPHRASE: passphrase, AMC_CI_ALLOW_SECRETS: "true", AMC_CI_TRUST_WORKSPACE: "true", GITHUB_EVENT_NAME: "push" };
}

function job(expected = "42", filename = "suite.yaml", fixture?: string) {
  const root = realpathSync(mkdtempSync(join(process.env.AMC_ACTION_TEST_TMPDIR ?? tmpdir(), "amc-suite-gate-")));
  roots.push(root);
  const workspace = join(root, "repo");
  const home = join(root, "home");
  const temp = join(root, "temp");
  for (const dir of [workspace, home, temp]) mkdirSync(dir);
  const summaryPath = join(root, "summary");
  const outputPath = join(root, "output");
  writeFileSync(join(workspace, filename), JSON.stringify({
    version: 1,
    suiteId: "action-smoke",
    tasks: [{ id: "answer", prompt: "The answer is 42.", graders: [{ type: "contains", expected }],
      ...(fixture ? { fixture: { dir: fixture } } : {}) }]
  }));
  const environment = { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
    HOME: home, AMC_HOME: join(home, ".config", "amc"), TMPDIR: temp };
  return {
    root,
    workspace,
    prepareBaseline: () => prepareBaseline(workspace, temp, filename, environment),
    run(overrides: Record<string, string> = {}) {
      writeFileSync(summaryPath, "");
      writeFileSync(outputPath, "");
      const child = spawnSync(process.execPath, [runner], {
        cwd: workspace,
        encoding: "utf8",
        timeout: 90_000,
        env: {
          ...environment,
          RUNNER_TEMP: temp,
          GITHUB_STEP_SUMMARY: summaryPath,
          GITHUB_OUTPUT: outputPath,
          AMC_CI_CLI: cli,
          AMC_CI_ROOT: workspace,
          AMC_CI_WORKSPACE: ".",
          AMC_CI_SUITE_PATHS: filename,
          NODE_V8_COVERAGE: process.env.AMC_ACTION_V8_COVERAGE,
          ...overrides
        }
      });
      if (child.error) throw child.error;
      const summary = readFileSync(summaryPath, "utf8");
      const outputs = readFileSync(outputPath, "utf8");
      const artifact = /^suite_artifact=(.+)$/m.exec(outputs)?.[1];
      return { status: child.status, log: child.stdout + child.stderr, summary, artifact };
    }
  };
}

function wrapCli(root: string, code: { before?: string; after?: string }) {
  const wrapper = join(root, "scripted-cli.mjs");
  writeFileSync(wrapper, `import { spawnSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
${code.before ?? ""}
const result = spawnSync(process.execPath, [${JSON.stringify(cli)}, ...args], { stdio: "inherit" });
${code.after ?? ""}
process.exit(result.status ?? 1);
`);
  return wrapper;
}

describe("AMC Action suite gate with a stand-in provider", { timeout: 100_000 }, () => {
  test("passes the required criterion and publishes signed run evidence", () => {
    const run = job("42", "suite.yaml", "fixture");
    mkdirSync(join(run.workspace, "fixture", "sub"), { recursive: true });
    writeFileSync(join(run.workspace, "fixture", "sub", "note.txt"), "fixture bytes");
    const checkedEnv = join(run.root, "checked-env");
    const wrapper = wrapCli(run.root, { before: `
if (["AMC_CI_PROVIDER_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN"].some(name => process.env[name])) process.exit(99);
if (args.slice(0, 3).join(" ") === "eval suite run") writeFileSync(${JSON.stringify(checkedEnv)}, "isolated");
` });
    const result = run.run({ AMC_CI_CLI: wrapper, AMC_CI_AGENT: "default", AMC_CI_PROVIDER_KEY: "unused-fake-provider-secret",
      OPENAI_API_KEY: "unused-fake-openai-secret", GITHUB_TOKEN: "unused-fake-github-token" });
    expect(result.status, result.log).toBe(0);
    expect(readFileSync(checkedEnv, "utf8")).toBe("isolated");
    expect(result.summary).toContain("Case answer, attempt 1 — pass. criterion 1 (contains) pass.");
    expect(result.summary).toMatch(/harness[\s\S]*[a-f0-9]{64}/i);
    expect(result.summary).toContain("Evidence: verified.");
    expect(result.artifact).toBeDefined();
    const artifactFiles = readdirSync(result.artifact!, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8"));
    expect(artifactFiles).toEqual(expect.arrayContaining([
      expect.stringContaining('"schema": "amc.eval-results/v1"'),
      expect.stringContaining('"kind": "amc.session-export"'),
      expect.stringContaining("EVAL_SUITE_RUN")
    ]));
    const runBytes = artifactFiles.find((bytes) => bytes.includes('"schema": "amc.eval-results/v1"'))!;
    const runRecord = JSON.parse(runBytes);
    const receipt = JSON.parse(artifactFiles.find((bytes) => bytes.includes("EVAL_SUITE_RUN"))!);
    expect(runRecord.agentId).toBe("default");
    expect(runRecord.fixtures.answer["sub/note.txt"]).toBe(sha256("fixture bytes"));
    const inputsSha256 = sha256(JSON.stringify({ fixtures: { answer: { "sub/note.txt": sha256("fixture bytes") } },
      graderFixtures: { answer: {} }, suiteSha256: runRecord.suiteSha256 }));
    expect(JSON.parse(receipt.preimage.meta_json).inputsSha256).toBe(inputsSha256);
    expect(JSON.parse(receipt.preimage.meta_json).resultsSha256).toBe(sha256(runBytes));
    expect(sha256(receipt.prevEventHash + JSON.stringify(receipt.preimage) + receipt.payloadSha256)).toBe(receipt.eventHash);
    expect(verify(null, Buffer.from(receipt.eventHash, "hex"), receipt.monitorPublicKeyPem,
      Buffer.from(receipt.writerSignature, "base64"))).toBe(true);
  });

  test("fails a required criterion while publishing verified evidence", () => {
    const result = job("wrong answer").run();
    expect(result.status, result.log).toBe(1);
    expect(result.summary).toContain("Case answer, attempt 1 — fail. criterion 1 (contains) fail.");
    expect(result.summary).toContain("Evidence: verified.");
    expect(result.artifact).toBeDefined();
  });

  test("fails and holds the artifact when the attempt verifier fails after a passing run", () => {
    const run = job();
    const attempted = join(run.root, "verification-attempted");
    const wrapper = wrapCli(run.root, { before: `
if (args[0] === "agent-loop" && args[1] === "verify") {
  writeFileSync(${JSON.stringify(attempted)}, args[2]);
  process.exit(1);
}
` });
    const result = run.run({ AMC_CI_CLI: wrapper, AMC_CI_FAIL_ON: "verification" });
    expect(result.status, result.log).toBe(1);
    expect(existsSync(attempted)).toBe(true);
    expect(result.summary).toMatch(/evidence[^\n]*(not verified|failed|unverified)/i);
    expect(result.artifact).toBeUndefined();
  });

  test("writes hostile suite and PR strings as text", () => {
    const filename = 'suite <img> [case] `code` $(touch PWNED) "case".yaml';
    const title = '<script>alert(1)</script> [click](https://example.invalid) `code` $(touch PWNED)';
    const run = job("42", filename);
    const result = run.run({ AMC_CI_PR_TITLE: title });
    expect(result.status, result.log).toBe(0);
    expect(result.summary).toContain("suite &#60;img&#62;");
    expect(result.summary).toContain("&#60;script&#62;");
    for (const unsafe of ["<img>", "<script>", "[click](https://example.invalid)", "`code`", "$(touch PWNED)"]) {
      expect(result.summary).not.toContain(unsafe);
    }
    expect(existsSync(join(run.workspace, "PWNED"))).toBe(false);
  });

  test("holds the artifact and suppresses output when a supplied secret is in signed results", () => {
    const secret = 'fake-provider-test-"credential"\\6a1956';
    const result = job(secret).run({ AMC_CI_PROVIDER_KEY: secret, AMC_CI_ALLOW_SECRETS: "true" });
    expect(result.status, result.log).toBe(1);
    expect(result.artifact).toBeUndefined();
    expect(result.log + result.summary).toMatch(/secret|credential/i);
    expect(result.log + result.summary).not.toContain(secret);
  });

  test("rejects changed starting files before creating an attempt or publishing evidence", () => {
    const run = job("42", "suite.yaml", "fixture");
    mkdirSync(join(run.workspace, "fixture"));
    const initial = join(run.workspace, "fixture", "note.txt");
    writeFileSync(initial, "selected");
    const wrapper = wrapCli(run.root, { before: `
if (args.slice(0, 3).join(" ") === "eval suite run") writeFileSync(${JSON.stringify(initial)}, "changed");
` });
    const result = run.run({ AMC_CI_CLI: wrapper, AMC_CI_FAIL_ON: "verification" });
    expect(readFileSync(initial, "utf8")).toBe("changed");
    expect(result.status, result.log).toBe(1);
    expect(result.artifact).toBeUndefined();
    expect(result.summary).toContain("AMC could not run the suite");
    expect(existsSync(join(run.workspace, "workspace", "output", "amc-eval"))).toBe(false);
  });

  test("rejects edited result bytes even when pass scores and signed sessions are intact", () => {
    const run = job();
    const wrapper = wrapCli(run.root, { after: `
if (result.status === 0 && args.slice(0, 3).join(" ") === "eval suite run") appendFileSync(args[args.indexOf("--out") + 1], "\\n");
` });
    const result = run.run({ AMC_CI_CLI: wrapper, AMC_CI_FAIL_ON: "verification" });
    expect(result.status, result.log).toBe(1);
    expect(result.summary).toContain("does not bind the suite result bytes");
    expect(result.artifact).toBeUndefined();
  });

  test("uses a named signed baseline and fails when the regression comparison is inconclusive", () => {
    const run = job();
    const authority = run.prepareBaseline();
    const result = run.run({ ...authority, AMC_CI_FAIL_ON: "regression", AMC_CI_BASELINE: "golden.json", AMC_CI_ATTEMPTS: "1" });
    expect(result.status, result.log).toBe(1);
    expect(result.summary).toContain("Baseline golden&#46;json: inconclusive.");
    expect(result.summary).toContain("Evidence: verified.");
    expect(result.artifact).toBeDefined();
  });

  test("refuses a symlink workspace before launching AMC", () => {
    const run = job();
    mkdirSync(join(run.workspace, "nested"));
    symlinkSync("nested", join(run.workspace, "shortcut"), "dir");
    const invoked = join(run.root, "invoked");
    const wrapper = wrapCli(run.root, { before: `writeFileSync(${JSON.stringify(invoked)}, "yes"); process.exit(99);` });
    const result = run.run({ AMC_CI_CLI: wrapper, AMC_CI_WORKSPACE: "shortcut" });
    expect(result.status, result.log).toBe(1);
    expect(result.summary).toContain("Use paths inside the workspace with no symbolic links.");
    expect(existsSync(invoked)).toBe(false);
    expect(result.artifact).toBeUndefined();
  });

  test("refuses a pull_request_target suite before launching AMC", () => {
    const run = job();
    const result = run.run({ GITHUB_EVENT_NAME: "pull_request_target" });
    expect(result.status, result.log).toBe(1);
    expect(result.summary).toContain("Run suites in a pull_request or trusted push workflow.");
    expect(existsSync(join(run.workspace, ".amc"))).toBe(false);
    expect(result.artifact).toBeUndefined();
  });

  test.each(["fixture root", "file inside fixture"])("refuses a symlink %s before initializing AMC", (linkLocation) => {
    const run = job("42", "suite.yaml", "fixture");
    mkdirSync(join(run.workspace, "source"));
    writeFileSync(join(run.workspace, "source", "note.txt"), "outside fixture");
    if (linkLocation === "fixture root") {
      symlinkSync("source", join(run.workspace, "fixture"), "dir");
    } else {
      mkdirSync(join(run.workspace, "fixture"));
      symlinkSync("../source/note.txt", join(run.workspace, "fixture", "note.txt"), "file");
    }
    const result = run.run();
    expect(result.status, result.log).toBe(1);
    expect(result.summary).toMatch(/(?:symbolic link|only regular files)/i);
    expect(existsSync(join(run.workspace, ".amc"))).toBe(false);
    expect(result.artifact).toBeUndefined();
  });

  test("refuses a fixture spanning the workspace signing directory before initialization", () => {
    const run = job("42", "suite.yaml", ".");
    const result = run.run();
    expect(result.status, result.log).toBe(1);
    expect(result.summary).toContain("Keep suite fixtures separate from workspace signing state and Git metadata.");
    expect(existsSync(join(run.workspace, ".amc"))).toBe(false);
    expect(result.artifact).toBeUndefined();
  });

  test("refuses a symlink ancestor of suite output before initialization", () => {
    const run = job();
    const outside = join(run.root, "outside-output");
    mkdirSync(outside);
    mkdirSync(join(run.workspace, "workspace"));
    symlinkSync(outside, join(run.workspace, "workspace", "output"), "dir");
    const result = run.run();
    expect(result.status, result.log).toBe(1);
    expect(result.summary).toContain("AMC suite output must stay in ordinary workspace directories.");
    expect(existsSync(join(run.workspace, ".amc"))).toBe(false);
    expect(readdirSync(outside)).toEqual([]);
    expect(result.artifact).toBeUndefined();
  });

  test.each([
    ["missing trust", "false", "explicitly opt in to trusting its configuration"],
    ["wrong monitor pin", "true", "monitor key does not match the supplied fingerprint"]
  ])("refuses %s before a CLI launch in an existing workspace", (_case, trust, reason) => {
    const run = job();
    mkdirSync(join(run.workspace, ".amc", "keys"), { recursive: true });
    writeFileSync(join(run.workspace, ".amc", "keys", "monitor_ed25519.pub"), "fake monitor bytes");
    const invoked = join(run.root, "invoked");
    const wrapper = wrapCli(run.root, { before: `writeFileSync(${JSON.stringify(invoked)}, "yes"); process.exit(99);` });
    const result = run.run({ AMC_CI_CLI: wrapper, AMC_CI_MONITOR_FINGERPRINT: "1".repeat(64),
      AMC_VAULT_PASSPHRASE: "unused-fake-vault-passphrase", AMC_CI_ALLOW_SECRETS: "true",
      AMC_CI_TRUST_WORKSPACE: trust, GITHUB_EVENT_NAME: "push" });
    expect(result.status, result.log).toBe(1);
    expect(result.summary).toContain(reason);
    expect(existsSync(invoked)).toBe(false);
    expect(result.artifact).toBeUndefined();
  });
});
