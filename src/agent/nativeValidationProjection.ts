import { z } from "zod";
import { evidenceWithOpenedMetadata, hasSealedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { compareFileObservation, expectedFileDigest } from "./fileObservation.js";
import { validateAcpCommittedTail } from "../acp/acpCommittedUpdates.js";
import type { EvidenceEvent } from "../types.js";
import { skippedForLayer, validationAggregate, validationCheckPending, type NativeValidationResult, type NativeValidationCheckResult } from "./nativeValidation.js";
import { nativeValidationCheckIdentitySchema as identity, nativeValidationCheckResultSchema as result } from "./nativeValidationResult.js";

const header = z.object({ kind: z.literal("native-validation"), version: z.literal(1),
  phase: z.enum(["requested", "check-start", "check-result", "finished"]), turn: z.number().int().min(1), configSha256: z.string().regex(/^[a-f0-9]{64}$/) });

function metaOf(row: EvidenceEvent): Record<string, unknown> | null {
  try { const meta: unknown = JSON.parse(row.meta_json); return meta !== null && typeof meta === "object" && !Array.isArray(meta) ? meta as Record<string, unknown> : null; }
  catch { return null; }
}

/** Verify the original bytes. An opened copy of an encrypted row is only for reading the check fields. */
export function projectNativeValidation(workspace: string, stored: readonly EvidenceEvent[]): NativeValidationResult {
  let rows: readonly EvidenceEvent[];
  try {
    const possible = stored.some(row => row.event_type === "audit" &&
      (hasSealedMetadata(row.meta_json) || metaOf(row)?.kind === "native-validation"));
    if (possible) validateAcpCommittedTail(workspace, stored[0]!.session_id, stored, 0, null);
    rows = stored.map(row => evidenceWithOpenedMetadata(workspace, row));
  } catch {
    return { status: "unavailable", turn: null, configSha256: null, checks: [] };
  }
  let turn: number | null = null;
  // HL-10: a goal run's check turns (native-goal-check rows) are not model turns, so they are left out here.
  const goalCheckTurns = new Set(rows.filter(row => row.event_type === "audit" && metaOf(row)?.kind === "native-goal-check").map(row => metaOf(row)?.turn));
  for (const row of rows) if (row.event_type === "turn/start") {
    const value = metaOf(row)?.turn;
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0 && !goalCheckTurns.has(value)) turn = value;
  }
  const empty: NativeValidationResult = { status: "not-requested", turn, configSha256: null, checks: [] };
  const relevant = rows.filter(row => row.event_type === "audit" && metaOf(row)?.kind === "native-validation" && metaOf(row)?.turn === turn);
  if (!relevant.length) return empty;
  let configSha256: string | null = null;
  let checks: NativeValidationCheckResult[] = [];
  const comparisons = new Map<string, string>();
  const unavailable = (): NativeValidationResult => ({ status: "unavailable", turn, configSha256,
    checks: checks.map(check => ({ ...check, status: "unavailable", reason: "validation-evidence-incomplete" })) });
  try {
    let requested = false, finished = false, round = 0, finishedAt = -1;
    const argumentsByCheck = new Map<string, string>();
    // A repair round, or verify-on-stop's one continuation (HP-04), opens the turn's next check run.
    const repairStarts = rows.filter(row => row.event_type === "audit" && ["native-validation-repair", "native-verify-on-stop"].includes(String(metaOf(row)?.kind))
      && metaOf(row)?.turn === turn && metaOf(row)?.phase === "round-start");
    for (const row of relevant) {
      const meta = metaOf(row)!;
      const parsed = header.parse(meta);
      const eventRound = meta.round === undefined ? 0 : z.number().int().min(0).max(8).parse(meta.round);
      if (parsed.phase === "requested" && finished && eventRound === round + 1) {
        const start = repairStarts.filter(row => metaOf(row)?.round === eventRound && metaOf(row)?.configSha256 === configSha256);
        if (validationAggregate(checks) !== "failed" || start.length !== 1 || checks.some(check => check.status === "unavailable" && !skippedForLayer(check))) return unavailable();
        const startAt = rows.indexOf(start[0]!);
        if (startAt <= finishedAt || startAt >= rows.indexOf(row)) return unavailable();
        const selected = z.array(identity).min(1).max(8).parse(meta.checks);
        if (JSON.stringify(selected) !== JSON.stringify(checks.map(({ id, title }) => ({ id, title })))) return unavailable();
        round = eventRound; requested = false; finished = false;
      }
      if (eventRound !== round || finished || (configSha256 !== null && configSha256 !== parsed.configSha256)) return unavailable();
      configSha256 = parsed.configSha256;
      if (parsed.phase === "requested") {
        if (requested) return unavailable();
        const selected = z.array(identity).min(1).max(8).parse(meta.checks);
        if (new Set(selected.map(check => check.id)).size !== selected.length) return unavailable();
        checks = selected.map(validationCheckPending); requested = true;
        continue;
      }
      if (!requested) return unavailable();
      if (parsed.phase === "finished") {
        const reported = z.array(result).min(1).max(8).parse(meta.checks);
        if (reported.length !== checks.length) return unavailable();
        for (let index = 0; index < checks.length; index++) {
          const actual = checks[index]!, claimed = reported[index]!;
          if (actual.id !== claimed.id || actual.title !== claimed.title) return unavailable();
          if (actual.status === "pending") {
            // A closer may explain why selected work never produced a result; it cannot invent one.
            if (claimed.status !== "unavailable" || claimed.exitCode !== null || claimed.outputEventId !== null || claimed.reason === null
              || claimed.callId !== actual.callId || claimed.timedOut) return unavailable();
          } else if (JSON.stringify(actual) !== JSON.stringify(claimed)) return unavailable();
        }
        checks = reported;
        if (meta.status !== validationAggregate(checks)) return unavailable();
        finished = true;
        finishedAt = rows.indexOf(row);
        continue;
      }
      const index = checks.findIndex(check => check.id === meta.checkId);
      if (index < 0) return unavailable();
      const check = checks[index]!;
      if (check.status !== "pending" || typeof meta.callId !== "string" || !meta.callId) return unavailable();
      if (parsed.phase === "check-start") {
        if (check.callId !== null || typeof meta.argumentsSha256 !== "string" || !/^[a-f0-9]{64}$/.test(meta.argumentsSha256)) return unavailable();
        const expected = expectedFileDigest(meta);
        if (expected) {
          comparisons.set(meta.callId, expected);
        } else if (meta.toolName !== "bash" || meta.expectedSha256 !== undefined) return unavailable();
        const priorArguments = argumentsByCheck.get(check.id);
        if (priorArguments !== undefined && priorArguments !== meta.argumentsSha256) return unavailable();
        argumentsByCheck.set(check.id, meta.argumentsSha256);
        checks[index] = { ...check, callId: meta.callId };
      } else {
        if (check.callId !== meta.callId) return unavailable();
        const expected = comparisons.get(meta.callId);
        if (expected && (meta.status === "passed" || meta.status === "failed")) {
          if (compareFileObservation(expected, meta.observedSha256) !== meta.status) return unavailable();
        } else if (!expected && meta.observedSha256 !== undefined) return unavailable();
        const next = result.parse({ id: check.id, title: check.title, status: meta.status, callId: meta.callId,
          exitCode: meta.exitCode, timedOut: meta.timedOut, reason: meta.reason, outputEventId: row.id });
        if (next.status === "pending" || (next.status === "passed" && (next.exitCode !== 0 || next.timedOut || next.reason !== null || meta.toolOutcome !== "OK"))
          || (next.status === "failed" && (next.exitCode === null || next.exitCode === 0 || next.timedOut || next.reason !== "nonzero-exit" || !["OK", "ERROR"].includes(String(meta.toolOutcome))))) return unavailable();
        checks[index] = next;
      }
    }
    if (!finished && rows.some(row => row.event_type === "turn/end" && metaOf(row)?.turn === turn)) return unavailable();
    return { status: finished ? validationAggregate(checks) : "pending", turn, configSha256, checks };
  } catch { return unavailable(); }
}
