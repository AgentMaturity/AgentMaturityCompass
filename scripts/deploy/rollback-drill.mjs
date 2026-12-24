#!/usr/bin/env node
// Container-level rollback drill (root ruling 2026-10-03: the tested rollback until
// a cluster is available). Runs image A on a fresh workspace volume, proves a
// governed turn, replaces it with image B on the same volume, proves again, rolls
// back to A by its sha256 image id and proves a third time. If B migrated the ledger, A must
// refuse it as documented, and the third proof runs on B again. Writes a JSON receipt.
//
//   node scripts/deploy/rollback-drill.mjs --image-a amc-studio:s1-a --image-b amc-studio:s1-b \
//     --secrets-dir <dir with amc_vault_passphrase, amc_owner_username, amc_owner_password> \
//     --out receipt.json [--port 3212] [--ready-timeout-ms 180000]
//
// Exit 0: drill passed. Exit 1: a step failed (the drill fails closed; later
// steps are skipped). Exit 2: usage error or "docker daemon unavailable".
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { realpathSync, writeFileSync } from "node:fs";
import { arch, platform, release } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { withProbeAccount } from "./probe-account.mjs";
import { governedTurnProbe } from "./governed-turn-probe.mjs";

export const IMAGE_ID = /^sha256:[a-f0-9]{64}$/;
const DOWNGRADE_REFUSAL = /ledger schema version \d+ is newer than this AMC; restore the pre-upgrade backup or upgrade AMC/;
export const STEP_IDS = ["deploy-a", "probe-a", "upgrade-b", "probe-b", "rollback-a", "probe-after-rollback"];
const PROBE_PASSES = new Set(["verified", "verified-prefix"]);

export class DrillUnavailable extends Error {}

/** A throwaway operator for the isolated rehearsal. No credential enters the command line or receipt. */
export async function withProbeOperator(docker, container, use) {
  return withProbeAccount((action, username, source) =>
    docker(["exec", container, "node", "--input-type=module", "-e", source, "amc-probe", action, username]), use);
}

/** Default docker runner: synchronous CLI call returning {status, stdout, stderr}. */
export function dockerCli(args) {
  const run = spawnSync("docker", args, { encoding: "utf8" });
  return { status: run.status ?? 1, stdout: run.stdout ?? "", stderr: run.stderr ?? String(run.error?.message ?? "") };
}

export function inspectId(docker, ref) {
  const run = docker(["image", "inspect", "--format", "{{.Id}}", ref]);
  const id = run.stdout.trim();
  if (run.status !== 0) throw new Error(`docker image inspect ${ref} failed: ${run.stderr.trim()}`);
  if (!IMAGE_ID.test(id)) throw new Error(`image ${ref} resolved to "${id}", not a sha256 image id`);
  return id;
}

/** Studio's own readiness, through the published port (bootstrap finished, signed configs verify). */
async function studioReady(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/readyz`, { signal: AbortSignal.timeout(5_000) });
    return response.status === 200;
  } catch {
    return false;
  }
}

/**
 * One-time LAN pairing code for the probe's login. The image bootstraps in LAN mode, which refuses
 * login without one. The vault passphrase is read inside the container and never leaves it.
 */
export function mintPairingCode(docker, container) {
  const run = docker(["exec", container, "sh", "-c", 'cd /data/amc && AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")" amc pair create --ttl 10m']);
  const code = /Pairing code: (\d+)/.exec(run.stdout)?.[1];
  if (run.status !== 0 || !code) throw new Error(`amc pair create in ${container} failed: ${run.stderr.trim() || "no code printed"}`);
  return code;
}

/**
 * Run the drill with an injected docker runner and probe so it can be tested
 * without a daemon. probe(container): Promise<{status: "verified"|"failed", ...}>.
 */
export async function runRollbackDrill({ imageA, imageB, secretsDir, port = 3212, docker = dockerCli, probe, sourceCommit = null,
  pollMs = 1000, pinTimeoutMs = 180_000, ready = () => studioReady(port) }) {
  if (docker(["info", "--format", "{{.ServerVersion}}"]).status !== 0) throw new DrillUnavailable("docker daemon unavailable");
  const images = { a: { ref: imageA, id: inspectId(docker, imageA) }, b: { ref: imageB, id: inspectId(docker, imageB) } };
  const suffix = randomBytes(4).toString("hex");
  const container = `amc-rollback-drill-${suffix}`;
  const volume = `amc-rollback-drill-${suffix}`;
  const steps = STEP_IDS.map((id) => ({ id, status: "skipped" }));
  const receipt = {
    kind: "amc.rollback-drill/1", sourceCommit, startedAt: new Date().toISOString(),
    environment: { node: process.version, platform: platform(), release: release(), arch: arch() },
    images, container, volume, steps, status: "failed", monitorPin: null, probeStatuses: [], downgradeRefused: null,
    monitorPinSource: "trust-on-first-use: read from the drill's own workspace volume after A's first bootstrap",
    notExercised: ["Kubernetes/Helm rollback (helm rollback, kubectl rollout undo): container-level drill only"]
  };
  // Studio anchors a verdict only to a monitor key the operator pinned (AMC_EXPECTED_MONITOR_FINGERPRINT). The key
  // exists after A's first bootstrap, so the drill reads it through docker (not the HTTP target) and pins it.
  let pin = null;
  const waitReady = async (deadline, reason, ended = () => false) => {
    // Let A's first bootstrap finish: restarting it mid-bootstrap leaves an unsigned diagnostic bank (readyz 503).
    while (!(await ready())) {
      if (ended()) return;
      if (Date.now() >= deadline) throw new Error(`${container} not ready before ${reason}`);
      await new Promise((done) => setTimeout(done, pollMs));
    }
  };
  const pinMonitor = async () => {
    const deadline = Date.now() + pinTimeoutMs;
    await waitReady(deadline, "its monitor key could be pinned");
    for (;;) {
      const run = docker(["exec", container, "cat", "/data/amc/.amc/keys/monitor_ed25519.pub"]);
      if (run.status === 0 && run.stdout.includes("BEGIN PUBLIC KEY")) return createHash("sha256").update(run.stdout, "utf8").digest("hex");
      if (Date.now() >= deadline) throw new Error(`monitor key not readable in ${container}: ${run.stderr.trim() || "no key yet"}`);
      await new Promise((done) => setTimeout(done, pollMs));
    }
  };
  const start = (id) => {
    docker(["rm", "-f", container]);
    const run = docker(["run", "-d", "--name", container, "-p", `127.0.0.1:${port}:3212`,
      "-v", `${volume}:/data/amc`, "-v", `${resolve(secretsDir)}:/run/secrets:ro`,
      "-e", "AMC_BIND=0.0.0.0", "-e", "AMC_BOOTSTRAP=1",
      // The drill owns this disposable workspace; each container has a fresh home and needs explicit consent.
      "-e", "AMC_TRUST_WORKSPACE=1",
      // Studio admits native requests only from the bind host or these origins; the probe calls 127.0.0.1:<port>.
      "-e", `AMC_CORS_ALLOWED_ORIGINS=http://127.0.0.1:${port}`,
      "-e", "AMC_ALLOWED_CIDRS=127.0.0.1/32,::1/128,172.16.0.0/12,10.0.0.0/8,192.168.0.0/16",
      "-e", "AMC_VAULT_PASSPHRASE_FILE=/run/secrets/amc_vault_passphrase",
      "-e", "AMC_BOOTSTRAP_OWNER_USERNAME_FILE=/run/secrets/amc_owner_username",
      "-e", "AMC_BOOTSTRAP_OWNER_PASSWORD_FILE=/run/secrets/amc_owner_password",
      ...(pin ? ["-e", `AMC_EXPECTED_MONITOR_FINGERPRINT=${pin}`] : []),
      "--read-only", "--tmpfs", "/tmp", "--tmpfs", "/home/amc:uid=10001,gid=10001,mode=0700", id]);
    if (run.status !== 0) throw new Error(`docker run ${id} failed: ${run.stderr.trim()}`);
    const running = docker(["inspect", "--format", "{{.Image}}", container]).stdout.trim();
    if (running !== id) throw new Error(`container runs ${running || "nothing"}, expected ${id}`);
    return { imageId: id };
  };
  const probeContainer = async () => {
    await waitReady(Date.now() + pinTimeoutMs, "creating the check operator");
    return probe(container);
  };
  // Across a ledger migration A must refuse in the words of docs/deploy/reference/ROLLBACK.md step 2, and B must go on with
  // the same record. The receipt keeps the refusal. Any other silence of A still fails.
  const probeAfterRollback = async () => {
    const refused = () => {
      const { stdout, stderr } = docker(["logs", container]);
      receipt.downgradeRefused = DOWNGRADE_REFUSAL.exec(`${stdout}\n${stderr}`)?.[0] ?? null;
      return receipt.downgradeRefused !== null;
    };
    await waitReady(Date.now() + pinTimeoutMs, "creating the check operator", refused);
    if (receipt.downgradeRefused) start(images.b.id);
    return probeContainer();
  };
  const plan = [
    async () => { start(images.a.id); pin = await pinMonitor(); receipt.monitorPin = pin; return start(images.a.id); }, probeContainer,
    () => start(images.b.id), probeContainer,
    () => start(images.a.id), probeAfterRollback
  ];
  try {
    for (const [index, action] of plan.entries()) {
      try {
        const detail = await action();
        // A probe step passes only on "verified" or "verified-prefix", and records which (P0-14); a result without one fails.
        const isProbe = index % 2 === 1;
        const failed = isProbe ? !PROBE_PASSES.has(detail?.status) : detail?.status !== undefined;
        steps[index] = { id: STEP_IDS[index], status: failed ? "failed" : "passed",
          ...(detail?.imageId ? { imageId: detail.imageId } : {}),
          ...(detail?.status ? { probe: { status: detail.status, failedStep: detail.failedStep ?? null, verification: detail.verification ?? null,
            verificationScope: detail.verificationScope ?? null, failedDetail: detail.steps?.find((s) => s.status === "failed")?.detail ?? null } } : {}) };
      } catch (error) {
        steps[index] = { id: STEP_IDS[index], status: "failed", detail: error.message };
      }
      if (steps[index].status !== "passed") break;
    }
  } finally {
    docker(["rm", "-f", container]);
    docker(["volume", "rm", "-f", volume]);
    receipt.finishedAt = new Date().toISOString();
  }
  receipt.status = steps.every((s) => s.status === "passed") ? "passed" : "failed";
  receipt.probeStatuses = steps.filter((s) => s.probe).map((s) => s.probe.status);
  return receipt;
}

function parseArgs(argv) {
  const known = ["image-a", "image-b", "secrets-dir", "out", "port", "ready-timeout-ms"];
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "");
    if (!known.includes(key) || argv[i + 1] === undefined) throw new Error(`unknown or incomplete option ${argv[i]}`);
    args[key] = argv[i + 1];
  }
  for (const key of ["image-a", "image-b", "secrets-dir", "out"]) if (!args[key]) throw new Error(`--${key} is required`);
  return args;
}

const invokedDirectly = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`rollback-drill: ${error.message}`);
    process.exit(2);
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const port = Number(args.port ?? 3212);
  const probe = (container) => withProbeOperator(dockerCli, container, credentials => governedTurnProbe({
    baseUrl: `http://127.0.0.1:${port}`, ...credentials, pairingCode: () => mintPairingCode(dockerCli, container),
    readyTimeoutMs: Number(args["ready-timeout-ms"] ?? 180_000)
  }));
  let sourceCommit = null;
  try { sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(); } catch { /* not a checkout */ }
  try {
    const receipt = await runRollbackDrill({ imageA: args["image-a"], imageB: args["image-b"], secretsDir: args["secrets-dir"], port, probe, sourceCommit,
      pinTimeoutMs: Number(args["ready-timeout-ms"] ?? 180_000) });
    writeFileSync(args.out, `${JSON.stringify(receipt, null, 2)}\n`);
    console.log(`rollback-drill: ${receipt.status} ${receipt.steps.map((s) => `${s.id}=${s.status}`).join(",")}${receipt.downgradeRefused ? ` (A refused the migrated ledger, B went on: ${receipt.downgradeRefused})` : ""}`);
    process.exit(receipt.status === "passed" ? 0 : 1);
  } catch (error) {
    console.error(`rollback-drill: ${error.message}`);
    process.exit(error instanceof DrillUnavailable ? 2 : 1);
  }
}
