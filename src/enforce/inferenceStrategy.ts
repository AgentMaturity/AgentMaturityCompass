import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { withSignedResourceEdit, type EnforceResourceManifestRef } from "./resourceManifest.js";
import { getAgentPaths, normalizeAgentId } from "../fleet/paths.js";
import { artifactSigPath, trySignArtifactFile, verifyArtifactBytesSignature } from "../lifecycle/artifactSignature.js";
import { readContainedOrNull, recordDirectory, removeContained, writeContained } from "../utils/containedFs.js";
import { randomUUID } from "node:crypto";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { isRecordName } from "../utils/pathSafety.js";

const inferenceMetricsSchema = z.object({
  score: z.number().min(0).max(1),
  costUsd: z.number().min(0),
  latencyMs: z.number().min(0),
  risk: z.number().min(0).max(1),
  confidence: z.number().min(0).max(1)
});

export const inferenceStrategyInputSchema = z.object({
  strategyId: z.string().min(1),
  provider: z.string().min(1),
  model: z.string().min(1),
  promptResourceVersion: z.string().min(1),
  temperature: z.number().min(0).max(2).default(0),
  settings: z.record(z.string(), z.unknown()).default({}),
  toolPolicy: z.string().min(1).default("read-only"),
  metrics: inferenceMetricsSchema,
  evidenceRefs: z.array(z.string().min(1)).default([])
});

export type InferenceStrategyInput = z.input<typeof inferenceStrategyInputSchema>;
export type InferenceObjective = "balanced" | "quality" | "cost" | "latency" | "safety";

export interface InferenceStrategyRecord extends z.output<typeof inferenceStrategyInputSchema> {
  rank: number;
  weightedScore: number;
  tradeoffs: {
    scoreDelta: number;
    costDeltaUsd: number;
    latencyDeltaMs: number;
    riskDelta: number;
  };
}

export interface InferenceStrategyPolicyCheck {
  policyId: string;
  passed: boolean;
  summary: string;
  evidenceRefs: string[];
}

export interface InferenceStrategyReceipt {
  receiptId: string;
  receiptType: "strategy.proposal" | "strategy.validation" | "strategy.commit" | "strategy.rollback";
  status: "proposed" | "accepted" | "blocked" | "rolled-back";
  createdAt: string;
  strategyRunId: string;
  recommendedStrategyId: string | null;
  policyChecks: InferenceStrategyPolicyCheck[];
  evidenceRefs: string[];
}

export interface InferenceRouteChange {
  status: "not-requested" | "blocked" | "accepted" | "rolled-back";
  routePath: string;
  previousRoutePath: string | null;
  appliedSha256?: string;
  previousSha256?: string | null;
  recommendedStrategyId: string | null;
  liveResourceMutated: boolean;
  resourceManifest: EnforceResourceManifestRef | null;
  reason: string;
}

export interface InferenceStrategyRun {
  schemaVersion: "2026-05-22";
  strategyRunId: string;
  workspace: string;
  agentId: string;
  createdAt: string;
  objective: InferenceObjective;
  recommendedStrategyId: string | null;
  confidence: number;
  tradeoffSummary: string;
  strategies: InferenceStrategyRecord[];
  routeChange: InferenceRouteChange;
  receipts: InferenceStrategyReceipt[];
  signaturePath: string | null;
}

export interface WriteInferenceStrategyRunResult {
  run: InferenceStrategyRun;
  path: string;
  signaturePath: string | null;
}

export interface InferenceStrategyRollbackResult {
  schemaVersion: "2026-05-22";
  strategyRunId: string;
  status: "rolled-back" | "blocked";
  routePath: string;
  receiptPath: string;
  reason: string;
}

function strategyRoot(workspace: string, agentId: string): string {
  return join(getAgentPaths(workspace, agentId).rootDir, "experiments", "inference-strategies");
}

function strategyRunDir(workspace: string, agentId: string, strategyRunId: string): string {
  if (!isRecordName(strategyRunId)) throw new Error("path escapes the strategy runs folder");
  return join(strategyRoot(workspace, agentId), strategyRunId);
}

function strategyRunPath(workspace: string, agentId: string, strategyRunId: string): string {
  return join(strategyRunDir(workspace, agentId, strategyRunId), "strategy-run.json");
}

function routePath(workspace: string, agentId: string): string {
  return join(getAgentPaths(workspace, agentId).rootDir, "model-routes.json");
}

function previousRoutePath(workspace: string, agentId: string, strategyRunId: string): string {
  return join(strategyRunDir(workspace, agentId, strategyRunId), "previous-model-routes.json");
}

function round(value: number, digits = 4): number {
  return Number(value.toFixed(digits));
}

function normalize(value: number, max: number): number {
  if (max <= 0) return 0;
  return value / max;
}

function objectiveWeights(objective: InferenceObjective): { score: number; confidence: number; cost: number; latency: number; risk: number } {
  switch (objective) {
    case "quality": return { score: 60, confidence: 20, cost: 5, latency: 5, risk: 10 };
    case "cost": return { score: 30, confidence: 15, cost: 35, latency: 5, risk: 15 };
    case "latency": return { score: 30, confidence: 15, cost: 10, latency: 30, risk: 15 };
    case "safety": return { score: 30, confidence: 20, cost: 5, latency: 5, risk: 40 };
    case "balanced":
    default: return { score: 45, confidence: 20, cost: 15, latency: 10, risk: 25 };
  }
}

function rankStrategies(strategies: z.output<typeof inferenceStrategyInputSchema>[], objective: InferenceObjective): InferenceStrategyRecord[] {
  const maxCost = Math.max(...strategies.map((strategy) => strategy.metrics.costUsd), 0);
  const maxLatency = Math.max(...strategies.map((strategy) => strategy.metrics.latencyMs), 0);
  const weights = objectiveWeights(objective);
  const maxScore = Math.max(...strategies.map((strategy) => strategy.metrics.score), 0);
  const minCost = Math.min(...strategies.map((strategy) => strategy.metrics.costUsd));
  const minLatency = Math.min(...strategies.map((strategy) => strategy.metrics.latencyMs));
  const minRisk = Math.min(...strategies.map((strategy) => strategy.metrics.risk));
  return strategies
    .map((strategy) => ({
      ...strategy,
      rank: 0,
      weightedScore: round(
        strategy.metrics.score * weights.score
        + strategy.metrics.confidence * weights.confidence
        - normalize(strategy.metrics.costUsd, maxCost) * weights.cost
        - normalize(strategy.metrics.latencyMs, maxLatency) * weights.latency
        - strategy.metrics.risk * weights.risk
      ),
      tradeoffs: {
        scoreDelta: round(strategy.metrics.score - maxScore),
        costDeltaUsd: round(strategy.metrics.costUsd - minCost),
        latencyDeltaMs: round(strategy.metrics.latencyMs - minLatency),
        riskDelta: round(strategy.metrics.risk - minRisk)
      }
    }))
    .sort((a, b) => b.weightedScore - a.weightedScore || b.metrics.confidence - a.metrics.confidence)
    .map((strategy, index) => ({ ...strategy, rank: index + 1 }));
}

function receipt(input: {
  type: InferenceStrategyReceipt["receiptType"];
  status: InferenceStrategyReceipt["status"];
  strategyRunId: string;
  recommendedStrategyId: string | null;
  checks?: InferenceStrategyPolicyCheck[];
  evidenceRefs?: string[];
}): InferenceStrategyReceipt {
  return {
    receiptId: `${input.type}-${input.strategyRunId}`,
    receiptType: input.type,
    status: input.status,
    createdAt: new Date().toISOString(),
    strategyRunId: input.strategyRunId,
    recommendedStrategyId: input.recommendedStrategyId,
    policyChecks: input.checks ?? [],
    evidenceRefs: input.evidenceRefs ?? []
  };
}

function validationChecks(input: {
  strategies: InferenceStrategyRecord[];
  recommended: InferenceStrategyRecord;
  applyRoute: boolean;
  policyApproval: boolean;
  maxRisk: number;
}): InferenceStrategyPolicyCheck[] {
  return [
    {
      policyId: "strategy-count",
      passed: input.strategies.length >= 2,
      summary: input.strategies.length >= 2 ? "At least two inference strategies were compared." : "Compare at least two strategies.",
      evidenceRefs: input.strategies.map((strategy) => strategy.strategyId)
    },
    {
      policyId: "recommended-evidence-present",
      passed: input.recommended.evidenceRefs.length > 0,
      summary: input.recommended.evidenceRefs.length > 0 ? "Recommended strategy has evidence references." : "Recommended strategy cannot be accepted without evidence.",
      evidenceRefs: input.recommended.evidenceRefs
    },
    {
      policyId: "risk-within-limit",
      passed: input.recommended.metrics.risk <= input.maxRisk,
      summary: input.recommended.metrics.risk <= input.maxRisk ? "Recommended strategy risk is within policy." : "Recommended strategy risk exceeds policy.",
      evidenceRefs: input.recommended.evidenceRefs
    },
    {
      policyId: "route-change-approved",
      passed: !input.applyRoute || input.policyApproval,
      summary: !input.applyRoute ? "No route change requested." : input.policyApproval ? "Route change has policy approval." : "Route change requires policy approval.",
      evidenceRefs: input.recommended.evidenceRefs
    }
  ];
}

function tradeoffSummary(recommended: InferenceStrategyRecord, alternatives: InferenceStrategyRecord[]): string {
  const bestScore = Math.max(...alternatives.map((strategy) => strategy.metrics.score));
  const cheapest = Math.min(...alternatives.map((strategy) => strategy.metrics.costUsd));
  const fastest = Math.min(...alternatives.map((strategy) => strategy.metrics.latencyMs));
  const safest = Math.min(...alternatives.map((strategy) => strategy.metrics.risk));
  return [
    `${recommended.strategyId} is recommended with score ${recommended.metrics.score.toFixed(2)} and confidence ${recommended.metrics.confidence.toFixed(2)}.`,
    `It is ${recommended.metrics.costUsd === cheapest ? "the lowest-cost option" : `$${recommended.tradeoffs.costDeltaUsd.toFixed(4)} above the lowest cost`}.`,
    `latency is ${recommended.metrics.latencyMs === fastest ? "the fastest measured option" : `${recommended.tradeoffs.latencyDeltaMs}ms above the fastest option`}.`,
    `risk is ${recommended.metrics.risk === safest ? "the lowest-risk option" : `${recommended.tradeoffs.riskDelta.toFixed(2)} above the lowest risk`}.`,
    `score tradeoff versus best score is ${round(recommended.metrics.score - bestScore).toFixed(2)}.`
  ].join(" ");
}

export function compareInferenceStrategies(input: {
  workspace: string;
  agentId?: string;
  strategies: InferenceStrategyInput[];
  objective?: InferenceObjective;
  applyRoute?: boolean;
  policyApproval?: boolean;
  maxRisk?: number;
}): WriteInferenceStrategyRunResult {
  const workspace = resolve(input.workspace);
  const agentId = normalizeAgentId(input.agentId ?? "default");
  const parsed = input.strategies.map((strategy) => inferenceStrategyInputSchema.parse(strategy));
  if (parsed.length < 2) {
    throw new Error("Compare at least two inference strategies.");
  }
  const objective = input.objective ?? "balanced";
  const ranked = rankStrategies(parsed, objective);
  const recommended = ranked[0]!;
  if (recommended.evidenceRefs.length === 0) {
    throw new Error("Recommended strategy requires at least one evidence reference.");
  }
  const seed = sha256Hex(canonicalize({ agentId, objective, strategies: parsed, nonce: randomUUID() }));
  const strategyRunId = `strategy-run-${seed.slice(0, 16)}`;
  const runPath = strategyRunPath(workspace, agentId, strategyRunId);
  const dir = recordDirectory(workspace, dirname(runPath), true)!;
  const routeFile = routePath(workspace, agentId);
  const checks = validationChecks({
    strategies: ranked,
    recommended,
    applyRoute: Boolean(input.applyRoute),
    policyApproval: Boolean(input.policyApproval),
    maxRisk: input.maxRisk ?? 0.35
  });
  const validationAccepted = checks.every((check) => check.passed);
  const receipts = [
    receipt({
      type: "strategy.proposal",
      status: "proposed",
      strategyRunId,
      recommendedStrategyId: recommended.strategyId,
      evidenceRefs: ranked.flatMap((strategy) => strategy.evidenceRefs)
    }),
    receipt({
      type: "strategy.validation",
      status: validationAccepted ? "accepted" : "blocked",
      strategyRunId,
      recommendedStrategyId: recommended.strategyId,
      checks,
      evidenceRefs: checks.flatMap((check) => check.evidenceRefs)
    })
  ];

  const routeChange: InferenceRouteChange = {
    status: input.applyRoute ? "blocked" : "not-requested",
    routePath: routeFile,
    previousRoutePath: null,
    recommendedStrategyId: recommended.strategyId,
    liveResourceMutated: false,
    resourceManifest: null,
    reason: input.applyRoute ? "Route change blocked by policy validation." : "No route change requested."
  };

  function save(routeChange: InferenceRouteChange): WriteInferenceStrategyRunResult {
    const run: InferenceStrategyRun = {
      schemaVersion: "2026-05-22",
      strategyRunId,
      workspace,
      agentId,
      createdAt: new Date().toISOString(),
      objective,
      recommendedStrategyId: recommended.strategyId,
      confidence: recommended.metrics.confidence,
      tradeoffSummary: tradeoffSummary(recommended, ranked),
      strategies: ranked,
      routeChange,
      receipts,
      signaturePath: null
    };
    const signedRun = { ...run, signaturePath: artifactSigPath(runPath) };
    const bytes = Buffer.from(`${JSON.stringify(signedRun, null, 2)}\n`);
    if (bytes.length > MAX_ROUTE_BYTES) throw new Error("Strategy record too large");
    const signed = trySignArtifactFile({ workspace, path: runPath, artifactKind: "inference-strategy-run", bytes });
    if (!signed && routeChange.liveResourceMutated) throw new Error("Cannot sign the strategy change");
    try {
      writeContained(dir, "strategy-run.json", signed ? bytes : `${JSON.stringify(run, null, 2)}\n`, 0o644);
    } catch (error) {
      if (signed) removeContained(dir, "strategy-run.json.sig");
      throw error;
    }
    return { run: signed ? signedRun : run, path: runPath, signaturePath: signed?.sigPath ?? null };
  }

  // Reject large inputs before touching a route. The final signed envelope is checked again with all receipts.
  if (Buffer.byteLength(JSON.stringify(ranked, null, 2)) > MAX_ROUTE_BYTES) throw new Error("Strategy record too large");
  if (input.applyRoute && validationAccepted) return updateRoute(workspace, agentId, previous => {
    const previousPath = previousRoutePath(workspace, agentId, strategyRunId);
    if (previous !== null) writeContained(dir, "previous-model-routes.json", previous, 0o600);
    const routeConfig = {
      schemaVersion: "2026-05-22",
      source: "inference-strategy-comparison",
      strategyRunId,
      activeStrategyId: recommended.strategyId,
      provider: recommended.provider,
      model: recommended.model,
      promptResourceVersion: recommended.promptResourceVersion,
      temperature: recommended.temperature,
      settings: recommended.settings,
      toolPolicy: recommended.toolPolicy,
      evidenceRefs: recommended.evidenceRefs,
      rollback: {
        previousRoutePath: previous === null ? null : previousPath
      }
    };
    const applied = Buffer.from(`${JSON.stringify(routeConfig, null, 2)}\n`);
    return {
      next: applied,
      finish: resourceManifest => {
        receipts.push(receipt({
          type: "strategy.commit", status: "accepted", strategyRunId, recommendedStrategyId: recommended.strategyId, checks,
          evidenceRefs: [resourceManifest.manifestId, ...recommended.evidenceRefs]
        }));
        return save({
          ...routeChange, status: "accepted", liveResourceMutated: true, resourceManifest,
          previousRoutePath: previous === null ? null : previousPath,
          appliedSha256: sha256Hex(applied), previousSha256: previous === null ? null : sha256Hex(previous),
          reason: "The caller reported approval. The signed resource manifest records the route."
        });
      }
    };
  });
  if (input.applyRoute) {
    receipts.push(receipt({
      type: "strategy.commit",
      status: "blocked",
      strategyRunId,
      recommendedStrategyId: recommended.strategyId,
      checks,
      evidenceRefs: checks.flatMap((check) => check.evidenceRefs)
    }));
  }

  return save(routeChange);
}

const MAX_ROUTE_BYTES = 16 * 1024 * 1024;

/** Keep the comparison, file switch and manifest under the existing resource lock. Restore on a failed publication. */
function updateRoute<T>(workspace: string, agentId: string, prepare: (current: Buffer | null) => {
  next: Buffer | null;
  finish: (manifest: EnforceResourceManifestRef) => T;
}): T {
  if (process.env.AMC_NO_SIGN === "1") throw new Error("Route changes require signing");
  return withSignedResourceEdit<T>(workspace, agentId, publish => {
    const root = recordDirectory(workspace, dirname(routePath(workspace, agentId)), true)!;
    const current = readContainedOrNull(root, "model-routes.json", MAX_ROUTE_BYTES);
    const { next, finish } = prepare(current);
    if (next && next.length > MAX_ROUTE_BYTES) throw new Error("Route file too large");
    const replace = (value: Buffer | null) => value === null
      ? removeContained(root, "model-routes.json")
      : writeContained(root, "model-routes.json", value, 0o644);
    replace(next);
    try {
      return publish(finish);
    } catch (error) {
      replace(current);
      throw error;
    }
  });
}

function readStrategy(workspace: string, agentId: string, id: string) {
  const dir = recordDirectory(workspace, strategyRunDir(workspace, agentId, id));
  if (!dir) return null;
  const bytes = readContainedOrNull(dir, "strategy-run.json", MAX_ROUTE_BYTES);
  if (!bytes) return null;
  const run = JSON.parse(bytes.toString("utf8")) as InferenceStrategyRun;
  if (run.strategyRunId !== id || run.agentId !== agentId) throw new Error("Strategy record does not match its folder");
  return { run, dir, bytes };
}

function sortedStrategies(workspace: string, agentId: string) {
  const dir = recordDirectory(workspace, strategyRoot(workspace, agentId));
  return !dir ? [] : readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
    .flatMap(entry => readStrategy(workspace, agentId, entry.name) ?? [])
    .sort((a, b) => b.run.createdAt.localeCompare(a.run.createdAt));
}

export function listInferenceStrategyRuns(input: { workspace: string; agentId?: string; limit?: number }): InferenceStrategyRun[] {
  return sortedStrategies(input.workspace, normalizeAgentId(input.agentId ?? "default"))
    .slice(0, input.limit ?? Number.POSITIVE_INFINITY).map(row => row.run);
}

function selectedStrategy(workspace: string, agentId: string, selector: string) {
  const found = selector === "latest" ? sortedStrategies(workspace, agentId)[0] : readStrategy(workspace, agentId, selector);
  if (!found) throw new Error("Inference strategy run not found");
  return found;
}

export function loadInferenceStrategyRun(input: { workspace: string; agentId?: string; selector: string }): InferenceStrategyRun {
  return selectedStrategy(input.workspace, normalizeAgentId(input.agentId ?? "default"), input.selector).run;
}

export function rollbackInferenceStrategyRun(input: { workspace: string; agentId?: string; selector: string }): InferenceStrategyRollbackResult {
  const workspace = resolve(input.workspace);
  const agentId = normalizeAgentId(input.agentId ?? "default");
  const { run, dir, bytes } = selectedStrategy(workspace, agentId, input.selector);
  const signature = readContainedOrNull(dir, "strategy-run.json.sig", 64 * 1024);
  if (signature || run.signaturePath || run.routeChange.liveResourceMutated) {
    if (!signature || !verifyArtifactBytesSignature({ workspace, artifactKind: "inference-strategy-run", bytes,
      signature: JSON.parse(signature.toString("utf8")) })) throw new Error("Invalid strategy signature");
  }
  const routeFile = routePath(workspace, agentId);
  const receiptPath = join(dir, "rollback-receipt.json");

  if (run.routeChange.status !== "accepted" || !run.routeChange.liveResourceMutated) {
    const blocked: InferenceStrategyRollbackResult = {
      schemaVersion: "2026-05-22",
      strategyRunId: run.strategyRunId,
      status: "blocked",
      routePath: routeFile,
      receiptPath,
      reason: "No accepted live route change exists for this strategy run."
    };
    writeContained(dir, "rollback-receipt.json", `${JSON.stringify(blocked, null, 2)}\n`, 0o644);
    return blocked;
  }
  return updateRoute(workspace, agentId, current => {
    const previous = readContainedOrNull(dir, "previous-model-routes.json", MAX_ROUTE_BYTES);
    if (!current || sha256Hex(current) !== run.routeChange.appliedSha256 ||
        (previous === null ? null : sha256Hex(previous)) !== run.routeChange.previousSha256)
      throw new Error("The active route or its saved predecessor does not match this strategy run");
    return {
      next: previous,
      finish: () => {
        const rolledBack: InferenceStrategyRollbackResult = {
          schemaVersion: "2026-05-22", strategyRunId: run.strategyRunId, status: "rolled-back",
          routePath: routeFile, receiptPath, reason: "Route restored to the prior manifest-covered state."
        };
        writeContained(dir, "rollback-receipt.json", `${JSON.stringify(rolledBack, null, 2)}\n`, 0o644);
        return rolledBack;
      }
    };
  });
}
