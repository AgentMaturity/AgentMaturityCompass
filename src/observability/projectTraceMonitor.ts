import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { signArtifactBytesAsync, verifyArtifactBytesSignature, type ArtifactSignature } from "../lifecycle/artifactSignature.js";
import { ensureContainedDir, listContainedDir, readContained, writeContained } from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import type { ProjectionScope } from "../watch/traceProjection.js";
import { loadProjectMetric, loadProjectMonitor, projectMetricDirectory, sampleProjectMetric, type ProjectMetricSample } from "./projectTraceMetrics.js";

interface MonitorRecord {
  schema: "amc.project-trace-monitor-result/v1"; monitorId: string; metricId: string; sequence: number; previous: string | null;
  state: "normal" | "open"; transition: "breach" | "recovery" | null; streak: number;
  window: ProjectMetricSample;
}
const limit = 1024;
const ordinal = (n: number) => String(n).padStart(4, "0") + ".json";

/** The monitor's signed local sink. Verify the stored chain before deriving state from it. */
export function projectMonitorHistory(workspace: string, scope: ProjectionScope, monitorId: string): MonitorRecord[] {
  const spec = loadProjectMonitor(workspace, scope, monitorId);
  const dir = projectMetricDirectory(workspace, scope) + "/history/" + monitorId;
  const names = listContainedDir(workspace, dir).filter(file => !file.startsWith(".")).sort();
  if (names.length > limit) throw new Error("Monitor history bound exceeded.");
  const records: MonitorRecord[] = [];
  let previous: string | null = null;
  for (const [i, name] of names.entries()) {
    if (name !== ordinal(i)) throw new Error("Monitor history sequence is incomplete.");
    const file = parseCanonicalJson(readContained(workspace, dir + "/" + name, 384 * 1024)) as { record: MonitorRecord; signature: ArtifactSignature };
    const bytes = Buffer.from(canonicalize(file.record));
    if (!verifyArtifactBytesSignature({workspace, bytes, artifactKind: "observability-lane", signature: file.signature})
        || file.record.schema !== "amc.project-trace-monitor-result/v1" || file.record.previous !== previous || file.record.sequence !== i
        || file.record.monitorId !== monitorId || file.record.metricId !== spec.metricId) throw new Error("Monitor local history failed verification.");
    previous = sha256Hex(bytes);
    records.push(file.record);
  }
  return records;
}

export async function checkProjectMonitor(workspace: string, scope: ProjectionScope, monitorId: string, endMs: number) {
  const spec = loadProjectMonitor(workspace, scope, monitorId);
  const metric = loadProjectMetric(workspace, scope, spec.metricId);
  if (!Number.isSafeInteger(endMs) || endMs < metric.windowMs || endMs > Date.now() - spec.delayMs) throw new Error("Monitor window is invalid or still inside its reporting delay.");
  const dir = projectMetricDirectory(workspace, scope) + "/history/" + monitorId;
  const root = ensureContainedDir(workspace, dir);
  return withControlFileLockAsync({root, name: "append", operation: async () => {
    const records = projectMonitorHistory(workspace, scope, monitorId);
    const existing = records.find(r => r.window.endMs === endMs);
    if (existing) return { recorded: false, record: existing };
    if (records.length >= limit) throw new Error("Monitor has reached its bounded history capacity.");
    const prior = records.at(-1);
    if (prior && endMs - metric.windowMs < prior.window.endMs) throw new Error("Monitor windows must advance without overlap.");
    const sample = sampleProjectMetric(workspace, metric, endMs);
    let state: MonitorRecord["state"] = prior?.state ?? "normal";
    let streak = 0;
    let transition: MonitorRecord["transition"] = null;
    if (sample.overall.value !== null) {
      const breached = spec.direction === "above" ? sample.overall.value > spec.threshold : sample.overall.value < spec.threshold;
      if (breached === (state === "normal")) {
        streak = (prior?.window.endMs === sample.startMs ? prior.streak : 0) + 1;
        if (streak >= (breached ? spec.breachWindows : spec.recoveryWindows)) {
          state = breached ? "open" : "normal";
          transition = breached ? "breach" : "recovery";
          streak = 0;
        }
      }
    }
    const record: MonitorRecord = { schema: "amc.project-trace-monitor-result/v1", sequence: records.length, metricId: spec.metricId,
      monitorId, previous: prior ? sha256Hex(canonicalize(prior)) : null, state, transition, streak, window: sample };
    const bytes = Buffer.from(canonicalize(record));
    const signature = await signArtifactBytesAsync({ workspace, bytes, artifactKind: "observability-lane" });
    writeContained(workspace, dir + "/" + ordinal(record.sequence), canonicalize({record, signature}), 0o600);
    return { recorded: true, record };
  }});
}
