import { randomUUID } from "node:crypto";
import YAML from "yaml";
import { captureOrgPairsAuthority, assertOrgPairsCurrent, orgPairBytes, type OrgPairsOptions } from "../org/preparedOrgPairs.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { canonicalize } from "../utils/json.js";
import { valuePolicySchema } from "./valuePolicySchema.js";
import { appendTransparencyEntryAsync } from "../transparency/asyncWorkspaceAppend.js";
import { dispatchIntegrationEventWithAuthority } from "../integrations/integrationDispatcher.js";
import { sha256Hex } from "../utils/hash.js";
import { loadTrustConfig, checkNotaryTrust } from "../trust/trustConfig.js";
import { latestAssuranceRun } from "../assurance/assuranceStore.js";
import { collectForecastSignals } from "../forecast/forecastSignals.js";
import { evaluateValueEvidenceGates } from "./valueEvidenceGates.js";
import { attributeValue } from "./valueAttribution.js";
import { observedValueWindows } from "./valueCollector.js";
import { eligibleValueEvents, scoreValueDimensions, trustCoverage, trustKindShares } from "./valueScoring.js";
import { computeEconomicSignificance, detectValueRegression } from "./valueRisk.js";
import {
  listValueReports,
  loadValuePolicyAttemptAsync, valuePolicyPath, captureValueContract, captureValueSnapshot,
  readValueEvents,
  prepareValueSnapshotAsync, prepareValueReportAsync
} from "./valueStore.js";
import { valueReportSchema, valueSnapshotSchema, type ValueReport, type ValueSnapshot } from "./valueSchema.js";

/** Retain original value authority inside every delivery effect while keeping ordinary integration failure best effort. */
async function dispatchValueSecondary(event: Parameters<typeof dispatchIntegrationEventWithAuthority>[0], beforeCommit: () => void): Promise<void> {
  let authorityRefused = false;
  const original = () => { try { beforeCommit(); } catch (cause) { authorityRefused = true; throw cause; } };
  try { await dispatchIntegrationEventWithAuthority(event, original); }
  catch (cause) { if (authorityRefused) throw cause; }
}

function scopeIdHash(scope: { type: "WORKSPACE" | "NODE" | "AGENT"; id: string }): string {
  return sha256Hex(`${scope.type}:${scope.id}`).slice(0, 16);
}

function nowWindow(days: number, nowTs: number): {
  startTs: number;
  endTs: number;
} {
  const duration = Math.max(1, days) * 24 * 60 * 60 * 1000;
  return {
    startTs: nowTs - duration,
    endTs: nowTs
  };
}

function previousWindow(days: number, nowTs: number): {
  startTs: number;
  endTs: number;
} {
  const duration = Math.max(1, days) * 24 * 60 * 60 * 1000;
  return {
    startTs: nowTs - duration * 2,
    endTs: nowTs - duration - 1
  };
}

function nullifySnapshotNumbers(snapshot: ValueSnapshot): ValueSnapshot {
  return valueSnapshotSchema.parse({
    ...snapshot,
    kpis: snapshot.kpis.map((kpi) => ({
      ...kpi,
      normalizedScore: null,
      delta: null
    })),
    valueDimensions: {
      emotional: null,
      functional: null,
      economic: null,
      brand: null,
      lifetime: null,
      valueScore: null
    },
    economicSignificance: {
      score: null,
      risk: snapshot.economicSignificance.risk,
      reasons: snapshot.economicSignificance.reasons
    }
  });
}

/** Losing a measurement can change a weighted score even when no measured result has changed. */
// Bump when the definition of a measured KPI changes. Older reports remain verifiable.
const measurementMethod = "amc.value.receipts.v2";

function comparableEarlier(prior: ValueSnapshot, current: ValueSnapshot): boolean {
  const measured = (snapshot: ValueSnapshot) => canonicalize(snapshot.kpis.filter(row => row.currentValue !== null).map(row =>
    [row.kpiId, trustCoverage(row.trustKindSummary)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  return prior.status === "OK" && current.status === "OK" && prior.generatedTs === prior.baselines.endTs &&
    prior.generatedTs < current.generatedTs && prior.baselines.windowDays === current.baselines.windowDays &&
    prior.inputs?.measurementMethod === measurementMethod && current.inputs?.measurementMethod === measurementMethod &&
    prior.inputs.contractSha256 === current.inputs.contractSha256 &&
    prior.inputs.policySha256 === current.inputs.policySha256 &&
    prior.baselines.endTs - prior.baselines.startTs === current.baselines.windowDays * 86400000 &&
    measured(prior) === measured(current);
}

async function createValueSnapshotRun(params: {
  workspace: string;
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  scopeId: string;
  windowDays?: number;
  nowTs?: number;
}, options: OrgPairsOptions = {}) {
  options = { ...options }; params = { ...params }; const initial = captureOrgPairsAuthority(params.workspace, options.beforePublish);
  const policyAttempt = await loadValuePolicyAttemptAsync(params.workspace, { beforePublish: initial }), beforePublish = policyAttempt.assertCurrent; beforePublish();
  const nowTs = params.nowTs ?? Date.now();
  const scope = {
    type: params.scopeType,
    id: params.scopeType === "WORKSPACE" ? "workspace" : params.scopeId
  } as const;

  const policyPath = valuePolicyPath(params.workspace);
  const { captured: sourcePairs, contract, signature, digest: contractSha256 } =
    captureValueContract({ workspace: params.workspace, scope }, [policyPath]);
  if (!signature.valid) throw new Error("VALUE_CONTRACT_UNTRUSTED:invalid captured contract signature");
  const policyBytes = orgPairBytes(sourcePairs, policyPath);
  const policySignature = orgPairBytes(sourcePairs, policyPath + ".sig");
  if (!policyBytes || !policySignature || !verifyAuditorSignatureBytes(params.workspace, "BUNDLE", policyBytes, policySignature).valid)
    throw new Error("VALUE_POLICY_UNTRUSTED:invalid captured policy signature");
  const policy = valuePolicySchema.parse(YAML.parse(policyBytes.toString("utf8")));
  const policySha256 = sha256Hex(policyBytes);

  const { captured: snapshotPrevious, snapshot: prior } = captureValueSnapshot(params.workspace, scope);

  const windowDays = Math.max(1, params.windowDays ?? contract.valueContract.baselines.baselineWindowDays);
  const currentWindow = nowWindow(windowDays, nowTs);
  const baselineWindow = previousWindow(windowDays, nowTs);


  const selectEvents = () => {
    const events = readValueEvents({ workspace: params.workspace, scope, idHash: scopeIdHash(scope),
      startTs: baselineWindow.startTs, endTs: currentWindow.endTs });
    const observed = observedValueWindows({ workspace: params.workspace, scopeType: scope.type, scopeId: scope.id,
      contract, ...currentWindow }, baselineWindow);
    return {
      currentEvents: eligibleValueEvents(policy, [...events.filter(row => row.ts >= currentWindow.startTs), ...observed.current]),
      baselineEvents: eligibleValueEvents(policy, [...events.filter(row => row.ts <= baselineWindow.endTs), ...observed.baseline])
    };
  };
  const { currentEvents, baselineEvents } = selectEvents();
  const inputs = { measurementMethod, contractSha256, policySha256, eventsSha256: sha256Hex(canonicalize({ currentEvents, baselineEvents })) };

  const scoring = scoreValueDimensions({
    contract,
    policy,
    currentEvents,
    baselineEvents
  });

  const trustSummary = trustKindShares(currentEvents);
  const forecastSignals = collectForecastSignals({
    workspace: params.workspace,
    scope,
    lookbackDays: Math.max(30, windowDays)
  });
  const trustPolicy = canonicalize(loadTrustConfig(params.workspace));
  const trustMode = loadTrustConfig(params.workspace).trust.mode;
  const assurance = latestAssuranceRun(params.workspace);
  const notaryRequired = trustMode === "NOTARY";
  beforePublish();
  const notaryState = notaryRequired ? await checkNotaryTrust(params.workspace).catch(() => ({ ok: false })) : { ok: true };
  beforePublish();
  // No diagnostic run in the lookback measured an integrity index: null, never the signal bundle's 0.
  const integrityIndex = forecastSignals.runRefs.length === 0 ? null : forecastSignals.evidence.latestIntegrityIndex;
  const gates = evaluateValueEvidenceGates(policy, {
    integrityIndex,
    correlationRatio: forecastSignals.evidence.latestCorrelationRatio,
    observedShare: trustSummary.observed,
    selfReportedShare: trustSummary.selfReported,
    notaryRequired,
    notaryHealthy: notaryState.ok
  });

  const costKpi = scoring.kpis.find((row) => row.kpiId === "cost_usd") ?? null;
  const economic = computeEconomicSignificance({
    policy,
    valueScore: scoring.dimensions.valueScore,
    economicValue: scoring.dimensions.economic,
    costScore: costKpi?.normalizedScore ?? null,
    assuranceScore: assurance?.score.riskAssuranceScore ?? null,
    insufficientEvidence: !gates.ok,
    valueRegressing: false,
    costRising: typeof costKpi?.delta === "number" && costKpi.delta > 0,
    noValueEventsLast30d: currentEvents.length === 0
  });

  const attributionEntries = contract.valueContract.kpis.map((kpi) =>
    attributeValue({
      contract,
      kpiId: kpi.kpiId,
      events: currentEvents,
      startTs: currentWindow.startTs,
      endTs: currentWindow.endTs
    })
  );

  const snapshotBase = valueSnapshotSchema.parse({
    inputs,
    v: 1,
    generatedTs: nowTs,
    scope,
    status: gates.ok ? "OK" : "INSUFFICIENT_EVIDENCE",
    reasons: gates.ok ? [] : gates.reasons,
    gates: {
      integrityIndex: integrityIndex === null ? null : Number(integrityIndex.toFixed(6)),
      correlationRatio: forecastSignals.evidence.latestCorrelationRatio === null ? null : Number(forecastSignals.evidence.latestCorrelationRatio.toFixed(6)),
      observedShare: trustSummary.observed,
      selfReportedShare: trustSummary.selfReported
    },
    baselines: {
      windowDays,
      startTs: currentWindow.startTs,
      endTs: currentWindow.endTs
    },
    kpis: scoring.kpis,
    valueDimensions: {
      emotional: scoring.dimensions.emotional,
      functional: scoring.dimensions.functional,
      economic: scoring.dimensions.economic,
      brand: scoring.dimensions.brand,
      lifetime: scoring.dimensions.lifetime,
      valueScore: scoring.dimensions.valueScore
    },
    economicSignificance: economic,
    attributionSummary: {
      status: attributionEntries.some((row) => row.status === "OK") ? "OK" : "INSUFFICIENT_EVIDENCE",
      method: contract.valueContract.constraints.attributionMethod,
      entries: attributionEntries.map((row) => ({
        kpiId: row.kpiId,
        attributedTo: row.attributedTo
      }))
    },
    notes: scoring.notes
  });

  const previousSnapshot = prior && comparableEarlier(prior, snapshotBase) ? prior : null;
  const regression = !previousSnapshot ? { regressed: false, reasons: [] } : detectValueRegression({
    previousValueScore: previousSnapshot?.valueDimensions.valueScore ?? null,
    nextValueScore: snapshotBase.valueDimensions.valueScore,
    previousEconomicValue: previousSnapshot?.valueDimensions.economic ?? null,
    nextEconomicValue: snapshotBase.valueDimensions.economic,
    previousCost: previousSnapshot?.kpis.find((row) => row.kpiId === "cost_usd")?.currentValue ?? null,
    nextCost: snapshotBase.kpis.find((row) => row.kpiId === "cost_usd")?.currentValue ?? null
  });

  const finalized = gates.ok ? snapshotBase : nullifySnapshotNumbers(snapshotBase);
  const selected = canonicalize({ currentEvents, baselineEvents, integrityIndex: forecastSignals.evidence.latestIntegrityIndex,
    correlationRatio: forecastSignals.evidence.latestCorrelationRatio, assuranceScore: assurance?.score.riskAssuranceScore ?? null });
  const assertInputsCurrent = () => {
    options.assertInputsCurrent?.(); assertOrgPairsCurrent(sourcePairs);
    if (canonicalize(loadTrustConfig(params.workspace)) !== trustPolicy) throw new Error("value trust inputs changed while signing");
    const signals = collectForecastSignals({ workspace: params.workspace, scope, lookbackDays: Math.max(30, windowDays) });
    const current = canonicalize({ ...selectEvents(),
      integrityIndex: signals.evidence.latestIntegrityIndex, correlationRatio: signals.evidence.latestCorrelationRatio,
      assuranceScore: latestAssuranceRun(params.workspace)?.score.riskAssuranceScore ?? null });
    if (current !== selected) throw new Error("selected value calculation inputs changed while signing");
  };
  const prepared = await prepareValueSnapshotAsync(params.workspace, finalized, { beforePublish, assertInputsCurrent }, snapshotPrevious);
  const saved = prepared.publish(), transparencyHashes: string[] = [];
  let phase = "snapshot-transparency";
  try {
  prepared.assertCurrent(); const created = await appendTransparencyEntryAsync({
    workspace: params.workspace,
    type: "VALUE_SNAPSHOT_CREATED",
    agentId: scope.type === "AGENT" ? scope.id : "workspace",
    artifact: {
      kind: "policy",
      sha256: saved.sha256,
      id: `${scope.type}:${scope.id}`
    }
  }, { beforeCommit: prepared.assertCurrent }); transparencyHashes.push(created.hash);

  if (!gates.ok) {
    prepared.assertCurrent(); const insufficientEntry = await appendTransparencyEntryAsync({
      workspace: params.workspace,
      type: "VALUE_EVIDENCE_INSUFFICIENT",
      agentId: scope.type === "AGENT" ? scope.id : "workspace",
      artifact: {
        kind: "policy",
        sha256: saved.sha256,
        id: `${scope.type}:${scope.id}`
      }
    }, { beforeCommit: prepared.assertCurrent }); transparencyHashes.push(insufficientEntry.hash);
    phase = "snapshot-integration-dispatch";
    await dispatchValueSecondary({
      workspace: params.workspace,
      eventName: "VALUE_EVIDENCE_INSUFFICIENT",
      agentId: scope.type === "AGENT" ? scope.id : "workspace",
      summary: "Value strong-claim evidence gates failed",
      details: {
        scope,
        reasons: gates.reasons
      }
    }, prepared.assertCurrent);
  }

  if (regression.regressed) {
    phase = "snapshot-transparency";
    prepared.assertCurrent(); const regressionEntry = await appendTransparencyEntryAsync({
      workspace: params.workspace,
      type: "VALUE_REGRESSION_DETECTED",
      agentId: scope.type === "AGENT" ? scope.id : "workspace",
      artifact: {
        kind: "policy",
        sha256: saved.sha256,
        id: `${scope.type}:${scope.id}`
      }
    }, { beforeCommit: prepared.assertCurrent }); transparencyHashes.push(regressionEntry.hash);
    phase = "snapshot-integration-dispatch";
    await dispatchValueSecondary({
      workspace: params.workspace,
      eventName: "VALUE_REGRESSION_DETECTED",
      agentId: scope.type === "AGENT" ? scope.id : "workspace",
      summary: "Value regression detected",
      details: {
        scope,
        reasons: regression.reasons,
        previousValueScore: previousSnapshot?.valueDimensions.valueScore ?? null,
        currentValueScore: finalized.valueDimensions.valueScore
      }
    }, prepared.assertCurrent);
  }

  return { currentEvents, result: { snapshot: finalized, saved, transparencyHash: created.hash, regressionDetected: regression.regressed }, assertCurrent: prepared.assertCurrent };
  } catch (error) { throw new ValueOutputsPartialError([saved.path, saved.sigPath], phase, error, transparencyHashes); }
}

export async function createValueReportRun(params: {
  workspace: string;
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  scopeId: string;
  windowDays?: number;
  nowTs?: number;
}, options: OrgPairsOptions = {}) {
  options = { ...options }; params = { ...params };
  const original = captureOrgPairsAuthority(params.workspace, options.beforePublish); options = { ...options, beforePublish: original };
  const nowTs = params.nowTs ?? Date.now();
  const snapshotAttempt = await createValueSnapshotRun({ ...params, nowTs }, options), snapshotRun = snapshotAttempt.result;
  try {
  const scope = {
    type: params.scopeType,
    id: params.scopeType === "WORKSPACE" ? "workspace" : params.scopeId
  } as const;
  const selectedReports = () => listValueReports(params.workspace, scope)
    .filter(row => row.generatedTs < nowTs && comparableEarlier(row.snapshot, snapshotRun.snapshot)).slice(-29);

  const reports = selectedReports();
  const history = reports
    .map((row) => ({
      ts: row.generatedTs,
      value: row.snapshot.valueDimensions.valueScore
    }))
    .filter((row): row is { ts: number; value: number } => typeof row.value === "number");

  const report = valueReportSchema.parse({
    v: 1,
    reportId: `vr_${randomUUID().replace(/-/g, "")}`,
    generatedTs: nowTs,
    windowDays: params.windowDays ?? snapshotRun.snapshot.baselines.windowDays,
    scope,
    snapshot: snapshotRun.snapshot,
    series: {
      valueScore: [...history, ...(typeof snapshotRun.snapshot.valueDimensions.valueScore === "number" ? [{ ts: nowTs, value: snapshotRun.snapshot.valueDimensions.valueScore }] : [])],
      economic: [
        ...reports
          .map((row) => ({ ts: row.generatedTs, value: row.snapshot.valueDimensions.economic }))
          .filter((row): row is { ts: number; value: number } => typeof row.value === "number"),
        ...(typeof snapshotRun.snapshot.valueDimensions.economic === "number" ? [{ ts: nowTs, value: snapshotRun.snapshot.valueDimensions.economic }] : [])
      ],
      risk: [
        ...reports
          .map((row) => ({ ts: row.generatedTs, value: row.snapshot.economicSignificance.risk }))
          .filter((row): row is { ts: number; value: number } => typeof row.value === "number"),
        ...(typeof snapshotRun.snapshot.economicSignificance.risk === "number" ? [{ ts: nowTs, value: snapshotRun.snapshot.economicSignificance.risk }] : [])
      ]
    }
  });

  const historyInput = canonicalize(reports);
  const prepared = await prepareValueReportAsync(params.workspace, report, {
    beforePublish: () => { options.beforePublish?.(); snapshotAttempt.assertCurrent(); },
    assertInputsCurrent: () => { options.assertInputsCurrent?.(); if (canonicalize(selectedReports()) !== historyInput) throw new Error("selected value report history changed while signing"); }
  });
  const saved = prepared.publish();
  try {
  prepared.assertCurrent(); const entry = await appendTransparencyEntryAsync({
    workspace: params.workspace,
    type: "VALUE_REPORT_CREATED",
    agentId: scope.type === "AGENT" ? scope.id : "workspace",
    artifact: {
      kind: "policy",
      sha256: saved.sha256,
      id: report.reportId
    }
  }, { beforeCommit: prepared.assertCurrent });
  return { currentEvents: snapshotAttempt.currentEvents, result: { report, saved, snapshot: snapshotRun.snapshot, transparencyHash: entry.hash }, assertCurrent: prepared.assertCurrent };
  } catch (error) { throw new ValueOutputsPartialError([snapshotRun.saved.path, snapshotRun.saved.sigPath, saved.path, saved.sigPath], "report-transparency", error, [snapshotRun.transparencyHash]); }
  } catch (error) { if (error instanceof ValueOutputsPartialError) throw error;
    throw new ValueOutputsPartialError([snapshotRun.saved.path, snapshotRun.saved.sigPath], "report-after-snapshot", error, [snapshotRun.transparencyHash]); }
}

export class ValueOutputsPartialError extends Error {
  readonly code = "VALUE_OUTPUTS_PARTIAL";
  constructor(readonly publishedPaths: readonly string[], readonly phase: string, cause: unknown, readonly transparencyHashes: readonly string[] = []) {
    super("value publication has committed earlier outputs; inspect state before retrying", { cause }); this.name = "ValueOutputsPartialError";
  }
}
export async function createValueSnapshot(params: Parameters<typeof createValueSnapshotRun>[0], options: OrgPairsOptions = {}) {
  return (await createValueSnapshotRun(params, options)).result;
}
export async function createValueReport(params: Parameters<typeof createValueReportRun>[0], options: OrgPairsOptions = {}) {
  return (await createValueReportRun(params, options)).result;
}
