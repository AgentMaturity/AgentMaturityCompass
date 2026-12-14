// BR-1, BR-2 and BR-3 (docs/deploy/reference/BACKUP_RESTORE.md).
import { spawn } from "node:child_process";
import { createBackup, criterion, fullname, imageUnderTest, isRestoredPrefix, kubectl, ledgerSnapshot, notRun, restoreInPod, restoreNamespace, restoreWarnings,
  startToolPod, summary, verdict, withDeploymentOperator } from "./lib.mjs";

/** The restore namespace with its own volume and the bootstrap Secret copied in (created out of band, as at install). */
function prepareRestoreNamespace(ctx) {
  const namespace = restoreNamespace(ctx);
  if (ctx.state.restoreNamespaceReady) return namespace;
  if (kubectl(ctx, ["create", "namespace", namespace], { namespace }).status !== 0) return null;
  const secret = kubectl(ctx, ["get", "secret", "amc-bootstrap", "-o", "json"], { quiet: true });
  if (secret.status !== 0) return null;
  const { data, type } = JSON.parse(secret.stdout);
  if (kubectl(ctx, ["create", "-f", "-"], { namespace, quiet: true, input: JSON.stringify({ apiVersion: "v1", kind: "Secret", type, data,
    metadata: { name: "amc-bootstrap", namespace } }) }).status !== 0) return null;
  const claim = { apiVersion: "v1", kind: "PersistentVolumeClaim", metadata: { name: "restore", namespace },
    spec: { accessModes: ["ReadWriteOnce"], resources: { requests: { storage: "2Gi" } } } };
  if (kubectl(ctx, ["apply", "-f", "-"], { namespace, input: JSON.stringify(claim) }).status !== 0) return null;
  if (!startToolPod(ctx, { namespace, name: "restore", claim: "restore", image: imageUnderTest(ctx) })) return null;
  ctx.state.restoreNamespaceReady = true;
  return namespace;
}

/** A governed turn in the background (helm test), so the backup is taken while Studio writes. */
function turnInBackground(ctx) {
  return new Promise((done) => {
    const child = spawn("helm", ["--kube-context", ctx.kubeContext, "-n", ctx.namespace, "test", ctx.release, "--timeout", "10m"], { stdio: "ignore" });
    child.once("error", () => done({ exit: 1, paired: true }));
    child.once("close", (code) => done({ exit: code, paired: true }));
  });
}

/** Count turn events in the same pod clock as the start and end of the backup command. */
export function countTurnWrites(source, backup) {
  return source?.turnWrites?.filter(ts => ts >= backup.started && ts <= backup.finished).length ?? 0;
}

/** The hook may spend several seconds signing in. Only restore one actual backup with concurrent writes. */
export function recordBackupWindow(capture, readSource, windows) {
  for (let index = 1; index <= 4; index++) {
    const result = capture(index);
    if (!result.ok) {
      windows.push({ ok: false, error: result.error });
      return result;
    }
    const source = readSource();
    const { started, finished, backupId, sha256 } = result;
    const turnWrites = countTurnWrites(source, result);
    windows.push({ ok: true, backupId, sha256, started, finished, turnWrites });
    if (!source || !Number.isSafeInteger(started) || !Number.isSafeInteger(finished) || finished < started)
      return { ok: false, error: "Missing ledger snapshot or invalid command timing." };
    if (turnWrites || index === 4) return result;
  }
  throw new Error("No backup attempt was recorded.");
}

/** The backup can contain the still-active operator. Revoke it on the isolated copy before allowing the copy to be used. */
export function retireRestoredOperator(ctx, namespace, username) {
  if (!/^amc-probe-[a-f0-9]{24}$/.test(username)) return false;
  const run = cmd => kubectl(ctx, ["exec", "restore", "--", "sh", "-c",
    `cd /data/amc/br1 && AMC_WORKSPACE_DIR=/data/amc/br1 amc user ${cmd}`], { namespace, quiet: true });
  if (run(`revoke ${username}`).status !== 0) return false;
  const list = run("list");
  return list.status === 0 && list.stdout.split("\n").some(line => line.startsWith(username + " | ") && line.includes(" | status=REVOKED | "));
}

async function br1(ctx) {
  const criteria = [];
  const windows = [];
  const { backup, turn, username } = await withDeploymentOperator(ctx, async (username) => {
    const load = turnInBackground(ctx);
    let turn;
    let backup;
    try {
      const pod = `pod/${fullname(ctx)}-governed-turn`;
      const running = kubectl(ctx, ["wait", "--for=create", pod, "--timeout=60s"]).status === 0
        && kubectl(ctx, ["wait", "--for=condition=Ready", pod, "--timeout=60s"]).status === 0;
      backup = running ? recordBackupWindow(index => createBackup(ctx, `under-load-${index}`, ctx.state.monitor?.fingerprint),
        () => ledgerSnapshot(ctx), windows)
        : { ok: false, error: "The governed workload did not start." };
    } finally {
      turn = await load;
    }
    return { backup, turn, username };
  });

  ctx.state.loadBackup = null;
  criteria.push(criterion("amc backup create and governed turn both complete", backup.ok && turn.exit === 0,
    { backup: backup.ok ? backup.backupId : backup.error, turn, windows }));
  if (!backup.ok) return verdict(criteria);
  const source = ledgerSnapshot(ctx);
  const turnWrites = countTurnWrites(source, backup);
  criteria.push(criterion("turn writes recorded during the backup command", turnWrites > 0, { turnWrites, started: backup.started, finished: backup.finished }));
  const namespace = prepareRestoreNamespace(ctx);
  criteria.push(criterion("new namespace and volume ready", namespace !== null, namespace));
  if (!namespace) return verdict(criteria);
  kubectl(ctx, ["exec", "-i", "restore", "--", "sh", "-c", "cat > /tmp/verify.amcbackup"], { namespace, input: backup.bytes, quiet: true });
  kubectl(ctx, ["exec", "-i", "restore", "--", "sh", "-c", "cat > /tmp/auditor.pub"], { namespace, input: backup.auditorPem, quiet: true });
  const verify = kubectl(ctx, ["exec", "restore", "--", "sh", "-c",
    'AMC_BACKUP_PASSPHRASE_FILE="$AMC_VAULT_PASSPHRASE_FILE" amc backup verify /tmp/verify.amcbackup --pubkey /tmp/auditor.pub --json'], { namespace });
  criteria.push(criterion("amc backup verify passes", verify.status === 0, { exit: verify.status }));
  if (verify.status !== 0) return verdict(criteria);
  const restored = restoreInPod(ctx, { namespace, pod: "restore", backup, target: "/data/amc/br1" });
  let copy, warnings;
  try {
    warnings = restoreWarnings(ctx, { namespace, pod: "restore", target: "/data/amc/br1" });
    criteria.push(criterion("restore into the new namespace and volume", restored.status === 0, { exit: restored.status, warnings: warnings.all }));
    copy = ledgerSnapshot(ctx, { namespace, pod: "restore", container: "tool", db: "/data/amc/br1/.amc/evidence.sqlite" });
  } finally {
    if (username) criteria.push(criterion("operator revoked on restored copy", retireRestoredOperator(ctx, namespace, username)));
  }
  if (restored.status === 0 && warnings.unexpected.length === 0 && criteria.at(-1).ok) ctx.state.loadBackup = backup;

  criteria.push(criterion("restored ledger verifies (chain links, integrity_check, no restore warning beyond open-session seals)",
    copy?.linked === true && copy.integrity === "ok" && warnings.unexpected.length === 0, { ...summary(copy), unexpected: warnings.unexpected }));
  criteria.push(criterion("restored head is a prefix of the source chain (beyond the restore's own audit rows)", isRestoredPrefix(copy, source), { restored: copy?.count ?? null, source: source?.count ?? null }));
  return verdict(criteria);
}

async function br2(ctx) {
  if (ctx.targets.status !== "agreed") {
    return notRun(`recovery targets are "${ctx.targets.status}", not partner-agreed: RPO and RTO cannot be judged`, ["Sid + P2-03 partner"]);
  }
  return notRun("RPO/RTO measurement on volume loss is not implemented in this harness slice", ["P2-06 follow-up"]);
}

function flipOneByte(bytes) {
  const copy = Buffer.from(bytes);
  copy[Math.floor(copy.length / 2)] ^= 0x01;
  return copy;
}

const lastLine = (run) => run.stderr.trim().split("\n").filter(Boolean).at(-1) ?? "";
function snapshot(ctx, namespace, path) {
  // Compare actual bytes, never just filenames. Only a digest leaves the pod.
  const result = kubectl(ctx, ["exec", "restore", "--", "node", "-e", `
    const fs = require("node:fs"), crypto = require("node:crypto");
    const hash = () => crypto.createHash("sha256");
    try { fs.lstatSync(process.argv[1]); }
    catch (error) { if (error.code !== "ENOENT") throw error; console.log("ABSENT"); process.exit(0); }
    process.chdir(process.argv[1]);
    const files = fs.readdirSync(".", { recursive: true }).sort().map(file => {
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) return [file, stat.mode];
      if (!stat.isFile()) throw Error("Unexpected file type");
      return [file, stat.mode, hash().update(fs.readFileSync(file)).digest("hex")];
    });
    if (!files.length) throw Error("Empty workspace");
    console.log(hash().update(JSON.stringify(files)).digest("hex"));
  `, path], { namespace, quiet: true });
  return result.status === 0 ? result.stdout.trim() : null;
}

const refused = (run, why) => !run.unavailable && run.status !== 0 && why.test(run.stderr);

async function br3(ctx) {
  const backup = ctx.state.loadBackup;
  const namespace = backup ? prepareRestoreNamespace(ctx) : null;
  if (!backup || !namespace) return notRun("BR-1 did not leave a backup and a restore namespace", ["BR-1"]);
  const criteria = [];
  const tampered = restoreInPod(ctx, { namespace, pod: "restore", backup, bytes: flipOneByte(backup.bytes), target: "/data/amc/br3-tampered" });
  criteria.push(criterion("one flipped byte: refused with an error, no partial workspace", refused(tampered, /backup verify failed|corrupt|invalid (?:distance|block|code)|incorrect data check/i) && snapshot(ctx, namespace, "/data/amc/br3-tampered") === "ABSENT",
    { exit: tampered.status, message: lastLine(tampered) }));
  // The backup key is the passphrase file (no KeyProvider-wrapped backup key exists yet); withholding it stands in for the outage.
  const keyless = restoreInPod(ctx, { namespace, pod: "restore", backup, target: "/data/amc/br3-keyless", passphrase: false });
  criteria.push(criterion("backup key withheld: refused with an error, no partial workspace", refused(keyless, /backup passphrase/i) && snapshot(ctx, namespace, "/data/amc/br3-keyless") === "ABSENT",
    { exit: keyless.status, message: lastLine(keyless), note: "backup passphrase withheld; KeyProvider-wrapped backup keys are not implemented (P2-08)" }));
  // Another tenant: a separately initialised workspace in the same volume.
  const init = kubectl(ctx, ["exec", "restore", "--", "sh", "-c", 'mkdir /data/amc/tenant-b && cd /data/amc/tenant-b && AMC_WORKSPACE_DIR=/data/amc/tenant-b AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")" amc init --trust-boundary isolated'],
    { namespace });
  const before = init.status === 0 ? snapshot(ctx, namespace, "/data/amc/tenant-b/.amc") : null;
  if (!/^[a-f0-9]{64}$/.test(before ?? "")) return verdict([...criteria, criterion("a separate tenant was initialized", false)]);
  const crossTenant = restoreInPod(ctx, { namespace, pod: "restore", backup, target: "/data/amc/tenant-b", force: true });
  const after = snapshot(ctx, namespace, "/data/amc/tenant-b/.amc");
  criteria.push(criterion("restore into another tenant's workspace: refused with an error, tenant unchanged", refused(crossTenant, /holds another workspace/) && before === after,
    { exit: crossTenant.status, message: lastLine(crossTenant), tenantChanged: before !== after }));
  return verdict(criteria);
}

export const checks = { "BR-1": br1, "BR-2": br2, "BR-3": br3 };
