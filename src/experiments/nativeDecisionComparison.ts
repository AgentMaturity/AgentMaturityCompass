import { basename, dirname, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { z } from "zod";
import { readContained } from "../utils/containedFs.js";
import {
  canonicalize,
  assertNoDuplicateJsonKeys,
  parseCanonicalJson,
} from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import {
  verifyDecisionPacket,
  decisionPayloadSchema,
} from "./verifyDecisionPacket.js";
import {
  mean,
  nearestRank,
  pairedBootstrapCI,
  deterministicSeed,
} from "./stats.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().min(1).max(256);
const number = z.number().finite().nonnegative();
const threshold = z.number().finite().min(0).max(100);
const evidence = z.object({
  trialId: id,
  configDigest: digest,
  caseSha256: digest,
  eventIds: z.array(id).max(8192),
});
const status = z.enum(["passed", "failed", "unavailable"]);
const caseResult = z.object({
  caseId: id,
  baselineStatus: status,
  candidateStatus: status,
  paired: z.boolean(),
  baselineValuePoints: threshold.nullable(),
  candidateValuePoints: threshold.nullable(),
  baselineExecution: evidence.nullable(),
  candidateExecution: evidence.nullable(),
});
const side = z.enum(["baseline", "candidate"]);
const execution = z.object({
  side,
  caseId: id,
  trialId: id,
  outcome: z.enum(["completed", "unavailable"]),
  reason: z.string().nullable(),
  durationMs: number.int().safe(),
  resources: z
    .object({
      receiptState: z.enum(["recorded", "unavailable", "invalid"]),
      costComplete: z.boolean(),
      reportedCostUsd: number.nullable(),
      sessions: z.array(
        z.object({
          sessionId: id.nullable(),
          cost: z
            .object({ estimatedSubtotalUsd: number.nullable() })
            .nullable(),
        })
      ),
    })
    .optional(),
});
const identity = z.object({ agentId: id, trialId: id, configDigest: digest });
const reportSchema = z.object({
  schemaVersion: z.literal(2),
  methodVersion: id,
  agentId: id,
  experimentId: id,
  runId: id,
  casebookId: id,
  casebookSha256: digest,
  mode: z.enum(["supervise", "sandbox"]),
  pairing: z.literal("paired-cases"),
  valueUnit: z.literal("points"),
  costUnit: z.literal("tokens"),
  candidateConfigDigest: digest,
  baseline: identity,
  candidate: identity,
  execution: z.object({
    method: z.literal("native-trials/1"),
    evaluatedSplit: z.literal("validation"),
    partitionDigest: digest,
    executor: z.object({ identity: id }),
    judge: z.object({ identity: id }),
    limits: z.object({
      maxExecutions: number,
      trialTimeoutMs: number,
      concurrency: number,
    }),
    caseIds: z.array(id).min(1).max(1000),
    executions: z.array(execution).max(2000),
  }),
  cases: z.array(caseResult).max(10_000),
  counts: z.object({ pairedCases: number.int() }),
});
const packetRef = z.strictObject({
  file: z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,120}\.json$/),
  sha256: digest,
});
const manifestSchema = z.strictObject({
  schema: z.literal("amc.native-comparison/v1"),
  baselineConfigDigest: digest,
  casebookSha256: digest,
  partitionDigest: digest,
  caseIds: z.array(id).min(1).max(1000),
  arms: z
    .array(
      z.strictObject({
        candidateConfigDigest: digest,
        attempts: z.array(packetRef.nullable()).min(1).max(64),
      })
    )
    .min(1)
    .max(16),
});
type Report = z.infer<typeof reportSchema>;
type Side = z.infer<typeof side>;
type Plan = z.infer<typeof manifestSchema>;
type Ref = z.infer<typeof packetRef>;

function distinct(values: string[], what: string) {
  if (new Set(values).size !== values.length)
    throw new Error("Duplicate " + what + " in experiment comparison.");
}
function sideResult(
  report: Report,
  arm: Side,
  kase: z.infer<typeof caseResult> | undefined,
  row: z.infer<typeof execution> | undefined,
  admitted: boolean
) {
  const proof =
    kase?.[arm === "baseline" ? "baselineExecution" : "candidateExecution"];
  if (
    (row && row.trialId !== report[arm].trialId) ||
    (proof &&
      (proof.trialId !== report[arm].trialId ||
        proof.configDigest !== report[arm].configDigest))
  )
    throw new Error(
      "Case provenance differs from its native trial or configuration."
    );
  const resolved =
    admitted && row?.outcome === "completed" && !!proof?.eventIds.length;
  const resources =
    row?.resources?.receiptState === "recorded" ? row.resources : null;
  const estimates =
    resources?.sessions.flatMap((s) =>
      s.cost?.estimatedSubtotalUsd == null ? [] : [s.cost.estimatedSubtotalUsd]
    ) ?? [];
  return {
    status: resolved
      ? kase![arm === "baseline" ? "baselineStatus" : "candidateStatus"]
      : ("unavailable" as const),
    valuePoints: resolved
      ? kase![
          arm === "baseline" ? "baselineValuePoints" : "candidateValuePoints"
        ]
      : null,
    execution: row?.outcome ?? "missing",
    reason: row?.reason ?? null,
    durationMs: row?.durationMs ?? null,
    reportedUsd: resources?.costComplete ? resources.reportedCostUsd : null,
    estimatedSubtotalUsd: estimates.length
      ? estimates.reduce((a, b) => a + b, 0)
      : null,
    caseSha256: proof?.caseSha256 ?? null,
    eventIds: proof?.eventIds ?? [],
    nativeSessionIds:
      resources?.sessions.flatMap((s) => (s.sessionId ? [s.sessionId] : [])) ??
      [],
  };
}

function attemptEvidence(
  plan: Plan,
  arm: string,
  ref: Ref,
  raw: unknown,
  key: string,
  reportKey: string
) {
  const verified = verifyDecisionPacket(raw, key, reportKey);
  if (verified.sha256 !== ref.sha256)
    throw new Error("Decision packet differs from its declared digest.");
  const payload = decisionPayloadSchema.parse(
    (raw as { payload: unknown }).payload
  );
  const r = reportSchema.parse(payload.report),
    e = r.execution;
  if (
    r.baseline.configDigest !== plan.baselineConfigDigest ||
    r.candidate.configDigest !== arm ||
    r.candidateConfigDigest !== arm ||
    payload.candidateConfigDigest !== arm ||
    r.casebookSha256 !== plan.casebookSha256 ||
    e.partitionDigest !== plan.partitionDigest ||
    canonicalize([...e.caseIds].sort()) !==
      canonicalize([...plan.caseIds].sort()) ||
    r.baseline.trialId === r.candidate.trialId ||
    r.agentId !== r.baseline.agentId ||
    r.agentId !== r.candidate.agentId
  )
    throw new Error(
      "Comparison has incompatible baseline, candidate, agent, inputs or holdout."
    );
  distinct(
    r.cases.map((c) => c.caseId),
    "case result"
  );
  distinct(
    e.executions.map((x) => x.side + ":" + x.caseId),
    "case execution"
  );
  const heldOut = new Set(plan.caseIds);
  if (
    e.executions.some((x) => !heldOut.has(x.caseId)) ||
    r.cases.some((c) => !heldOut.has(c.caseId) && c.paired)
  )
    throw new Error(
      "Gate includes case evidence outside the declared held-out split."
    );
  const byCase = new Map(r.cases.map((x) => [x.caseId, x]));
  const byExecution = new Map(
    e.executions.map((x) => [x.side + ":" + x.caseId, x])
  );
  const cases = plan.caseIds.map((caseId) => {
    const kase = byCase.get(caseId);
    const baseline = sideResult(
      r,
      "baseline",
      kase,
      byExecution.get("baseline:" + caseId),
      !payload.admission.length
    );
    const candidate = sideResult(
      r,
      "candidate",
      kase,
      byExecution.get("candidate:" + caseId),
      !payload.admission.length
    );
    if (
      baseline.caseSha256 &&
      candidate.caseSha256 &&
      baseline.caseSha256 !== candidate.caseSha256
    )
      throw new Error("Compared case inputs differ.");
    return { caseId, baseline, candidate, gatePaired: kase?.paired === true };
  });
  if (cases.filter((c) => c.gatePaired).length !== r.counts.pairedCases)
    throw new Error("Published gate denominator differs from case rows.");
  return {
    scope: {
      agentId: r.agentId,
      experimentId: r.experimentId,
      casebookId: r.casebookId,
      methodVersion: r.methodVersion,
      mode: r.mode,
      executor: e.executor.identity,
      judge: e.judge.identity,
      limits: e.limits,
      policySha256: sha256Hex(canonicalize(payload.policy)),
    },
    packetSha256: verified.sha256,
    reportSha256: verified.reportJsonSha256,
    runId: r.runId,
    baselineTrialId: r.baseline.trialId,
    candidateTrialId: r.candidate.trialId,
    gate: {
      status: verified.status,
      decision: verified.decision,
      reasons: verified.reasons,
      pairedCases: r.counts.pairedCases,
    },
    cases,
  };
}

type Attempt = ReturnType<typeof attemptEvidence> | null;
function summarize(plan: Plan, arm: string, attempts: Attempt[]) {
  const rows = attempts.flatMap((a) => a?.cases ?? []);
  const candidate = rows.map((r) => r.candidate);
  const known = candidate.filter((r) => r.status !== "unavailable"),
    passed = known.filter((r) => r.status === "passed").length;
  const durations = candidate.flatMap((r) =>
    r.durationMs === null ? [] : [r.durationMs]
  );
  const reported = candidate.flatMap((r) =>
      r.reportedUsd === null ? [] : [r.reportedUsd]
    ),
    estimates = candidate.flatMap((r) =>
      r.estimatedSubtotalUsd === null ? [] : [r.estimatedSubtotalUsd]
    );
  const paired = rows.filter(
    (r) =>
      r.baseline.status !== "unavailable" &&
      r.candidate.status !== "unavailable"
  );
  const byCase = new Map<string, { a: number; b: number }[]>();
  for (const r of paired) {
    if (r.baseline.valuePoints === null || r.candidate.valuePoints === null)
      continue;
    const entries = byCase.get(r.caseId) ?? [];
    entries.push({ a: r.baseline.valuePoints, b: r.candidate.valuePoints });
    byCase.set(r.caseId, entries);
  }
  const repeatedLabels = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.candidate.status === "unavailable") continue;
    const labels = repeatedLabels.get(row.caseId) ?? new Set<string>();
    labels.add(row.candidate.status);
    repeatedLabels.set(row.caseId, labels);
  }
  const disagreeingCaseIds = [...repeatedLabels]
    .filter(([, labels]) => labels.size > 1)
    .map(([caseId]) => caseId);
  const pairs = [...byCase.values()].map(
    (v) => [mean(v.map((r) => r.a)), mean(v.map((r) => r.b))] as const
  );
  const expected = plan.caseIds.length * attempts.length;
  return {
    candidateConfigDigest: arm,
    expectedAttempts: attempts.length,
    verifiedAttempts: attempts.filter(Boolean).length,
    expectedCaseAttempts: expected,
    passed,
    failed: known.length - passed,
    unavailable: expected - known.length,
    gatePaired: rows.filter((r) => r.gatePaired).length,
    determinatePairs: paired.length,
    unpaired: expected - paired.length,
    disagreeingCaseIds,
    measuredSuccessRate: known.length ? passed / known.length : null,
    durationMs: {
      measured: durations.length,
      unknown: expected - durations.length,
      p50: durations.length ? nearestRank(durations, 0.5) : null,
      p95: durations.length ? nearestRank(durations, 0.95) : null,
    },
    costUsd: {
      reportedCases: reported.length,
      reportedSubtotal: reported.length
        ? reported.reduce((a, b) => a + b, 0)
        : null,
      unknownCases: expected - reported.length,
      estimatedCases: estimates.length,
      estimatedSubtotal: estimates.length
        ? estimates.reduce((a, b) => a + b, 0)
        : null,
      reportedPerSuccess:
        reported.length === expected && known.length === expected && passed
          ? reported.reduce((a, b) => a + b, 0) / passed
          : null,
    },
    valuePoints: {
      completeCaseAttempts: [...byCase.values()].reduce(
        (n, v) => n + v.length,
        0
      ),
      pairedCases: pairs.length,
      difference: pairs.length ? mean(pairs.map(([a, b]) => b - a)) : null,
      interval: pairedBootstrapCI({
        pairs,
        seed: deterministicSeed([plan.casebookSha256, arm]),
      }),
    },
    attempts: attempts.map((record, i) => ({ attempt: i + 1, record })),
  };
}

export function compareDecisionPackets(
  manifestPath: string,
  key: string,
  reportKey = key
) {
  const path = resolve(manifestPath),
    root = realpathSync(dirname(path));
  const bytes = readContained(root, basename(path), 256 * 1024);
  return compareDecisionPacketSources(
    bytes,
    (name, limit) => readContained(root, name, limit),
    key,
    reportKey
  );
}

/** Applies the same manifest, signatures and limits to files selected in Studio or on the CLI. */
export function compareDecisionPacketSources(
  bytes: Buffer,
  readPacket: (name: string, maxBytes: number) => Buffer,
  key: string,
  reportKey = key
) {
  if (bytes.length > 256 * 1024)
    throw new Error("Comparison manifest exceeds 256 KiB.");
  const input = new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    parsed: unknown = JSON.parse(input);
  assertNoDuplicateJsonKeys(input);
  const plan = manifestSchema.parse(parsed);
  distinct(
    plan.arms.map((a) => a.candidateConfigDigest),
    "candidate configuration"
  );
  distinct(plan.caseIds, "planned case");
  const count = plan.arms.reduce((n, a) => n + a.attempts.length, 0);
  if (count > 64 || count * plan.caseIds.length > 10_000 || count < 2)
    throw new Error("Supply 2–64 attempts and up to 10000 case attempts.");
  let total = 0,
    scope: string | undefined;
  const trials = new Set<string>(),
    runs = new Set<string>(),
    caseHashes = new Map<string, string>();
  const arms = plan.arms.map((arm) =>
    summarize(
      plan,
      arm.candidateConfigDigest,
      arm.attempts.map((ref) => {
        if (!ref) return null;
        const limit = Math.min(32 * 1024 * 1024, 64 * 1024 * 1024 - total);
        const file = readPacket(ref.file, limit);
        if (file.length > limit)
          throw new Error("Comparison packet exceeds its byte limit.");
        total += file.length;
        const a = attemptEvidence(
          plan,
          arm.candidateConfigDigest,
          ref,
          parseCanonicalJson(file),
          key,
          reportKey
        );
        const thisScope = canonicalize(a.scope);
        if (scope && thisScope !== scope)
          throw new Error(
            "Attempt policy, evaluator, executor or experiment scope differs."
          );
        scope = thisScope;
        if (
          runs.has(a.runId) ||
          trials.has(a.baselineTrialId) ||
          trials.has(a.candidateTrialId)
        )
          throw new Error(
            "Repeated packet, run or trial cannot count as a new attempt."
          );
        runs.add(a.runId);
        trials.add(a.baselineTrialId);
        trials.add(a.candidateTrialId);
        for (const c of a.cases) {
          const sha = c.baseline.caseSha256 ?? c.candidate.caseSha256;
          if (!sha) continue;
          if (caseHashes.has(c.caseId) && caseHashes.get(c.caseId) !== sha)
            throw new Error("Case identity changed between attempts.");
          caseHashes.set(c.caseId, sha);
        }
        return a;
      })
    )
  );
  return {
    schema: "amc.native-comparison-result/v1",
    basis: "declared-attempts-and-verified-historical-packets",
    manifestSha256: sha256Hex(bytes),
    baselineConfigDigest: plan.baselineConfigDigest,
    casebookSha256: plan.casebookSha256,
    partitionDigest: plan.partitionDigest,
    caseIds: plan.caseIds,
    durationMethod: "nearest-rank",
    intervalMethod:
      "paired 95% percentile bootstrap of held-out case means over their determinate repetitions",
    independentJudgeAgreement: null,
    modelResponseTextAvailable: false,
    arms,
  };
}
