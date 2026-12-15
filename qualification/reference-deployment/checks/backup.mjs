// BR-1, BR-2 and BR-3 (docs/deploy/reference/BACKUP_RESTORE.md).
import { captureControls, restoreControls } from "./controlArchive.mjs";
import { spawn } from "node:child_process";
import { createBackup, criterion, fullname, imageUnderTest, inPod, isRestoredPrefix, kubectl, ledgerSnapshot, notRun, probeReport, restoreInPod, restoreNamespace, restoreWarnings,
  startToolPod, summary, verdict, withDeploymentOperator } from "./lib.mjs";

/** The restore namespace with its own volume and the one out-of-band passphrase it needs. */
function prepareRestoreNamespace(ctx) {
  const namespace = restoreNamespace(ctx);
  if (ctx.state.restoreNamespaceReady) return namespace;
  if (kubectl(ctx, ["create", "namespace", namespace], { namespace }).status !== 0) return null;
  const secret = kubectl(ctx, ["get", "secret", "amc-bootstrap", "-o", "jsonpath={.data.vaultPassphrase}"], { quiet: true });
  if (secret.status !== 0) return null;
  const vaultPassphrase = secret.stdout.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(vaultPassphrase)) return null;
  if (kubectl(ctx, ["create", "-f", "-"], { namespace, quiet: true, input: JSON.stringify({ apiVersion: "v1", kind: "Secret", type: "Opaque", data: { vaultPassphrase },
    metadata: { name: "amc-bootstrap", namespace } }) }).status !== 0) return null;
  const claim = { apiVersion: "v1", kind: "PersistentVolumeClaim", metadata: { name: "restore", namespace },
    spec: { accessModes: ["ReadWriteOnce"], resources: { requests: { storage: "2Gi" } } } };
  if (kubectl(ctx, ["apply", "-f", "-"], { namespace, input: JSON.stringify(claim) }).status !== 0) return null;
  const state = { ...claim, metadata: { name: "restore-state", namespace } };
  if (kubectl(ctx, ["apply", "-f", "-"], { namespace, input: JSON.stringify(state) }).status !== 0) return null;
  if (!startToolPod(ctx, { namespace, name: "restore", claim: "restore", stateClaim: "restore-state", image: imageUnderTest(ctx) })) return null;
  ctx.state.restoreNamespaceReady = true;
  return namespace;
}

/** A governed turn in the background (helm test), so the backup is taken while Studio writes. */
function turnInBackground(ctx) {
  return new Promise((done) => {
    const child = spawn("helm", ["--kube-context", ctx.kubeContext, "-n", ctx.namespace, "test", ctx.release, "--logs", "--timeout", "10m"],
      { stdio: ["ignore", "pipe", "ignore"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { if (output.length <= 262144) output += chunk; });
    child.once("error", () => done(probeReport(1, "")));
    child.once("close", code => done(probeReport(code, output.length <= 262144 ? output : "")));
  });
}

/** Compare in the Studio pod clock. Only the session returned by the submitted turn can earn credit. */
function inWindow(source, backup) {
  return source?.turnWrites?.filter(({ ts }) => ts >= backup.started && ts <= backup.finished) ?? [];
}

export function countTurnWrites(source, backup, sessionId) {
  return sessionId ? inWindow(source, backup).filter(row => row.sessionId === sessionId).length : 0;
}

/** Keep potential windows until Helm has identified the submitted session. A failed attempt is terminal. */
export async function recordBackupWindow(capture, readSource, windows, load) {
  let turn;
  const confirmation = load.then(report => { turn = report; });
  const candidates = [];
  function choose() {
    if (!turn?.ok || !turn.sessionId) return;
    let selected;
    for (const { result, rows, detail } of candidates) {
      detail.turnWrites = countTurnWrites({ turnWrites: rows }, result, turn.sessionId);
      if (detail.turnWrites && !selected) selected = result;
    }
    return selected;
  }
  for (let index = 1; index <= 4; index++) {
    const result = capture(index);
    if (!result.ok) {
      windows.push({ ok: false, error: result.error });
      return result;
    }
    const source = readSource();
    const { started, finished, backupId, sha256 } = result;
    if (!source || !Number.isSafeInteger(started) || !Number.isSafeInteger(finished) || finished < started)
      return { ok: false, error: "Missing ledger snapshot or invalid command timing." };
    const rows = inWindow(source, result);
    const detail = { ok: true, backupId, sha256, started, finished, observedWrites: rows.length, turnWrites: rows.length ? null : 0 };
    windows.push(detail);
    if (rows.length) candidates.push({ result, rows, detail });
    // Synchronous kubectl calls can defer the Helm completion callback until the next event-loop turn.
    if (index === 4) await confirmation;
    else await new Promise(resolve => setImmediate(resolve));
    const selected = choose();
    if (selected || index === 4) return selected ?? result;
  }
  throw new Error("No backup attempt was recorded.");
}

/** The backup can contain the still-active operator. Revoke it on the isolated copy before allowing the copy to be used. */
export function retireRestoredOperator(ctx, namespace, username) {
  if (!/^amc-probe-[a-f0-9]{24}$/.test(username)) return false;
  const run = cmd => kubectl(ctx, ["exec", "restore", "--", "sh", "-c",
    `cd /data/amc && AMC_WORKSPACE_DIR=/data/amc amc user ${cmd}`], { namespace, quiet: true });
  if (run(`revoke ${username}`).status !== 0) return false;
  const list = run("list");
  return list.status === 0 && list.stdout.split("\n").some(line => line.startsWith(username + " | ") && line.includes(" | status=REVOKED | "));
}

export function verifyRestoredWorkspace(ctx, namespace, monitor) {
  if (!/^[a-f0-9]{64}$/.test(monitor ?? "")) return criterion("amc verify on the restored ledger", false);
  const result = kubectl(ctx, ["exec", "restore", "--", "sh", "-c",
    `cd /data/amc && AMC_EXPECTED_MONITOR_FINGERPRINT=${monitor} amc verify --json`], { namespace, quiet: true });
  let report;
  try { report = JSON.parse(result.stdout); } catch { /* Missing evidence fails the check. */ }
  return criterion("amc verify on the restored ledger", result.status === 0 && report?.ok === true,
    { exit: result.status, head: report?.headAnchor?.status ?? "unknown" });
}

async function br1(ctx) {
  const criteria = [];
  ctx.state.loadBackup = null;
  const controls = captureControls(ctx);
  if (!controls) return verdict([criterion("read the separate checkpoint store", false)]);
  const windows = [];
  const { backup, turn, username } = await withDeploymentOperator(ctx, async (username) => {
    const clock = inPod(ctx, "date +%s%3N", { quiet: true });
    const since = clock.status === 0 ? Number(clock.stdout.trim()) : NaN;
    const load = turnInBackground(ctx);
    let turn;
    let backup;
    try {
      const pod = `pod/${fullname(ctx)}-governed-turn`;
      const running = kubectl(ctx, ["wait", "--for=create", pod, "--timeout=60s"]).status === 0
        && kubectl(ctx, ["wait", "--for=condition=Ready", pod, "--timeout=60s"]).status === 0;
      backup = running ? await recordBackupWindow(index => createBackup(ctx, `under-load-${index}`, ctx.state.monitor?.fingerprint, index === 1 ? since : null),
        () => ledgerSnapshot(ctx), windows, load)
        : { ok: false, error: "The governed workload did not start." };
    } finally {
      turn = await load;
    }
    return { backup, turn, username };
  });

  criteria.push(criterion("amc backup create and governed turn both complete", backup.ok && turn.ok && !!turn.sessionId,
    { backup: backup.ok ? backup.backupId : backup.error, turn, windows }));
  if (!backup.ok) return verdict(criteria);
  const stable = controls.digest === captureControls(ctx)?.digest;
  criteria.push(criterion("the separate control archive stayed unchanged across backup", stable,
    { files: controls.count, sha256: controls.digest }));
  if (!stable) return verdict(criteria);
  const source = ledgerSnapshot(ctx);
  const turnWrites = countTurnWrites(source, backup, turn.sessionId);
  criteria.push(criterion("submitted session recorded writes during the backup command", turn.ok && turnWrites > 0, { turnWrites, started: backup.started, finished: backup.finished }));
  const namespace = prepareRestoreNamespace(ctx);
  criteria.push(criterion("new namespace and volume ready", namespace !== null, namespace));
  if (!namespace) return verdict(criteria);
  const copied = restoreControls(ctx, namespace, "restore", controls);
  criteria.push(criterion("matching control checkpoint archive on a separate state volume", copied));
  if (!copied) return verdict(criteria);
  kubectl(ctx, ["exec", "-i", "restore", "--", "sh", "-c", "cat > /tmp/verify.amcbackup"], { namespace, input: backup.bytes, quiet: true });
  kubectl(ctx, ["exec", "-i", "restore", "--", "sh", "-c", "cat > /tmp/auditor.pub"], { namespace, input: backup.auditorPem, quiet: true });
  const verify = kubectl(ctx, ["exec", "restore", "--", "sh", "-c",
    'AMC_BACKUP_PASSPHRASE_FILE="$AMC_VAULT_PASSPHRASE_FILE" amc backup verify /tmp/verify.amcbackup --checkpoint-workspace /data/amc --pubkey /tmp/auditor.pub --json'], { namespace });
  criteria.push(criterion("amc backup verify passes", verify.status === 0, { exit: verify.status }));
  if (verify.status !== 0) return verdict(criteria);
  const restored = restoreInPod(ctx, { namespace, pod: "restore", backup, target: "/data/amc" });
  let copy, warnings;
  try {
    warnings = restoreWarnings(ctx, { namespace, pod: "restore", target: "/data/amc" });
    criteria.push(criterion("restore into the new namespace and volume", restored.status === 0, { exit: restored.status, warnings: warnings.all }));
    copy = ledgerSnapshot(ctx, { namespace, pod: "restore", container: "tool", db: "/data/amc/.amc/evidence.sqlite" });
  } finally {
    if (username) criteria.push(criterion("operator revoked on restored copy", retireRestoredOperator(ctx, namespace, username)));
  }
  const retired = criteria.at(-1).ok;
  const verified = verifyRestoredWorkspace(ctx, namespace, backup.monitor);
  criteria.push(verified);
  if (restored.status === 0 && warnings.unexpected.length === 0 && retired && verified.ok) ctx.state.loadBackup = { ...backup, controls };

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

function snapshot(ctx, namespace, path, pod = "restore") {
  // Compare actual bytes, never just filenames. Only a digest leaves the pod.
  const result = kubectl(ctx, ["exec", pod, "--", "node", "-e", `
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

/** A failed kubectl invocation or an unrelated verification error proves nothing about the damage. */
export function refusalReason(run) {
  if (run.unavailable || run.status !== 1) return null;
  const message = run.stderr.trim();
  if (/^backup verify failed: backup passphrase required for full verification$/m.test(message)) return "passphrase-required";
  if (/^restore target \/data\/amc holds another workspace: its key set is not the backup's/m.test(message)) return "different-workspace";
  if (/^backup verify failed: (?:payload sha mismatch|manifest digest mismatch)(?:;|$)/m.test(message)
    || (/^backup verify failed: backup bundle extract failed:/m.test(message)
      && /(?:gzip: [^\n]*(?:invalid compressed data|unexpected end of file)|invalid (?:distance|block|code)|incorrect data check)/i.test(message))) return "corrupt-archive";
  return null;
}

async function br3(ctx) {
  const backup = ctx.state.loadBackup;
  const namespace = backup ? prepareRestoreNamespace(ctx) : null;
  if (!backup || !namespace) return notRun("BR-1 did not leave a backup and a restore namespace", ["BR-1"]);
  const criteria = [];
  const tampered = restoreInPod(ctx, { namespace, pod: "restore", backup, bytes: flipOneByte(backup.bytes), target: "/data/br3-tampered" });
  const corruptReason = refusalReason(tampered);
  criteria.push(criterion("one flipped byte rejected without a partial workspace",
    corruptReason === "corrupt-archive" && snapshot(ctx, namespace, "/data/br3-tampered") === "ABSENT",
    { exit: tampered.status, reason: corruptReason }));

  // The backup key is the passphrase file (no KeyProvider-wrapped backup key exists yet); withholding it stands in for the outage.
  const keyless = restoreInPod(ctx, { namespace, pod: "restore", backup, target: "/data/br3-keyless", passphrase: false });
  criteria.push(criterion("backup key withheld: refused with an error, no partial workspace", refusalReason(keyless) === "passphrase-required" && snapshot(ctx, namespace, "/data/br3-keyless") === "ABSENT",
    { exit: keyless.status, reason: refusalReason(keyless), note: "backup passphrase withheld; KeyProvider-wrapped backup keys are not implemented (P2-08)" }));
  // Use the original absolute path on a different empty volume. A wrong checkpoint address would mask the key refusal.
  const pod = "foreign", target = "/data/amc";
  if (!backup.controls || !startToolPod(ctx, { namespace, name: pod, claim: null, image: imageUnderTest(ctx) }))
    return verdict([...criteria, criterion("a separate tenant pod was ready", false)]);
  const init = kubectl(ctx, ["exec", pod, "--", "sh", "-c", 'mkdir /data/amc && cd /data/amc && AMC_WORKSPACE_DIR=/data/amc AMC_VAULT_PASSPHRASE="$(cat "$AMC_VAULT_PASSPHRASE_FILE")" amc init --trust-boundary isolated'],
    { namespace, quiet: true });
  const before = init.status === 0 && restoreControls(ctx, namespace, pod, backup.controls)
    ? snapshot(ctx, namespace, target + "/.amc", pod) : null;
  if (!/^[a-f0-9]{64}$/.test(before ?? "")) return verdict([...criteria, criterion("a separate tenant was initialized", false)]);
  const crossTenant = restoreInPod(ctx, { namespace, pod, backup, target, force: true });
  const after = snapshot(ctx, namespace, target + "/.amc", pod);

  criteria.push(criterion("restore into another tenant's workspace: refused with an error, tenant unchanged", refusalReason(crossTenant) === "different-workspace" && before === after,
    { exit: crossTenant.status, reason: refusalReason(crossTenant), tenantChanged: before !== after }));
  return verdict(criteria);
}

export const checks = { "BR-1": br1, "BR-2": br2, "BR-3": br3 };
