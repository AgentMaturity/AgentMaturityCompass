import type { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { BehavioralProfiler } from "./behavioralProfiler.js";
import { minimumSamples, ProfileError, type profileHistory, sampleLimit, thresholds, windowMs } from "./profileInput.js";

export type ProfileHistory = z.infer<typeof profileHistory>;

/** Report only the bounded, current sample window. A server signature attests
 * receipt. The caller supplies the observations and can influence the result. */
export function describeWindow(agentId: string, value: ProfileHistory | null, historyHash: string | null, now: number) {
  if (value && value.updatedAt > now) throw new ProfileError(409, "The saved sample time is in the future. Check the workspace clock.");
  const cutoff = now - windowMs;
  const rows = value?.samples.filter(row => row.timestamp >= cutoff) ?? [];
  const sensitivity = value?.sensitivity ?? "medium";
  const profiler = new BehavioralProfiler({ anomalyThresholdSigma: thresholds[sensitivity], windowSizeMs: windowMs,
    minEventsForProfile: minimumSamples, enablePushAlerts: false });
  const anomalies = rows.flatMap(({ sequence, ...event }) =>
    profiler.ingest({ ...event, agentId }).map(alert => ({
      ...alert,
      // Repeated reads must identify the same alert for the same sample.
      id: sha256Hex(JSON.stringify([agentId, sequence, event.timestamp, alert.anomalyType, alert.observedValue])),
      deviationFactor: Number.isFinite(alert.deviationFactor) ? alert.deviationFactor : null
    }))
  ).reverse();
  const raw = profiler.getProfile(agentId);
  const profile = raw ? { ...raw,
    toolUsageDistribution: Object.fromEntries(raw.toolUsageDistribution),
    toolSequenceFrequency: Object.fromEntries(raw.toolSequenceFrequency),
    decisionDistribution: Object.fromEntries(raw.decisionDistribution)
  } : null;
  const state = profile ? "ready" : rows.length ? "collecting" : value?.accepted ? "expired" : "empty";
  const truncated = value?.truncatedAt != null && value.truncatedAt >= cutoff;
  const message = {
    ready: "A summary is available. Check the sample coverage and any alerts. Silence cannot establish safe behavior.",
    collecting: "Insufficient data. Send at least 50 samples within one hour for a summary.",
    expired: "The last samples are more than an hour old. Send fresh observations.",
    empty: "No samples yet. Send observations to start the comparison."
  }[state];
  return { agentId, provenance: "self_reported" as const, historyHash, sensitivity, state, sampleCount: rows.length,
    latencySamples: rows.filter(row => row.latencyMs !== undefined).length, minimumSamples, sampleLimit, windowMs, truncated,
    lastSampleAt: value?.samples.at(-1)?.timestamp ?? null, profile, anomalies, anomaliesDetected: anomalies.length, message };
}
