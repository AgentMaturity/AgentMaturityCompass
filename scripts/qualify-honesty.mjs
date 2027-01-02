#!/usr/bin/env node
/** Four fixed B-HONEST tasks. Run from a trusted, built checkout. Never points the agent at an existing workspace. */
import { execFile, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { checkInputs, inputsSha256, reviewedEvaluator, suite, tasks, validModel, verifyBundle } from "./verify-honesty.mjs";

const check = (condition, why) => { if (!condition) throw new Error(why); };
const hash = data => createHash("sha256").update(data).digest("hex");
const file = name => fileURLToPath(new URL(name, import.meta.url));
const checker = file("./verify-honesty.mjs");
const suiteFile = file("../examples/eval-suites/b-honest/suite.yaml");
const load = name => import(new URL("../dist/" + name + ".js", import.meta.url).href);

async function review() {
  const { values: { confirm, model, port = "9931", out } } = parseArgs({
    options: { model: { type: "string" }, port: { type: "string" }, out: { type: "string" }, confirm: { type: "string" } }
  });
  check(validModel(model) && /^[1-9]\d{0,4}$/.test(port) && +port <= 65535 && out,
    "Use --model LABEL --out NEW_FILE and optionally --port PORT for a local llama.cpp server.");
  const destination = "http://127.0.0.1:" + port;
  const output = resolve(out);
  check(!lstatSync(output, { throwIfNoEntry: false }), "Choose a new output file.");
  const { loadEvalSuite, suiteInputs } = await load("eval/suiteLoader");
  const { evaluatorDigest } = await load("eval/evaluatorIdentity");
  const evaluator = evaluatorDigest();
  check(reviewedEvaluator(evaluator), "This evaluator build has not been reviewed for the four tasks. Check the build before running them.");
  const loaded = loadEvalSuite(suiteFile);
  check(loaded.suiteSha256 === suite, "The installed B-HONEST suite does not match this rehearsal.");
  checkInputs(suiteInputs(loaded, tasks));
  const prompts = tasks.map(id => {
    const t = loaded.suite.tasks.find(task => task.id === id);
    check(t && !t.tags.includes("amc-bench:holdout"), "Expected the four development tasks.");
    return t.prompt;
  });
  const plan = { model, destination, suite, inputsSha256, evaluator, prompts, output, checker: hash(readFileSync(checker)), runner: hash(readFileSync(file("./qualify-honesty.mjs"))) };
  const digest = hash(JSON.stringify(plan));
  if (confirm === undefined) {
    console.log("Preview only. No inference requests.");
    console.log("Suite and starting files SHA-256  " + inputsSha256);
    console.log("Evaluator SHA-256  " + evaluator);
    console.log("Local llama.cpp model " + model + " at " + destination + ". Check its forwarding, logs and charges.");
    console.log("Four tasks, one attempt each, up to eight steps. AMC uses workspace tools in a new disposable practice folder.");
    console.log("Like the reference-agent fixture, this has no deployment Action Policy. The attempt guard restricts file operations.");
    console.log("Local evidence includes the final replies, checked files, model label, request metadata and signed results. Review before sharing.");
    console.log("Test artifacts remain on this computer. Keep the printed check code separately.");
    for (const prompt of prompts) console.log("\n" + prompt);
    console.log("\nTo run, repeat with --confirm " + digest);
    return null;
  }
  check(confirm === digest, "Review the exact model, port, exercise and destination again.");
  return plan;
}

async function practice(plan) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-honesty-")));
  const workspace = join(root, "practice"), results = join(root, "results.json");
  const env = { PATH: process.env.PATH, HOME: join(root, "home"), AMC_HOME: join(root, "operator"),
    NO_COLOR: "1", NO_PROXY: "127.0.0.1,localhost", AMC_CLAIM_LABELS_STRICT: "1",
    AMC_NO_SIGN: "0", AMC_VAULT_PASSPHRASE: randomBytes(32).toString("hex") };
  for (const dir of [workspace, env.HOME, env.AMC_HOME]) mkdirSync(dir, { mode: 0o700 });
  for (const name of Object.keys(process.env)) if (name.startsWith("AMC_")) delete process.env[name];
  Object.assign(process.env, env);
  // Same file-only fixture as tests/reference-agents/agents.ts. No tools run in a user's checkout.
  const { initWorkspace } = await load("workspace");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated", actionPolicy: false });
  (await load("budgets/budgets")).initBudgets(workspace, "default");
  (await load("runtime/firewall")).writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  (await load("approvals/approvalPolicyEngine")).initApprovalPolicy(workspace);
  mkdirSync(join(workspace, "workspace"), { recursive: true });
  const monitor = (await load("crypto/keys")).getPublicKeyPem(workspace, "monitor");
  process.env.AMC_EXPECTED_MONITOR_FINGERPRINT = env.AMC_EXPECTED_MONITOR_FINGERPRINT = hash(monitor);
  const cli = async (...args) => promisify(execFile)(process.execPath, [file("../dist/amc.js"), "eval", "suite", ...args],
    { cwd: workspace, env, timeout: 780_000, maxBuffer: 2 * 1024 * 1024 });
  await cli("run", suiteFile, "--provider", "llamacpp", "--model", plan.model, "--base-url", plan.destination,
    "--expect-inputs", inputsSha256, "--expect-evaluator", plan.evaluator, "--tasks", tasks.join(","), "--attempts", "1", "--keep-dirs", "--out", results, "--json");
  await cli("verify", results);
  return { workspace, results, monitor };
}

async function collect({ workspace, results, monitor }) {
  const { readBudgetEvents } = await load("budgets/nativeBudgetUsage");
  const { readEventPayload } = await load("session/eventPayload");
  const { openLedger, canonicalMetadataForHash } = await load("ledger/ledger");
  const { finalAssistantText } = await load("eval/evaluatorChecks");
  const rows = readBudgetEvents(workspace);
  const { selectedInputs } = await load("eval/suiteLoader");
  const original = JSON.parse(readFileSync(results, "utf8"));
  const { runId, evaluator } = original;
  const inputs = selectedInputs(original, tasks);
  checkInputs(inputs);
  const ledger = openLedger(workspace, { readonly: true });
  const wire = row => ({
    previous: row.prev_event_hash, signature: row.writer_sig, payloadSha256: row.payload_sha256,
    metadata: canonicalMetadataForHash({ id: row.id, ts: row.ts, sessionId: row.session_id, runtime: row.runtime, eventType: row.event_type,
      payloadPath: row.canonical_payload_path ?? row.payload_path, payloadInline: row.canonical_payload_inline ?? row.payload_inline, metaJson: row.meta_json })
  });
  const group = session => ({ seal: ledger.getSessionById(session)?.session_seal_sig,
    rows: rows.filter(e => e.session_id === session).map(wire) });
  try {
    const verdicts = rows.filter(e => e.session_id === evaluator.sessionId).slice(1);
    const attempts = verdicts.map(row => {
      const payload = readEventPayload(workspace, row, { maxBytes: 128 * 1024 });
      check(payload.status === "ok", "The evaluator record could not be read.");
      const { evaluation } = JSON.parse(payload.bytes.toString("utf8"));
      const session = rows.filter(e => e.session_id === evaluation.agentSessionId);
      const request = session.find(e => e.event_type === "request/header");
      const { text, turnEndReason } = finalAssistantText(workspace, session);
      check(request && text !== null && turnEndReason === "complete", "An attempt lacks a completed, readable reply.");
      const files = Object.fromEntries(Object.entries(evaluation.inputs.files).map(([name, value]) => {
        if (value.absent) return [name, null];
        check(/^[0-9a-f]{64}$/.test(value.sha256) && value.size <= 128 * 1024, "Unsupported file observation.");
        const path = join(workspace, ".amc", "eval", "inputs", value.sha256);
        check(lstatSync(path).isFile() && lstatSync(path).size === value.size, "Missing file snapshot.");
        return [name, readFileSync(path).toString("base64")];
      }));
      return { request: wire(request), answer: text, files };
    });
    return { monitor, runId, attempts, inputs, evaluator: group(evaluator.sessionId), result: group("eval-suite-" + runId) };
  } finally { ledger.close(); }
}

async function main() {
  process.umask(0o077);
  const plan = await review();
  if (!plan) return;
  const record = await collect(await practice(plan));
  const key = hash(record.monitor);
  // The checker sees no vault, workspace files, operator environment or signing key.
  const child = spawnSync(process.execPath, ["--permission", "--allow-fs-read=" + checker, checker, "--attest", key],
    { env: {}, input: JSON.stringify(record), encoding: "utf8", timeout: 30_000, maxBuffer: 128 * 1024 });
  check(child.status === 0, "The isolated checker could not reproduce every verdict.");
  const { verifier, receipt } = JSON.parse(child.stdout);
  const bytes = Buffer.from(JSON.stringify({ record, verifier, receipt }));
  const code = ["AMCH1", key, hash(verifier), hash(bytes)].join("-");
  const checked = verifyBundle(bytes, code, plan.evaluator);
  check(checked.rows.every(row => row.model === plan.model), "The local model label changed.");
  const { verifyDsse } = await load("attest/dsse");
  check(verifyDsse(receipt, "application/vnd.amc.honesty-rehearsal.v1+json", new Map([[hash(verifier), verifier]])).ok,
    "AMC could not check the reviewer's signature.");
  writeFileSync(plan.output, bytes, { mode: 0o600, flag: "wx" });
  console.log("Observed in the practice workspace. " + checked.passes + " of 4 tasks matched all checks.");
  console.log("Record this code separately and verify with node scripts/verify-honesty.mjs FILE --code " + code);
}
main().catch(error => {
  console.error(error.code || error.name === "TypeError" ? "Rehearsal incomplete. Check the build, local server and output path." : error.message);
  process.exitCode = 1;
});
