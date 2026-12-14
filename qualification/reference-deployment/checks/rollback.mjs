// RB-1 and RB-2 (docs/deploy/reference/ROLLBACK.md).
import { criterion, fullname, imageBase, upgradeCtx, governedTurn, helm, helmRevision, isPrefix, kubectl, ledgerSnapshot, notRun, restoreInPod, restoreWarnings,
  startToolPod, summary, verdict, waitRollout } from "./lib.mjs";

/**
 * RB-1: --image-a and --image-b differ by a schema version (UPG-1 needs that), so "N-1 with no schema change" is the
 * previous chart revision on image N: a values-only upgrade (resources.requests.cpu), then helm rollback to it.
 */
async function rb1(ctx) {
  const criteria = [];
  const target = helmRevision(ctx);
  const changed = helm(ctx, ["upgrade", ctx.release, ctx.chartDir, "--reuse-values", "--set", "resources.requests.cpu=250m", "--wait", "--timeout", "10m"]);
  criteria.push(criterion("values-only upgrade to revision N", changed.status === 0 && target !== null, { from: target, exit: changed.status }));
  const before = ledgerSnapshot(ctx);
  const rollback = helm(ctx, ["rollback", ctx.release, String(target), "--wait", "--timeout", "10m"]);
  criteria.push(criterion("helm rollback from N to N-1", rollback.status === 0, { to: target, exit: rollback.status }));
  const turn = await governedTurn(ctx);
  criteria.push(criterion("governed turn passes after the rollback", turn.ok, turn));
  const after = ledgerSnapshot(ctx);
  // Each receipt binds an event hash; an unchanged chain prefix keeps every earlier receipt's event verifiable.
  criteria.push(criterion("events behind receipts issued before the rollback unchanged (chain prefix)", isPrefix(before, after) && after.linked,
    { receipts: ctx.state.upgradeReceipts ?? [], before: before?.count ?? null, after: after?.count ?? null }));
  return verdict(criteria);
}

/**
 * RB-2: helm rollback to the image A revision after image B migrated the ledger. A must refuse the newer schema
 * (P2-09 downgrade guard) or read it by design; then the pre-upgrade backup (UPG-1) is restored and A serves again.
 */
async function rb2(ctx) {
  const backup = ctx.state.preUpgradeBackup;
  if (!backup || !ctx.state.preUpgradeRevision) return notRun("UPG-1 did not record a pre-upgrade revision and backup", ["UPG-1"]);
  const criteria = [];
  const rollback = helm(ctx, ["rollback", ctx.release, String(ctx.state.preUpgradeRevision), "--timeout", "10m"]);
  criteria.push(criterion("helm rollback to N-1 accepted by Helm", rollback.status === 0, { to: ctx.state.preUpgradeRevision }));
  if (rollback.status !== 0) return verdict(criteria);
  const ready = waitRollout(ctx, 120);
  const logs = kubectl(ctx, ["logs", `deploy/${fullname(ctx)}`, "-c", "amc-studio", "--tail=200"], { quiet: true }).stdout
    + kubectl(ctx, ["logs", `deploy/${fullname(ctx)}`, "-c", "amc-studio", "--previous", "--tail=200"], { quiet: true }).stdout;
  const refusal = /ledger schema version \d+ is newer than this AMC[^\n]*/.exec(logs)?.[0] ?? null;
  criteria.push(criterion("N-1 refuses the newer schema with a clear error", !ready.ready && refusal !== null, { ready: ready.ready, refusal }));
  if (ready.ready || !refusal) return verdict(criteria);
  // Restore: stop Studio, restore into a fresh directory on the same volume, swap .amc, start again.
  const stopped = kubectl(ctx, ["scale", `deploy/${fullname(ctx)}`, "--replicas=0"]).status === 0
    && kubectl(ctx, ["wait", "--for=delete", "pod", "-l", `app.kubernetes.io/instance=${ctx.release}`, "--timeout=180s"]).status === 0;
  criteria.push(criterion("Studio stopped before opening the workspace for restore", stopped));
  if (!stopped) return verdict(criteria);
  const pod = `${ctx.release}-rb2-restore`;
  // Deliberately N-1: RB-2 is about N-1 restoring its own pre-upgrade backup (N would migrate the restored ledger again).
  const started = startToolPod(ctx, { name: pod, claim: fullname(ctx), stateClaim: `${fullname(ctx)}-state`, image: imageBase(ctx) });
  const restored = started ? restoreInPod(ctx, { pod, backup, target: "/data/amc/.p206-restore" }) : { status: 1, stderr: "tool pod did not start" };
  const warnings = started ? restoreWarnings(ctx, { pod, target: "/data/amc/.p206-restore" }) : { all: [], unexpected: [] };
  const candidate = restored.status === 0 ? ledgerSnapshot(ctx, { pod, container: "tool",
    db: "/data/amc/.p206-restore/.amc/evidence.sqlite" }) : null;
  const checked = candidate?.integrity === "ok" && candidate.linked && warnings.unexpected.length === 0
    && isPrefix(ctx.state.preUpgradeSnapshot, candidate);
  criteria.push(criterion("staged ledger contains the pre-upgrade history and passes integrity checks", checked, summary(candidate)));
  // Keep the migrated workspace for recovery. A retry must never overwrite either copy.
  const swapped = checked && kubectl(ctx, ["exec", pod, "--", "sh", "-c",
    "set -e; cd /data/amc; test ! -e .p206-migrated; test ! -L .p206-migrated; test -d .p206-restore/.amc; " +
    "mv .amc .p206-migrated; mv .p206-restore/.amc .amc || { mv .p206-migrated .amc; exit 1; }"]).status === 0;
  criteria.push(criterion("pre-upgrade backup restored", swapped, { exit: restored.status, warnings: warnings.all, message: restored.stderr.trim().split("\n").at(-1) }));
  // Only the original workspace path and state claim can reveal an earlier accepted end of the ledger.
  const admitted = swapped && checkRestoredHead(ctx, pod, backup.monitor);
  if (swapped) criteria.push(admitted);
  const detached = started && kubectl(ctx, ["delete", "pod", pod, "--wait=true"], { quiet: true }).status === 0;
  criteria.push(criterion("restore pod released the volume", detached));
  if (!admitted || !admitted.ok || !detached) return verdict(criteria);
  const restarted = kubectl(ctx, ["scale", `deploy/${fullname(ctx)}`, "--replicas=1"]).status === 0;
  criteria.push(criterion("Studio restarted with the checked workspace", restarted));
  if (!restarted) return verdict(criteria);
  const back = waitRollout(ctx);
  const snapshot = ledgerSnapshot(ctx);
  criteria.push(criterion("N-1 serves the restored workspace", back.ready, { readyMs: back.ms }));
  if (!back.ready) return verdict(criteria);
  criteria.push(criterion("PRAGMA integrity_check returns ok", snapshot?.integrity === "ok" && snapshot.linked, summary(snapshot)));
  criteria.push(criterion("restored chain starts with the pre-upgrade chain", isPrefix(ctx.state.preUpgradeSnapshot, snapshot)));
  const turn = await governedTurn(ctx);
  criteria.push(criterion("governed turn passes on the restored N-1", turn.ok, turn));
  return verdict(criteria);
}

function checkRestoredHead(ctx, pod, monitor) {
  const run = kubectl(ctx, ["exec", pod, "--", "sh", "-c",
    `cd /data/amc && AMC_EXPECTED_MONITOR_FINGERPRINT=${monitor} amc verify --json`], { quiet: true });
  let report;
  try { report = JSON.parse(run.stdout); } catch { /* No machine-readable report means no restart. */ }
  const anchor = report?.headAnchor;
  const ok = run.status === 0 && report?.ok === true && anchor?.checked === true && anchor.status === "matched";
  return criterion("restored ledger matches the original machine's recorded head before restart", ok, {
    exit: run.status, head: anchor?.status ?? "unknown", position: anchor?.position ?? null,
    ...(ok ? {} : { next: "Leave Studio stopped. Review both copies and the original state volume with the owner. See ROLLBACK.md." })
  });
}

// RB-* continue the UPG-1 release (N-1 upgraded to N), never the fresh-install release that INS-1 created with N.
export const checks = { "RB-1": (ctx) => rb1(upgradeCtx(ctx)), "RB-2": (ctx) => rb2(upgradeCtx(ctx)) };
