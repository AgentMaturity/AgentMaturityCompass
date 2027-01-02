import { readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { writeFileAtomic } from "../../utils/fs.js";
import { incCounter, setGauge } from "./metricsRegistry.js";

type Sample = { ts: number; ok: boolean };
type Kind = "verify" | "backup";
const recent = new Map<string, Sample>();
function keyFor(workspace: string, kind: Kind): string {
  let path = resolve(workspace);
  try { path = realpathSync(path); } catch { /* the workspace may have disappeared */ }
  return createHash("sha256").update(path).digest("hex") + "-" + kind + ".json";
}

// Optional host-local handoff from short-lived CLI jobs. This is telemetry, never a trust input.
export function recordRecoverySample(workspace: string, kind: Kind, ok: boolean, ts = Date.now()): void {
  try {
    const key = keyFor(workspace, kind);
    const sample = { ts, ok };
    const root = process.env.AMC_METRICS_STATE_DIR;
    if (recent.size >= 128 && !recent.has(key)) recent.delete(recent.keys().next().value!);
    recent.set(key, sample);
    if (root) writeFileAtomic(join(root, key), JSON.stringify(sample), 0o600);
  } catch { /* a failed metrics write must not change a verifier verdict */ }
}

function latest(workspace: string, kind: Kind, now: number): Sample | undefined {
  const key = keyFor(workspace, kind);
  const root = process.env.AMC_METRICS_STATE_DIR;
  let value = recent.get(key);
  if (root) {
    try {
      const disk = JSON.parse(readFileSync(join(root, key), "utf8"));
      if (typeof disk?.ok === "boolean" && Number.isSafeInteger(disk.ts) && disk.ts > 0 && disk.ts <= now
        && (!value || disk.ts >= value.ts)) value = disk;
    } catch { /* missing telemetry stays unknown */ }
  }
  return value;
}

export function reportRecoveryMetrics(workspace: string, open: number, now: number): void {
  const check = latest(workspace, "verify", now);
  const backup = latest(workspace, "backup", now);
  setGauge("amc_last_verification_success", "Last ledger verification, 1 passed, 0 failed, -1 unknown", {}, check ? Number(check.ok) : -1);
  setGauge("amc_last_verification_timestamp_seconds", "Unix time of last verification, 0 if unknown", {}, Math.floor((check?.ts ?? 0) / 1000));
  setGauge("amc_last_good_backup_age_seconds", "Age since creation of a verified backup, -1 if unknown", {},
    backup?.ok && backup.ts <= now ? Math.floor((now - backup.ts) / 1000) : -1);
  setGauge("amc_open_outcome_unknown", "Open actions with unknown outcome, -1 if unreadable", {}, open);
  incCounter("amc_key_provider_errors_total", "Key provider request errors", {}, 0);
  for (const kind of ["login_lockout", "privileged_refusal", "kill_switch_change", "detector_failure"]) {
    incCounter("amc_security_events_total", "Security events observed in this process", { kind }, 0);
  }
}
