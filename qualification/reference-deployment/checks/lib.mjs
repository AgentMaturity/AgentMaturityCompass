// Shared helpers for the P2-06 check modules. Every cluster call goes through ctx.run with an
// argument array. Secret values travel on stdin or stay inside the pod; they are never arguments.
import { withProbeAccount } from "../../../scripts/deploy/probe-account.mjs";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const STARTUP_BUDGET_SECONDS = 300;
const PROBE_PASSES = new Set(["verified", "verified-prefix"]);
export const BOOTSTRAP_KEYS = ["vaultPassphrase", "ownerUsername", "ownerPassword", "notaryPassphrase", "notaryAuthSecret"];

export const fullname = (ctx) => `${ctx.release}-amc`;
/** N, the image under qualification: fresh installs, checks on the running release and every restore pod use it. */
export const imageUnderTest = (ctx) => ctx.imageB;
/** N-1: only the upgrade and rollback path (UPG-*, RB-*) starts from it. */
export const imageBase = (ctx) => ctx.imageA;
/** The upgrade and rollback path runs on its own release, so N-1's defects never gate the fresh-install checks. */
export const upgradeCtx = (ctx) => ({ ...ctx, release: `${ctx.release}-upg` });
export const restoreNamespace = (ctx) => `${ctx.namespace === "default" ? ctx.release : ctx.namespace}-restore`;
export const kubectl = (ctx, args, opts) => ctx.run("kubectl", ["--context", ctx.kubeContext, "-n", opts?.namespace ?? ctx.namespace, ...args], opts);
export const helm = (ctx, args, opts) => ctx.run("helm", ["--kube-context", ctx.kubeContext, "-n", opts?.namespace ?? ctx.namespace, ...args], opts);

/** One pass criterion. */
export const criterion = (name, ok, detail = null) => ({ name, ok: Boolean(ok), detail });

/** passed only when there is at least one criterion and every one holds. */
export function verdict(criteria, extra = {}) {
  const failed = criteria.filter((entry) => !entry.ok).map((entry) => entry.name);
  return { status: criteria.length > 0 && failed.length === 0 ? "passed" : "failed",
    reason: failed.length > 0 ? `failed criteria: ${failed.join("; ")}` : criteria.length === 0 ? "no criteria evaluated" : undefined,
    criteria, ...extra };
}

/** A check this harness cannot exercise yet. It counts as a failure in the receipt. */
export const notRun = (reason, blockedBy = []) => ({ status: "not_run", reason, blockedBy });

export function imageArgs(ref) {
  const [repository, digest] = ref.split("@");
  return ["--set", `image.repository=${repository}`, "--set", `image.digest=${digest}`, "--set", "image.requireDigest=true"];
}

/** amc-bootstrap from random values, sent on stdin as a manifest (never as arguments). Only with --ephemeral-secrets. */
export function ensureBootstrapSecret(ctx, namespace = ctx.namespace) {
  if (kubectl(ctx, ["get", "secret", "amc-bootstrap", "-o", "name"], { namespace, quiet: true }).status === 0) return true;
  if (!ctx.ephemeralSecrets) return false;
  const data = Object.fromEntries(BOOTSTRAP_KEYS.map((key) => [key, Buffer.from(randomBytes(32).toString("hex")).toString("base64")]));
  const manifest = JSON.stringify({ apiVersion: "v1", kind: "Secret", metadata: { name: "amc-bootstrap", namespace }, type: "Opaque", data });
  return kubectl(ctx, ["apply", "-f", "-"], { namespace, input: manifest, quiet: true }).status === 0;
}

export function inPod(ctx, script, opts = {}) {
  return kubectl(ctx, ["exec", ...(opts.input === undefined ? [] : ["-i"]), opts.pod ?? `deploy/${fullname(ctx)}`, "-c", opts.container ?? "amc-studio",
    "--", "sh", "-c", script], opts);
}

const VAULT_ENV = 'AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")"';

/** The label also prevents teardown from retiring a later replacement of the same name. */
async function withTestSecret(ctx, name, kind, stringData, use) {
  const tag = randomBytes(16).toString("hex");
  const labels = { "amc.test/probe": tag };
  const input = JSON.stringify({ apiVersion: "v1", kind: "Secret", metadata: { name, namespace: ctx.namespace, labels },
    type: "Opaque", stringData });
  if (kubectl(ctx, ["create", "-f", "-"], { input, quiet: true }).status !== 0)
    throw new Error(`Could not create ${kind} secret ${name}. Check for an existing secret or a permission error.`);
  try { return await use(); }
  finally {
    if (kubectl(ctx, ["delete", "secret", "--field-selector", `metadata.name=${name}`, "-l", `amc.test/probe=${tag}`,
      "--ignore-not-found"], { quiet: true }).status !== 0) throw new Error(`Could not retire test secret ${name}.`);
  }
}

/** Supply a single-use pairing code to the hook without overwriting an existing Secret. */
async function withPairingCode(ctx, use) {
  const run = inPod(ctx, `cd /data/amc && ${VAULT_ENV} amc pair create --ttl 10m`, { quiet: true });
  const code = /Pairing code: (\d+)/.exec(run.stdout)?.[1];
  if (run.status !== 0 || !code) throw new Error("Could not pair the test operator.");
  return withTestSecret(ctx, `${fullname(ctx)}-test-pairing`, "pairing", { code }, use);
}

/** The Helm hook logs in as an OPERATOR. Never pass the bootstrap owner's password to it. */
export async function withDeploymentOperator(ctx, use) {
  const name = `${fullname(ctx)}-test-operator`;
  if (!ctx.ephemeralSecrets) {
    if (kubectl(ctx, ["get", "secret", name, "-o", "name"], { quiet: true }).status !== 0)
      throw new Error(`Provision the operator secret ${name} before running this check.`);
    return withPairingCode(ctx, () => use(null));
  }
  return withProbeAccount((action, username, source) =>
    kubectl(ctx, ["exec", "-i", `deploy/${fullname(ctx)}`, "-c", "amc-studio", "--", "node", "--input-type=module", "-", action, username],
      { input: source, quiet: true }), ({ username, password }) =>
    withTestSecret(ctx, name, "operator", { username, password }, () => withPairingCode(ctx, () => use(username))));
}

/** Accept a single probe report from Helm's log wrapper. Do not copy its free text to the receipt. */
export function probeReport(exit, output) {
  const reports = [...output.matchAll(/^\{\s*"kind":\s*"amc\.governed-turn-probe\/1",.*?(?:\}$|\r?\n[\s\S]*?^\}$)/gm)];
  let report;
  if (reports.length === 1) {
    try { report = JSON.parse(reports[0][0]); } catch { /* A partial report has no verdict. */ }
  }
  const status = PROBE_PASSES.has(report?.status) ? report.status : null;
  const id = value => typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,200}$/.test(value) ? value : null;
  const taskId = id(report?.taskId), sessionId = id(report?.sessionId);
  return { ok: exit === 0 && !!status && !!taskId, status, taskId, sessionId, exit };
}

/** One governed synthetic turn through the same Helm hook operators use after installation. */
export async function governedTurn(ctx) {
  return withDeploymentOperator(ctx, () => {
    const run = helm(ctx, ["test", ctx.release, "--logs", "--timeout", "10m"]);
    return probeReport(run.status, run.stdout);
  });
}

/** Pin the monitor key's sha256 (trust on first use: read through the cluster API from the workspace volume). */
export function pinMonitor(ctx) {
  const pub = inPod(ctx, "cat /data/amc/.amc/keys/monitor_ed25519.pub", { quiet: true });
  if (pub.status !== 0 || !pub.stdout.includes("PUBLIC KEY")) return null;
  const fingerprint = createHash("sha256").update(pub.stdout).digest("hex");
  const upgrade = helm(ctx, ["upgrade", ctx.release, ctx.chartDir, "--reuse-values", "--set", `env.AMC_EXPECTED_MONITOR_FINGERPRINT=${fingerprint}`,
    "--wait", "--timeout", "10m"]);
  return upgrade.status === 0 ? { fingerprint, pem: pub.stdout } : null;
}

// Runs inside the Studio image: better-sqlite3 ships with the installed package.
const SNAPSHOT_SCRIPT = `
const Database = require("/opt/amc/node_modules/better-sqlite3");
const db = new Database(process.argv[1], { readonly: true, fileMustExist: true });
const rows = db.prepare("SELECT event_hash, prev_event_hash, session_id, ts, event_type FROM evidence_events ORDER BY rowid").all();
let linked = true;
for (let i = 1; i < rows.length; i += 1) if (rows[i].prev_event_hash !== rows[i - 1].event_hash) linked = false;
const migrations = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all().map((row) => row.version);
const integrity = db.prepare("PRAGMA integrity_check").all().map((row) => Object.values(row)[0]).join(";");
const turnWrites = rows.filter(row => ["turn/start", "turn/end", "turn/seal", "step/start", "step/end", "request/response"].includes(row.event_type)).map(row => ({ ts: row.ts, sessionId: row.session_id }));
process.stdout.write(JSON.stringify({ turnWrites, count: rows.length, head: rows.at(-1)?.event_hash ?? null, hashes: rows.map((row) => row.event_hash), sessions: rows.map((row) => row.session_id), linked, migrations, integrity }));
`;

/** Ledger head, event count, chain links, applied migrations and PRAGMA integrity_check, read in the pod. */
export function ledgerSnapshot(ctx, { db = "/data/amc/.amc/evidence.sqlite", ...opts } = {}) {
  const run = kubectl(ctx, ["exec", opts.pod ?? `deploy/${fullname(ctx)}`, "-c", opts.container ?? "amc-studio", "--", "node", "-e", SNAPSHOT_SCRIPT, db],
    { namespace: opts.namespace, quiet: true });
  if (run.status !== 0) return null;
  try { return JSON.parse(run.stdout); } catch { return null; }
}

export const summary = (snapshot) => snapshot && { count: snapshot.count, head: snapshot.head, linked: snapshot.linked, migrations: snapshot.migrations, integrity: snapshot.integrity };

/** Verify before any other audited operation can advance a missing or older restore head. */
export function verifyRecoveryHead(ctx, { namespace = ctx.namespace, pod, monitor, count }) {
  const invalid = { ok: false, exit: null, head: "unknown", position: null };
  if (!/^[a-f0-9]{64}$/.test(monitor ?? "") || !Number.isSafeInteger(count) || count < 1) return invalid;
  const run = kubectl(ctx, ["exec", pod, "--", "sh", "-c",
    `cd /data/amc && AMC_EXPECTED_MONITOR_FINGERPRINT=${monitor} amc verify --json --require-head-anchor`], { namespace, quiet: true });
  let report;
  try { report = JSON.parse(run.stdout); } catch { return { ...invalid, exit: run.status }; }
  const anchor = report?.headAnchor;
  const ok = run.status === 0 && report?.ok === true && anchor?.checked === true && anchor.status === "matched" && anchor.position === count;
  return { ok, exit: run.status, head: anchor?.status ?? "unknown", position: anchor?.position ?? null };
}

/** True when `before` is a byte-identical prefix of `after` (same event hashes, in order). */
export function isPrefix(before, after) {
  if (!before || !after || after.hashes.length < before.hashes.length) return false;
  return before.hashes.every((hash, index) => after.hashes[index] === hash);
}

/**
 * True when the restored chain is a prefix of `source` except for the trailing rows `amc backup restore` itself appends
 * to the restored workspace (its BACKUP_RESTORED ops audit sessions).
 */
export function isRestoredPrefix(restored, source) {
  if (!restored || !source) return false;
  let common = 0;
  while (common < restored.hashes.length && restored.hashes[common] === source.hashes[common]) common += 1;
  return common > 0 && restored.sessions.slice(common).every((session) => session.startsWith("ops-backup_restored-"));
}

export function waitRollout(ctx, timeoutSeconds = STARTUP_BUDGET_SECONDS) {
  const started = Date.now();
  const run = kubectl(ctx, ["rollout", "status", `deploy/${fullname(ctx)}`, `--timeout=${timeoutSeconds}s`]);
  return { ready: run.status === 0, ms: Date.now() - started };
}

export function helmRevision(ctx) {
  const run = helm(ctx, ["history", ctx.release, "-o", "json"], { quiet: true });
  try { return JSON.parse(run.stdout).at(-1)?.revision ?? null; } catch { return null; }
}

function background(ctx, args) {
  const child = spawn("kubectl", ["--context", ctx.kubeContext, "-n", ctx.namespace, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  return { child, output: () => output };
}

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

// Stand-in for the /local route's upstream (127.0.0.1:8000 in the pod): no real model is called. Exits by itself.
const STUB_UPSTREAM = 'setTimeout(()=>process.exit(0),120000);require("node:http").createServer((q,s)=>{q.resume();q.on("end",()=>{s.writeHead(200,{"content-type":"application/json"});s.end(JSON.stringify({id:"chatcmpl-deploy-verify-stub",object:"chat.completion",created:Math.floor(Date.now()/1000),model:"gpt-test",choices:[{index:0,message:{role:"assistant",content:"ok"},finish_reason:"stop"}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}))})}).listen(8000,"127.0.0.1",()=>console.log("stub upstream on 127.0.0.1:8000"))';

/**
 * deploy-verify.mjs against the release, as .github/workflows/deploy-pack.yml runs it: lease minted in the pod,
 * monitor key read through the cluster API, a loopback stub upstream, a port-forward. Returns its parsed report.
 */
export async function deployVerify(ctx, name, monitorPem) {
  const dir = mkdtempSync(join(tmpdir(), "amc-p206-verify-"));
  const ports = { studio: 20000 + Math.floor(Math.random() * 20000) };
  ports.gateway = ports.studio + 1;
  const stub = background(ctx, ["exec", `deploy/${fullname(ctx)}`, "-c", "amc-studio", "--", "node", "-e", STUB_UPSTREAM]);
  const forward = background(ctx, ["port-forward", `svc/${fullname(ctx)}`, `${ports.studio}:3212`, `${ports.gateway}:3210`]);
  try {
    const lease = inPod(ctx, `cd /data/amc && ${VAULT_ENV} amc lease issue --agent default --ttl 15m --scopes gateway:llm --routes /local --models gpt-test`, { quiet: true });
    if (lease.status !== 0 || !lease.stdout.trim()) return { pass: false, error: "lease issue failed" };
    writeFileSync(join(dir, "lease"), lease.stdout.trim(), { mode: 0o600 });
    writeFileSync(join(dir, "monitor.pub"), monitorPem, { mode: 0o600 });
    for (let i = 0; i < 60 && !(stub.output().includes("stub upstream on") && forward.output().includes("Forwarding")); i += 1) await delay(1000);
    const out = join(ctx.outDir, "checks", `${name}-deploy-verify.json`);
    ctx.run(process.execPath, [join(ctx.root, "scripts/deploy-verify.mjs"), "--target", `http://127.0.0.1:${ports.studio}`,
      "--gateway", `http://127.0.0.1:${ports.gateway}`, "--monitor-pubkey", join(dir, "monitor.pub"), "--route", "/local", "--model", "gpt-test",
      "--lease-file", join(dir, "lease"), "--out", out]);
    try { return JSON.parse((await import("node:fs")).readFileSync(out, "utf8")); } catch { return { pass: false, error: "no deploy-verify report" }; }
  } finally {
    stub.child.kill(); forward.child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

// The backup passphrase on kind is the vault passphrase file already mounted in the pod (one out-of-band secret).
const BACKUP_ENV = `${VAULT_ENV} AMC_BACKUP_PASSPHRASE_FILE="$AMC_VAULT_PASSPHRASE_FILE"`;

/**
 * `amc backup create` in the Studio pod, copied into private runner memory (never into the receipt folder) together with
 * the auditor public key that signs it (trust on first use, read through the cluster API).
 * @param {number | null} [afterAdmission] Studio clock reading before the governed turn, or null for an immediate backup.
 */
export function createBackup(ctx, label, monitor, afterAdmission = null) {
  return captureBackups(ctx, [label], monitor, afterAdmission)[0];
}

/** Each command has its own window. Copying to the runner between commands can miss the entire task. */
export function takeBackupPair(ctx, monitor, afterAdmission) {
  return captureBackups(ctx, ["under-load-1", "under-load-2"], monitor, afterAdmission);
}

function captureBackups(ctx, labels, monitor, afterAdmission) {
  const fail = error => [{ ok: false, error }];
  // Wait outside the measured interval. Only signed session events inside the CLI interval count.
  if (afterAdmission !== null && (!Number.isSafeInteger(afterAdmission) || afterAdmission < 1))
    return fail("Missing Studio pod clock before admission.");
  const wait = afterAdmission === null ? "" : `node -e '
    const fs = require("node:fs"), dir = ".amc/studio-native-tasks", since = Number(process.argv[1]);
    const deadline = Date.now() + 60000;
    const tick = () => {
      if (fs.existsSync(dir) && fs.readdirSync(dir).some(name => /^[a-f0-9]{64}[.]json$/.test(name)
        && fs.statSync(dir + "/" + name, { throwIfNoEntry: false })?.mtimeMs >= since)) return;
      if (Date.now() >= deadline) throw new Error("No new task admission in the last minute");
      setTimeout(tick, 15);
    };
    tick();' ${afterAdmission} && `;
  if (!/^[a-f0-9]{64}$/.test(monitor ?? "")) return fail("No pinned monitor for backup and recovery.");
  if (labels.some(label => !/^[a-z0-9-]+$/.test(label))) return fail("Invalid backup label.");
  const paths = labels.map(label => `/tmp/p206-${label}-${randomBytes(12).toString("hex")}.amcbackup`);
  const commands = paths.map(path => `echo started=$(date +%s%3N) && ${BACKUP_ENV} amc backup create --workspace /data/amc --out ${path} && echo finished=$(date +%s%3N)`);
  const created = inPod(ctx, `cd /data/amc && ${wait}${commands.join(" && ")}`, { quiet: true });
  if (created.status !== 0) {
    // kubectl appends its own footer. Keep a known reason only. Raw diagnostics may include workspace data.
    const known = [
      "backup inputs changed while preparing. A selected file was added.",
      "backup inputs changed while preparing. A selected file disappeared.",
      "backup SQLite source changed while preparing",
      "backup inputs changed while preparing"
    ];
    const lines = (created.stderr ?? "").split("\n");
    return fail(known.find(reason => lines.some(line => line.startsWith(reason))) ?? "backup create failed");
  }
  const measurements = [...created.stdout.matchAll(/^(started|finished)=(\d+)$/gm)];
  if (measurements.length !== paths.length * 2) return fail("Incomplete backup timing.");
  const auditor = inPod(ctx, "cat /data/amc/.amc/keys/auditor_ed25519.pub", { quiet: true });
  if (auditor.status !== 0 || !auditor.stdout.includes("PUBLIC KEY")) return fail("Could not read the backup signer.");
  const captured = [];
  for (const [index, path] of paths.entries()) {
    const begin = measurements[2 * index], end = measurements[2 * index + 1];
    const started = Number(begin[2]), finished = Number(end[2]);
    if (begin[1] !== "started" || end[1] !== "finished" || !Number.isSafeInteger(started) || !Number.isSafeInteger(finished)
        || started < 1 || started > finished || (index && captured[index - 1].finished > started)) return fail("Invalid backup timing.");
    const backupId = /backupId=(\S+)/.exec(created.stdout.slice(begin.index, end.index))?.[1];
    const bytes = inPod(ctx, `cat ${path}`, { binary: true, quiet: true });
    if (!backupId || bytes.status !== 0 || !bytes.stdout.length) return fail("Could not copy the backup out with its ID.");
    captured.push({ ok: true, monitor, started, finished, bytes: bytes.stdout, auditorPem: auditor.stdout, backupId,
      sha256: createHash("sha256").update(bytes.stdout).digest("hex"), createdAt: Date.now() });
  }
  return captured;
}

const OPERATOR = "/data/.p206-operator";

/** A pod running the release image with `claim` mounted at /data and only the vault passphrase at /run/secrets. */
export function startToolPod(ctx, { namespace = ctx.namespace, name, claim, image, stateClaim }) {
  const pod = { apiVersion: "v1", kind: "Pod", metadata: { name, namespace, labels: { "app.kubernetes.io/component": "p206-tool" } },
    spec: { restartPolicy: "Never", automountServiceAccountToken: false,
      securityContext: { fsGroup: 10001, runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001 },
      containers: [{ name: "tool", image, imagePullPolicy: "IfNotPresent", command: ["sleep", "3600"],
        env: [{ name: "AMC_VAULT_PASSPHRASE_FILE", value: "/run/secrets/amc_vault_passphrase" }],
        securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ["ALL"] } },
        volumeMounts: [{ name: "data", mountPath: "/data" }, { name: "secrets", mountPath: "/run/secrets", readOnly: true }] }],
      volumes: [{ name: "data", ...(claim ? { persistentVolumeClaim: { claimName: claim } } : { emptyDir: {} }) },
        { name: "secrets", secret: { secretName: "amc-bootstrap", items: [{ key: "vaultPassphrase", path: "amc_vault_passphrase" }] } }] } };
  if (stateClaim || !claim) {
    const mountPath = "/home/amc/.config/amc/state";
    const tool = pod.spec.containers[0];
    pod.spec.volumes.push({ name: "state", ...(stateClaim ? { persistentVolumeClaim: { claimName: stateClaim } } : { emptyDir: {} }) });
    tool.volumeMounts.push({ name: "state", mountPath });
    tool.env.push({ name: "AMC_CONTROL_CHECKPOINT_DIR", value: mountPath + "/control-checkpoints" });
  }
  if (kubectl(ctx, ["create", "-f", "-"], { namespace, input: JSON.stringify(pod) }).status !== 0) return false;
  if (kubectl(ctx, ["wait", "--for=condition=Ready", `pod/${name}`, "--timeout=180s"], { namespace }).status !== 0) return false;
  return kubectl(ctx, ["exec", name, "--", "sh", "-c",
    `umask 077; mkdir ${OPERATOR} && cd ${OPERATOR} && AMC_WORKSPACE_DIR=${OPERATOR} ${VAULT_ENV} amc init --trust-boundary isolated`],
    { namespace, quiet: true }).status === 0;
}

/** Copy a backup and its auditor key into a tool pod, then run `amc backup restore`. */
export function restoreInPod(ctx, { namespace = ctx.namespace, pod, backup, bytes = backup.bytes, target, force = false, passphrase = true }) {
  const unavailable = (stderr) => ({ status: 1, stderr, unavailable: true });
  if (!/^[a-f0-9]{64}$/.test(backup.monitor ?? "")) return unavailable("No monitor pin for restore.");
  const send = (file, input) => kubectl(ctx, ["exec", "-i", pod, "--", "sh", "-c", `umask 077; cat > /tmp/${file}`],
    { namespace, input, quiet: true }).status === 0;
  if (!send("restore.amcbackup", bytes) || !send("auditor.pub", backup.auditorPem)) return unavailable("Could not transfer the restore inputs.");
  const env = passphrase ? BACKUP_ENV : VAULT_ENV;
  return kubectl(ctx, ["exec", pod, "--", "sh", "-c",
    `cd /tmp && ${env} AMC_EXPECTED_MONITOR_FINGERPRINT=${backup.monitor} amc backup restore /tmp/restore.amcbackup --workspace ${OPERATOR} --to ${target} --pubkey /tmp/auditor.pub${force ? " --force" : ""}`], { namespace });
}

/** A successful restore reports open sessions separately. Any warning file, or a failure to check it, blocks activation. */
export function restoreWarnings(ctx, { namespace = ctx.namespace, pod, target }) {
  const run = kubectl(ctx, ["exec", pod, "--", "node", "-e",
    'const fs=require("node:fs"); process.chdir(process.argv[1]); try { process.stdout.write(fs.readFileSync("RESTORE_WARNING.txt")); } ' +
    'catch (error) { if (error.code === "ENOENT") process.exit(0); throw error; } process.exitCode=1;',
    `${target}/.amc`], { namespace, quiet: true });
  const lines = run.stdout.split("\n").filter(line => line.trim());
  if (run.status !== 0 && !lines.length) lines.push("Could not establish a warning-free restore.");
  return { all: lines, unexpected: lines };
}

/**
 * helm install `image` by digest on ctx.release (bootstrap Secret created out of band first), with any extra `values`
 * arguments, waiting up to the startup budget. Returns {secret, install, readyMs}; install is null when the Secret is missing.
 */
export function installRelease(ctx, image, values = []) {
  const secret = ensureBootstrapSecret(ctx);
  if (!secret) return { secret, install: null, readyMs: 0 };
  const started = Date.now();
  const install = helm(ctx, ["install", ctx.release, ctx.chartDir, ...imageArgs(image), ...values, "--wait", "--timeout", `${STARTUP_BUDGET_SECONDS}s`]);
  return { secret, install, readyMs: Date.now() - started };
}
