import { mean } from "../experiments/stats.js";
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { measuredEvidence } from "../diagnostic/evidenceReadiness.js";
import { getAgentPaths } from "../fleet/paths.js";
import { openedMetadataJson } from "../ledger/encryption/ledgerCipher.js";
import { openLedger } from "../ledger/ledger.js";
import type { EvidenceEvent, EvidenceEventType, TrustTier } from "../types.js";
import { pathExists, readUtf8 } from "../utils/fs.js";
import {
  detectEvidenceStreamAnomalies,
  type ObservabilityAnomaly
} from "./anomalyDetector.js";

interface RunReportQuestionScore {
  finalLevel: number | null;
  evidenceEventIds: string[];
}

interface RunReportLike {
  runId: string;
  ts: number;
  integrityIndex: number | null;
  trustLabel: string;
  questionScores: RunReportQuestionScore[];
}

interface EvidenceTimelineRow {
  row_id: number;
  id: string;
  ts: number;
  event_type: EvidenceEventType;
  meta_json: string;
}

export interface TimelineScorePoint {
  ts: number;
  runId: string;
  /** The average question level, 0 to 5. Null when the run accepted no evidence or its report holds no level: that run was not measured. */
  score: number | null;
  scorePercent: number | null;
  /** The change since the last measured run. Null for the first one, and for a run that was not measured. */
  deltaPercent: number | null;
  /** Null when the run accepted no evidence or its report holds no integrity index. */
  integrityIndex: number | null;
  trustLabel: string;
  linkedEvidenceEventIds: string[];
}

export interface TimelineEvidencePoint {
  ts: number;
  eventId: string;
  eventType: EvidenceEventType;
  trustTier: TrustTier;
  severity: string;
  questionId: string | null;
  dimension: string | null;
}

export interface TimelineEvent {
  ts: number;
  kind: "score_change" | "evidence_event";
  scorePercent?: number | null;
  deltaPercent?: number | null;
  runId?: string;
  integrityIndex?: number | null;
  trustLabel?: string;
  eventId?: string;
  eventType?: EvidenceEventType;
  trustTier?: TrustTier;
  severity?: string;
  questionId?: string | null;
  dimension?: string | null;
}

export interface AgentTimelineData {
  complete: boolean;
  agentId: string;
  generatedTs: number;
  scoreSeries: TimelineScorePoint[];
  evidenceSeries: TimelineEvidencePoint[];
  timeline: TimelineEvent[];
  anomalies: ObservabilityAnomaly[];
  summary: {
    runCount: number;
    evidenceCount: number;
    startTs: number | null;
    endTs: number | null;
  };
}

export interface BuildAgentTimelineOptions {
  workspace: string;
  agentId: string;
  maxRuns?: number;
  maxEvidenceEvents?: number;
}

function parseMeta(metaJson: string): Record<string, unknown> {
  try {
    return JSON.parse(metaJson) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function getString(meta: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = meta[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
}

function normalizeTrustTier(meta: Record<string, unknown>, eventType: EvidenceEventType): TrustTier {
  const trustTier = meta.trustTier;
  if (
    trustTier === "OBSERVED" ||
    trustTier === "OBSERVED_HARDENED" ||
    trustTier === "ATTESTED" ||
    trustTier === "SELF_REPORTED"
  ) {
    return trustTier;
  }
  return eventType === "review" ? "SELF_REPORTED" : "OBSERVED";
}

function normalizeSeverity(meta: Record<string, unknown>, eventType: EvidenceEventType): string {
  const severity = getString(meta, ["severity"]);
  if (severity) return severity.toUpperCase();
  if (eventType === "stderr" || eventType === "agent_stderr") return "HIGH";
  return "INFO";
}

function normalizeAgent(meta: Record<string, unknown>): string | null {
  return getString(meta, ["agentId", "agent_id"]);
}

function average(values: number[]): number {
  return mean(values);
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function dedupeStrings(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

function parseRunReport(value: unknown, fallbackRunId: string): RunReportLike | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  const runId = typeof obj.runId === "string" && obj.runId.length > 0 ? obj.runId : fallbackRunId;
  const ts = finiteOrNull(obj.ts);
  if (ts === null) return null;
  const trustLabel = typeof obj.trustLabel === "string" ? obj.trustLabel : "UNKNOWN";
  // A run that accepted no evidence saves level 0 for every question and integrity 0. Neither is a result.
  const evidenceCoverage = finiteOrNull(obj.evidenceCoverage) ?? undefined;
  const { integrityIndex } = measuredEvidence({ evidenceCoverage, integrityIndex: finiteOrNull(obj.integrityIndex) ?? undefined });
  const measured = evidenceCoverage === undefined || evidenceCoverage > 0;
  const rawQuestionScores = Array.isArray(obj.questionScores) ? obj.questionScores : [];
  const questionScores: RunReportQuestionScore[] = [];

  for (const raw of rawQuestionScores) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const evidenceEventIds = Array.isArray(row.evidenceEventIds)
      ? row.evidenceEventIds
        .filter((item): item is string => typeof item === "string" && item.length > 0)
      : [];
    questionScores.push({
      finalLevel: measured ? finiteOrNull(row.finalLevel) : null,
      evidenceEventIds
    });
  }

  return {
    runId,
    ts,
    integrityIndex,
    trustLabel,
    questionScores
  };
}

function readRunsForAgent(workspace: string, agentId: string, maxRuns: number): RunReportLike[] {
  const paths = getAgentPaths(workspace, agentId);
  if (!pathExists(paths.runsDir)) {
    return [];
  }
  const files = readdirSync(paths.runsDir)
    .filter((file) => file.endsWith(".json"))
    .sort((a, b) => a.localeCompare(b));

  const parsed: RunReportLike[] = [];
  for (const file of files) {
    const full = join(paths.runsDir, file);
    const json = readUtf8(full);
    try {
      const value = JSON.parse(json) as unknown;
      const run = parseRunReport(value, basename(file, ".json"));
      if (run) {
        parsed.push(run);
      }
    } catch {
      // ignore malformed run files
    }
  }

  parsed.sort((a, b) => a.ts - b.ts);
  if (parsed.length > maxRuns) {
    return parsed.slice(parsed.length - maxRuns);
  }
  return parsed;
}

function readEvidenceForAgent(
  workspace: string,
  agentId: string,
  maxEvidenceEvents: number
): { evidenceSeries: TimelineEvidencePoint[]; complete: boolean } {
  const ledger = openLedger(workspace, { readonly: true });
  const evidenceSeries: TimelineEvidencePoint[] = [];
  const normalizedAgent = agentId.trim().toLowerCase();
  let complete = true;
  try {
    const deadline = performance.now() + 100;
    const rows = ledger.db.prepare(`SELECT rowid as row_id, id, ts, event_type, meta_json
      FROM evidence_events ORDER BY ts DESC, rowid DESC`).iterate();
    for (const raw of rows) {
      if (performance.now() >= deadline) { complete = false; break; }
      const row = raw as EvidenceTimelineRow;
      let meta: Record<string, unknown>;
      try { meta = parseMeta(openedMetadataJson(workspace, row, true)); }
      catch { complete = false; continue; }
      const agent = normalizeAgent(meta)?.toLowerCase() ?? "unknown";
      if (agent !== normalizedAgent && !(normalizedAgent === "default" && agent === "unknown")) continue;
      if (evidenceSeries.length >= maxEvidenceEvents) { complete = false; break; }
      evidenceSeries.push({ ts: row.ts, eventId: row.id, eventType: row.event_type,
        trustTier: normalizeTrustTier(meta, row.event_type), severity: normalizeSeverity(meta, row.event_type),
        questionId: getString(meta, ["questionId", "question_id"]), dimension: getString(meta, ["dimension", "dimensionId", "dimension_id"]) });
    }
    return { evidenceSeries: evidenceSeries.reverse(), complete };
  } finally { ledger.close(); }
}

function buildScoreSeries(runs: RunReportLike[], evidenceLookup: Set<string>): TimelineScorePoint[] {
  const out: TimelineScorePoint[] = [];
  let previousPercent: number | null = null;
  for (const run of runs) {
    const levels = run.questionScores.flatMap((score) => score.finalLevel ?? []);
    const avgLevel = levels.length === 0 ? null : average(levels);
    const scorePercent = avgLevel === null ? null : Number((avgLevel * 20).toFixed(2));
    const evidenceIds = dedupeStrings(
      run.questionScores.flatMap((score) => score.evidenceEventIds)
    ).filter((eventId) => evidenceLookup.has(eventId));
    out.push({
      ts: run.ts,
      runId: run.runId,
      score: avgLevel === null ? null : Number(avgLevel.toFixed(4)),
      scorePercent,
      deltaPercent: scorePercent === null || previousPercent === null ? null : Number((scorePercent - previousPercent).toFixed(2)),
      integrityIndex: run.integrityIndex === null ? null : Number(run.integrityIndex.toFixed(4)),
      trustLabel: run.trustLabel,
      linkedEvidenceEventIds: evidenceIds
    });
    previousPercent = scorePercent ?? previousPercent;
  }
  return out;
}

function mergeTimeline(scoreSeries: TimelineScorePoint[], evidenceSeries: TimelineEvidencePoint[]): TimelineEvent[] {
  const events: TimelineEvent[] = [
    ...scoreSeries.map((point) => ({
      ts: point.ts,
      kind: "score_change" as const,
      scorePercent: point.scorePercent,
      deltaPercent: point.deltaPercent,
      runId: point.runId,
      integrityIndex: point.integrityIndex,
      trustLabel: point.trustLabel
    })),
    ...evidenceSeries.map((event) => ({
      ts: event.ts,
      kind: "evidence_event" as const,
      eventId: event.eventId,
      eventType: event.eventType,
      trustTier: event.trustTier,
      severity: event.severity,
      questionId: event.questionId,
      dimension: event.dimension
    }))
  ];

  return events.sort((a, b) => a.ts - b.ts);
}

export function buildAgentTimelineData(options: BuildAgentTimelineOptions): AgentTimelineData {
  const maxRuns = options.maxRuns ?? 200;
  const maxEvidenceEvents = options.maxEvidenceEvents ?? 1000;
  const runs = readRunsForAgent(options.workspace, options.agentId, maxRuns);
  const { evidenceSeries, complete } = readEvidenceForAgent(options.workspace, options.agentId, maxEvidenceEvents);
  const evidenceLookup = new Set(evidenceSeries.map((row) => row.eventId));
  const scoreSeries = buildScoreSeries(runs, evidenceLookup);
  const timeline = mergeTimeline(scoreSeries, evidenceSeries);

  const anomalies = detectEvidenceStreamAnomalies({
    evidencePoints: evidenceSeries.map((event) => ({
      ts: event.ts,
      eventId: event.eventId,
      eventType: event.eventType,
      trustTier: event.trustTier
    })),
    // A run without a score says nothing about how steady the score is.
    scorePoints: scoreSeries.flatMap((point) => point.scorePercent === null ? [] : [{
      ts: point.ts,
      score: point.scorePercent,
      runId: point.runId
    }])
  });

  const startTs = timeline.length > 0 ? timeline[0]!.ts : null;
  const endTs = timeline.length > 0 ? timeline[timeline.length - 1]!.ts : null;
  return {
    agentId: options.agentId,
    generatedTs: Date.now(),
    complete,
    scoreSeries,
    evidenceSeries,
    timeline,
    anomalies,
    summary: {
      runCount: scoreSeries.length,
      evidenceCount: evidenceSeries.length,
      startTs,
      endTs
    }
  };
}

export function evidenceEventToSignalPoint(event: EvidenceEvent): {
  ts: number;
  eventId: string;
  eventType: EvidenceEventType;
  trustTier: TrustTier;
} {
  const meta = parseMeta(event.meta_json);
  return {
    ts: event.ts,
    eventId: event.id,
    eventType: event.event_type,
    trustTier: normalizeTrustTier(meta, event.event_type)
  };
}
