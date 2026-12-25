import { spawnSync } from "node:child_process";
import { createHash, randomBytes, verify } from "node:crypto";
import {
  appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readdirSync, readSync, realpathSync, rmSync, writeFileSync
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { escapeMarkdown } from "./report-text.cjs";

const MAX_JSON_BYTES = 32 * 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const RESULTS_SCHEMA = "amc.eval-results/v1";
const statuses = new Set(["pass", "fail", "error"]);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

class GateError extends Error {}

function within(root, path) {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function containedPath(root, input, kind) {
  const path = resolve(root, input);
  if (!within(root, path) || realpathSync(path) !== path) {
    throw new GateError("Use paths inside the workspace with no symbolic links.");
  }
  const stat = lstatSync(path);
  if (kind === "directory" ? !stat.isDirectory() : !stat.isFile()) {
    throw new GateError("A requested suite, baseline, or workspace has the wrong file type.");
  }
  return path;
}

function readBounded(path, maxBytes = MAX_JSON_BYTES) {
  if (realpathSync(path) !== path) throw new GateError("Refusing a symbolic link in evidence inputs.");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) throw new GateError("An evidence input is not a bounded regular file.");
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length);
      if (count === 0) break;
      length += count;
    }
    if (length !== stat.size) throw new GateError("An evidence input changed size during the read.");
    return bytes.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

function selectedInputsDigest(settings, suitePath, bytes) {
  // Use the pinned AMC installation's YAML dependency, or the pinned source checkout's.
  let yaml;
  try {
    yaml = createRequire(settings.cli)("yaml");
  } catch (error) {
    if (error?.code !== "MODULE_NOT_FOUND") throw error;
    yaml = createRequire(import.meta.url)("yaml");
  }
  const document = yaml.parse(bytes.toString("utf8"));
  if (!Array.isArray(document?.tasks) || !document.tasks.length) throw new GateError("Choose a suite with at least one task.");
  const suiteDir = dirname(suitePath);
  const privateDirectories = [join(settings.workspace, ".amc"), join(settings.workspace, ".git")];
  // The CLI snapshots its inputs again and requires this digest before a model can be called.
  // Follow suiteLoader.selectedInputs, including an empty map for every task with no files.
  let budget = 50 * 1024 * 1024, entries = 20_000;
  const tasks = new Map();
  for (const task of document.tasks) {
    if (typeof task?.id !== "string" || !ID.test(task.id) || tasks.has(task.id)) throw new GateError("Use unique task IDs.");
    tasks.set(task.id, task);
  }
  function filesFor(fixture) {
    if (fixture === undefined) return {};
    if (typeof fixture?.dir !== "string") throw new GateError("Choose a fixture folder inside the suite.");
    const root = containedPath(suiteDir, fixture.dir, "directory");
    if (privateDirectories.some(path => within(path, root) || within(root, path))) {
      throw new GateError("Keep suite fixtures separate from workspace signing state and Git metadata.");
    }
    const files = new Map(), pending = [root];
    while (pending.length) {
      const directory = pending.pop();
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (--entries < 0) throw new GateError("Suite fixtures exceed the entry limit.");
        const path = join(directory, entry.name);
        if (entry.isDirectory()) pending.push(path);
        else if (entry.isFile() && lstatSync(path).nlink === 1) {
          const content = readBounded(path, budget);
          budget -= content.length;
          files.set(relative(root, path).split(sep).join("/"), sha256(content));
        } else throw new GateError("Suite fixtures must contain only regular files and directories.");
      }
    }
    return Object.fromEntries([...files.keys()].sort().map(path => [path, files.get(path)]));
  }
  const group = name => Object.fromEntries([...tasks.keys()].sort().map(id => [id, filesFor(tasks.get(id)[name])]));
  return sha256(JSON.stringify({ fixtures: group("fixture"), graderFixtures: group("graderFixture"), suiteSha256: sha256(bytes) }));
}

function prepareSuite(settings, name) {
  const path = containedPath(settings.workspace, name, "file");
  const bytes = readBounded(path, 4 * 1024 * 1024);
  return { path, digest: sha256(bytes), inputsSha256: selectedInputsDigest(settings, path, bytes) };
}

function checkAttemptDirectory(workspace) {
  let path = workspace;
  for (const segment of ["workspace", "output", "amc-eval"]) {
    path = join(path, segment);
    const existing = lstatSync(path, { throwIfNoEntry: false });
    if (!existing) return;
    if (!existing.isDirectory() || realpathSync(path) !== path) {
      throw new GateError("AMC suite output must stay in ordinary workspace directories.");
    }
  }
}

function runCli(context, args) {
  return spawnSync(process.execPath, [context.cli, ...args], {
    cwd: context.workspace, env: context.childEnv, shell: false,
    stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", maxBuffer: MAX_JSON_BYTES,
    timeout: 60 * 60 * 1000, killSignal: "SIGKILL"
  });
}

function requireSuccess(result, message) {
  // The child can print task text, workflow commands or credentials. Keep its streams private.
  if (result.status !== 0 || result.error) throw new GateError(message);
}

function paths(value) {
  return (value ?? "").split(/\r?\n/u).map(path => path.trim()).filter(Boolean);
}

function config(env) {
  const root = realpathSync(env.AMC_CI_ROOT);
  const workspace = containedPath(root, env.AMC_CI_WORKSPACE || ".", "directory");
  const suites = paths(env.AMC_CI_SUITE_PATHS);
  const baselines = paths(env.AMC_CI_BASELINE);
  const mode = env.AMC_CI_FAIL_ON || "required-criterion";
  const attempts = env.AMC_CI_ATTEMPTS || (mode === "regression" ? "4" : "1");
  const provider = env.AMC_CI_PROVIDER || "stub";
  const agent = env.AMC_CI_AGENT || "eval-suite";
  const allowSecrets = env.AMC_CI_ALLOW_SECRETS === "true";
  const monitor = env.AMC_CI_MONITOR_FINGERPRINT?.trim().toLowerCase() || "";
  if (!isAbsolute(env.AMC_CI_CLI ?? "") || !suites.length || new Set(suites).size !== suites.length
    || !["required-criterion", "regression", "verification"].includes(mode)
    || !/^(?:[1-9]|10)$/.test(attempts) || !ID.test(provider) || !ID.test(agent)
    || (baselines.length && baselines.length !== suites.length) || (mode === "regression" && !baselines.length)
    || (monitor && !SHA256.test(monitor))) {
    throw new GateError("Check the suite paths, gate mode, matching baseline paths, attempts, agent and monitor fingerprint.");
  }
  if (provider !== "stub" && !(allowSecrets && env.AMC_CI_PROVIDER_KEY && env.AMC_CI_MODEL?.trim())) {
    throw new GateError("A live provider requires explicit credential opt-in, a provider key, and a model.");
  }
  return { cli: realpathSync(env.AMC_CI_CLI), workspace, suites, baselines, mode, attempts, provider, agent, allowSecrets, monitor };
}

function signingContext(settings, env, temporary) {
  const home = join(temporary, "home");
  mkdirSync(home, { mode: 0o700 });
  const childEnv = {
    HOME: home, AMC_HOME: join(home, "amc"), TMPDIR: temporary, PATH: env.PATH,
    CI: "true", NO_COLOR: "1", LANG: "C.UTF-8"
  };
  const amc = join(settings.workspace, ".amc");
  const existing = lstatSync(amc, { throwIfNoEntry: false });
  if (existing && (!existing.isDirectory() || !settings.monitor || !settings.allowSecrets || !env.AMC_VAULT_PASSPHRASE)) {
    throw new GateError("An existing AMC workspace needs its independently recorded monitor fingerprint and an opted-in vault passphrase.");
  }
  if (existing && env.AMC_CI_TRUST_WORKSPACE !== "true") {
    throw new GateError("Review the existing AMC workspace and explicitly opt in to trusting its configuration.");
  }
  childEnv.AMC_VAULT_PASSPHRASE = existing ? env.AMC_VAULT_PASSPHRASE : randomBytes(32).toString("base64url");
  if (settings.provider !== "stub") childEnv.AMC_CI_PROVIDER_KEY = env.AMC_CI_PROVIDER_KEY;
  const context = { ...settings, childEnv };
  if (!existing) {
    requireSuccess(runCli(context, ["init", "--minimal", "--profile", "ci"]), "AMC could not initialize the suite workspace.");
    requireSuccess(runCli(context, ["firewall", "enable", "--mode", "observe"]), "AMC could not initialize the suite firewall.");
  }
  const monitorPath = join(amc, "keys", "monitor_ed25519.pub");
  const monitorPem = readBounded(monitorPath, 64 * 1024);
  const monitor = sha256(monitorPem);
  if (settings.monitor && settings.monitor !== monitor) throw new GateError("The workspace monitor key does not match the supplied fingerprint.");
  if (existing) childEnv.AMC_TRUST_WORKSPACE = "1";
  return { ...context, monitor, monitorPem };
}

function resultsFrom(bytes, context) {
  const results = JSON.parse(bytes.toString("utf8"));
  if (results?.schema !== RESULTS_SCHEMA || typeof results.runId !== "string" || !ID.test(results.runId)
    || typeof results.suiteId !== "string" || !ID.test(results.suiteId) || results.taskSelection !== null
    || results.agentId !== context.agent || results.provider?.providerId !== context.provider
    || results.attemptsPerTask !== Number(context.attempts) || !Array.isArray(results.tasks) || !results.tasks.length) {
    throw new GateError("AMC returned an unsupported or incomplete suite result.");
  }
  const taskIds = new Set();
  const sessionIds = new Set();
  for (const task of results.tasks) {
    if (typeof task?.taskId !== "string" || !ID.test(task.taskId) || taskIds.has(task.taskId)
      || !Array.isArray(task.attempts) || task.attempts.length !== Number(context.attempts)) {
      throw new GateError("AMC returned an incomplete suite case.");
    }
    taskIds.add(task.taskId);
    for (const [index, attempt] of task.attempts.entries()) {
      const session = attempt?.sessionId;
      if (attempt?.attempt !== index + 1 || !statuses.has(attempt.verdict) || !Array.isArray(attempt.graders)
        || attempt.graders.some(grader => typeof grader?.type !== "string" || !statuses.has(grader.status))
        || (session !== null && (typeof session !== "string" || !ID.test(session) || sessionIds.has(session)))) {
        throw new GateError("AMC returned malformed attempt evidence.");
      }
      if (session !== null) sessionIds.add(session);
    }
  }
  return results;
}

function exportSigned(context, sessionId, target) {
  requireSuccess(runCli(context, ["session", "export", sessionId, "--out", target, "--json"]), "AMC could not export a signed session.");
  const bytes = readBounded(target);
  requireSuccess(runCli(context, ["session", "verify-export", target, "--expect-monitor", context.monitor, "--json"]),
    "AMC refused the exported session signature.");
  if (!bytes.equals(readBounded(target))) throw new GateError("The exported evidence changed during verification.");
  return bytes;
}

function verifyRunBinding(context, results, resultBytes, auditPath, inputsSha256) {
  // A suite audit is a signed ledger row without a native session envelope.
  // The evidence projection carries the row signature and metadata, but not its inline payload.
  requireSuccess(runCli(context, ["evidence", "export", "--format", "json", "--out", auditPath,
    "--include-chain", "--agent", context.agent]), "AMC could not export the signed suite record.");
  const evidence = JSON.parse(readBounded(auditPath).toString("utf8"));
  const auditId = "eval-suite-" + results.runId;
  const rows = evidence.records?.filter(row => row.sessionId === auditId);
  const row = rows?.length === 1 ? rows[0] : null;
  const meta = row?.meta;
  if (row?.eventType !== "audit" || meta?.auditType !== "EVAL_SUITE_RUN" || meta.runId !== results.runId
    || meta.suiteId !== results.suiteId || meta.resultsSha256 !== sha256(resultBytes)
    || meta.inputsSha256 !== inputsSha256 || meta.suiteSha256 !== results.suiteSha256 || meta.agentId !== results.agentId) {
    throw new GateError("The signed run record does not bind the suite result bytes.");
  }
  // Recreate the exact inline payload for this audit type and the ledger row's sorted hash preimage.
  const payloadKeys = ["trustTier", "auditType", "runId", "inputsSha256", "suiteId", "suiteSha256", "resultsSha256", "agentId",
    "attempts", "passes", "errors"];
  const payload = JSON.stringify(Object.fromEntries(payloadKeys.map(key => [key, meta[key]])));
  const { receipt: _receipt, receipt_sha256: _receiptDigest, ...signedMeta } = meta;
  const preimage = JSON.stringify({
    event_type: row.eventType, id: row.eventId, meta_json: JSON.stringify(signedMeta), payload_inline: payload,
    payload_path: null, runtime: row.runtime, session_id: row.sessionId, ts: row.ts
  });
  const hash = sha256(row.prevEventHash + preimage + sha256(payload));
  if (sha256(context.monitorPem) !== context.monitor || sha256(payload) !== row.payloadSha256 || hash !== row.eventHash
    || !verify(null, Buffer.from(hash, "hex"), context.monitorPem, Buffer.from(row.writerSignature, "base64"))) {
    throw new GateError("The suite result record could not be verified against the pinned monitor key.");
  }
  return Buffer.from(JSON.stringify({
    monitorPublicKeyPem: context.monitorPem.toString("utf8"), prevEventHash: row.prevEventHash,
    preimage: JSON.parse(preimage), payloadSha256: row.payloadSha256, eventHash: hash, writerSignature: row.writerSignature
  }, null, 2) + "\n");
}

function verifyAttempt(context, sessionId, target) {
  if (sessionId === null) return { verified: false, digests: [] };
  const checked = runCli(context, ["agent-loop", "verify", sessionId, "--expect-monitor", context.monitor, "--json"]);
  if (checked.status !== 0 || checked.error) return { verified: false, digests: [] };
  try {
    const proof = JSON.parse(checked.stdout);
    if (proof?.ok !== true || proof.integrityOk !== true || proof.sessionId !== sessionId
      || proof.trustRoot?.anchored !== true || proof.trustRoot.monitorFingerprint !== context.monitor) {
      return { verified: false, digests: [] };
    }
    const bytes = exportSigned(context, sessionId, target);
    if (JSON.parse(bytes.toString("utf8")).sessionId !== sessionId) return { verified: false, digests: [] };
    return { verified: true, bytes, digests: Array.isArray(proof.harnessDigests)
      ? proof.harnessDigests.filter(value => typeof value === "string" && SHA256.test(value)) : [] };
  } catch (error) {
    if (!(error instanceof GateError || error instanceof SyntaxError || (error instanceof Error && "code" in error))) throw error;
    return { verified: false, digests: [] };
  }
}

function attemptLine(task, attempt, checked, text) {
  const criteria = attempt.graders.map((grader, index) => `criterion ${index + 1} (${text(grader.type)}) ${grader.status}`).join(", ");
  return `- Case ${text(task.taskId)}, attempt ${attempt.attempt} — ${attempt.verdict}. ${criteria || "No criteria evaluated"}.`
    + ` Evidence: ${checked.verified ? "verified" : "not verified"}. Harness: ${checked.digests.map(text).join(", ") || "unavailable"}.\n`;
}

function runSuite(context, index, stage, save, text, model, summary) {
  const { path, digest, inputsSha256 } = context.suiteInputs[index];
  const stem = `suite-${index + 1}`;
  const resultName = stem + "-results.json";
  const resultPath = join(stage, resultName);
  summary.push(`### Suite ${text(context.suites[index])}\n\n`);
  const args = ["eval", "suite", "run", path, "--provider", context.provider, "--agent", context.agent,
    "--attempts", context.attempts, "--expect-inputs", inputsSha256, "--out", resultPath, "--json"];
  if (context.provider !== "stub") args.push("--model", model, "--credential", "AMC_CI_PROVIDER_KEY");
  requireSuccess(runCli(context, args), "AMC could not run the suite. Check its format and workspace setup.");
  const resultBytes = readBounded(resultPath);
  const results = resultsFrom(resultBytes, context);
  if (results.suiteSha256 !== digest) throw new GateError("AMC did not record the selected suite bytes.");
  const auditName = stem + "-run.json";
  summary.push(`Suite ID ${text(results.suiteId)}\n\n`);
  let verified = true;
  let requiredPass = true;
  let count = 0;
  const attempts = [];
  for (const task of results.tasks) {
    for (const attempt of task.attempts) {
      const sessionName = `${stem}-session-${++count}.json`;
      const checked = verifyAttempt(context, attempt.sessionId, join(stage, sessionName));
      if (checked.verified) save(sessionName, checked.bytes);
      else verified = false;
      attempts.push(attemptLine(task, attempt, checked, text));
      if (attempt.verdict !== "pass" || !attempt.graders.length || attempt.graders.some(grader => grader.status !== "pass")) requiredPass = false;
    }
  }
  const auditBytes = verifyRunBinding(context, results, resultBytes, join(stage, auditName), inputsSha256);
  summary.push(...attempts);
  if (!verified) throw new GateError("Session evidence verification failed.");
  save(resultName, resultBytes);
  save(auditName, auditBytes);
  if (context.mode === "required-criterion") return requiredPass;
  if (context.mode !== "regression") return true;
  const baseline = containedPath(context.workspace, context.baselines[index], "file");
  readBounded(baseline);
  const compare = runCli(context, ["eval", "suite", "compare", baseline, resultPath, "--json"]);
  const status = compare.status === 0 ? "passed" : compare.status === 1 ? "failed" : "inconclusive";
  summary.push(`\nBaseline ${text(context.baselines[index])}: ${status}.\n`);
  return compare.status === 0 && !compare.error;
}

function secretPatterns(values) {
  const patterns = new Set();
  for (const value of values.filter(Boolean)) {
    let escaped = value;
    for (let depth = 0; depth < 4; depth++) {
      patterns.add(escaped);
      escaped = JSON.stringify(escaped).slice(1, -1);
    }
  }
  return [...patterns];
}

function containsSecret(bytes, secrets) {
  return secrets.some(secret => bytes.includes(secret));
}

function collectSuites(context, temporary, save, text, model, summary) {
  let verified = true;
  let passed = true;
  for (const index of context.suites.keys()) {
    try {
      if (!runSuite(context, index, temporary, save, text, model, summary)) passed = false;
    } catch (error) {
      verified = false;
      summary.push(`\n${publicError(error)}\n\n`);
    }
  }
  if (!verified) throw new GateError("The suite gate withheld the artifact.");
  return passed;
}

const publicError = error => error instanceof GateError ? error.message : "AMC suite gate could not read or verify its inputs and evidence.";

function run(env) {
  const summary = ["## AMC suite gate\n\n"];
  const secrets = secretPatterns([env.AMC_CI_PROVIDER_KEY, env.AMC_VAULT_PASSPHRASE]);
  const text = value => escapeMarkdown(containsSecret(value, secrets) ? "[redacted]" : value);
  let temporary;
  let artifact;
  let published = false;
  try {
    if (env.GITHUB_EVENT_NAME === "pull_request_target") throw new GateError("Run suites in a pull_request or trusted push workflow.");
    const settings = config(env);
    checkAttemptDirectory(settings.workspace);
    const suiteInputs = settings.suites.map(name => prepareSuite(settings, name));
    if (env.AMC_CI_PR_TITLE) summary.push(`Pull request: ${text(env.AMC_CI_PR_TITLE)}\n\n`);
    const runnerTemp = realpathSync(env.RUNNER_TEMP);
    temporary = mkdtempSync(join(runnerTemp, "amc-suite-private-"));
    artifact = mkdtempSync(join(runnerTemp, "amc-suite-artifact-"));
    const context = signingContext({ ...settings, suiteInputs }, env, temporary);
    summary.push(`Monitor fingerprint: ${text(context.monitor)}\n\n`);
    if (context.provider === "stub") summary.push("Provider: stand-in model. These results measure the grading path.\n\n");
    const artifactSecrets = secretPatterns([...secrets, context.childEnv.AMC_VAULT_PASSPHRASE]);
    let secretFound = false;
    const save = (name, bytes) => {
      if (containsSecret(bytes, artifactSecrets)) secretFound = true;
      if (secretFound) return;
      writeFileSync(join(artifact, name), bytes, { flag: "wx", mode: 0o600 });
    };
    const passed = collectSuites(context, temporary, save, text, env.AMC_CI_MODEL, summary);
    if (secretFound) throw new GateError("Secret detected in suite artifact. Upload refused.");
    summary.push(`\nEvidence verified for all attempts. Gate ${passed ? "passed" : "failed"}.\n`);
    appendFileSync(env.GITHUB_STEP_SUMMARY, summary.join(""));
    appendFileSync(env.GITHUB_OUTPUT, `suite_artifact=${artifact}\npassed=${passed}\n`);
    published = true;
    return passed ? 0 : 1;
  } catch (error) {
    const message = publicError(error);
    summary.push(`\n${message}\n`);
    appendFileSync(env.GITHUB_STEP_SUMMARY, summary.join(""));
    appendFileSync(env.GITHUB_OUTPUT, "passed=false\n");
    console.error(message);
    return 1;
  } finally {
    if (temporary) rmSync(temporary, { recursive: true, force: true });
    if (artifact && !published) rmSync(artifact, { recursive: true, force: true });
  }
}

process.exitCode = run(process.env);
