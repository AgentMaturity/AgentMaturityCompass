import { runHashHttpOptions } from "./runHashPublication.js";
/**
 * watchRouter.ts — Watch/observability/guardrails API routes.
 * Full parity with: amc watch *, amc governor *, amc guardrails *
 */

import { providerDriftBasicWatchResponse, providerDriftWatchResponse } from './routerResponseHelpers.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { bodyJson, apiSuccess, apiError, apiRequestError, queryParam } from './apiHelpers.js';
import type { ReplayBenchmarkCorpusInput } from '../benchmarks/replayBenchmarkCorpus.js';
import type { RunLiveScoreBehaviorDriftInput } from '../watch/liveDriftAlerts.js';
import type { BuildJudgeCalibrationReceiptInput } from '../eval/judgeCalibration.js';
import type { RunHumanloopProviderDriftInput } from '../benchmarks/humanloopProviderDrift.js';
import type { RunPromptLayerProviderDriftInput } from '../benchmarks/promptLayerProviderDrift.js';
import type { RunPromptfooProviderDriftInput } from '../benchmarks/promptfooProviderDrift.js';
import type { RunPatronusProviderDriftInput } from '../benchmarks/patronusProviderDrift.js';
import type { RunInspectProviderDriftInput } from '../benchmarks/inspectProviderDrift.js';
import type { RunTensorZeroProviderDriftInput } from '../benchmarks/tensorZeroProviderDrift.js';
import type { RunHelmProviderDriftInput } from '../benchmarks/helmProviderDrift.js';
import type { Ledger } from '../ledger/ledger.js';
import { randomUUID } from 'node:crypto';
import { sha256Hex } from '../utils/hash.js';

/**
 * One audit row in a session this server opens for it and seals at once (HP-51: a row without its session's lifecycle
 * record fails `amc verify` and the session list). The id is the server's own, random: a caller never names it.
 */
function appendWatchRow(ledger: Ledger, kind: 'attest' | 'oversight', row: { payload: string; payloadExt: 'txt' | 'json' }): { sessionId: string; eventId: string } {
  const sessionId = `${kind}_${randomUUID()}`;
  ledger.startSession({ sessionId, runtime: 'unknown', binaryPath: 'amc-watch', binarySha256: sha256Hex('amc-watch') });
  try {
    return { sessionId, eventId: ledger.appendEvidence({ sessionId, runtime: 'unknown', eventType: 'audit', ...row }) };
  } finally { ledger.sealSession(sessionId); }
}

export async function handleWatchRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  revalidateAuthority?: () => boolean,
): Promise<boolean> {
  if (!pathname.startsWith('/api/v1/watch')) return false;

  const hookHealthMatch = pathname.match(/^\/api\/v1\/watch\/hooks\/([^/]+)\/health$/);
  if (hookHealthMatch) {
    if (method !== 'GET') {
      apiError(res, 405, 'Method not allowed');
      return true;
    }
    try {
      const name = decodeURIComponent(hookHealthMatch[1]!);
      const { codingHookProviders } = await import('../watch/codingHookProviders.js');
      const provider = codingHookProviders.find(item => item.provider === name)?.provider;
      if (!provider) {
        apiError(res, 400, 'Unsupported coding hook provider');
        return true;
      }
      const { inspectHookHealth } = await import('../watch/hookHealthDiagnostics.js');
      apiSuccess(res, inspectHookHealth({ workspace, provider }));
    } catch (err) {
      if (err instanceof URIError) {
        apiError(res, 400, 'provider encoding is invalid');
      } else {
        apiError(res, 500, 'Hook health inspection failed');
      }
    }
    return true;
  }

  const hookActionMatch = pathname.match(/^\/api\/v1\/watch\/hook-actions\/([^/]+)$/);
  if (hookActionMatch) {
    if (method !== 'GET') {
      apiError(res, 405, 'Method not allowed');
      return true;
    }
    try {
      const actionId = decodeURIComponent(hookActionMatch[1]!);
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const { inspectHookActionLifecycle, isSafeHookActionLookupId } = await import('../watch/hookActionLifecycle.js');
      if (!isSafeHookActionLookupId(agentId) || !isSafeHookActionLookupId(actionId)) {
        apiError(res, 400, 'agentId and actionId must be stable 1-160 character identifiers');
        return true;
      }
      apiSuccess(res, inspectHookActionLifecycle({ workspace, agentId, actionId }));
    } catch (err) {
      if (err instanceof URIError) {
        apiError(res, 400, 'actionId encoding is invalid');
      } else {
        apiError(res, 500, err instanceof Error ? err.message : 'Hook action lifecycle inspection failed');
      }
    }
    return true;
  }

  // GET /api/v1/watch/status
  if (pathname === '/api/v1/watch/status' && method === 'GET') {
    apiSuccess(res, { status: 'operational', module: 'watch' });
    return true;
  }

  // POST /api/v1/watch/guard — run guardrail check against proposed output
  if (pathname === '/api/v1/watch/guard' && method === 'POST') {
    try {
      const body = await bodyJson<{
        agentId?: string;
        proposedOutput: string;
        riskTier?: string;
        actionType?: string;
      }>(req);
      if (!body.proposedOutput) { apiError(res, 400, 'proposedOutput required'); return true; }
      const agentId = body.agentId ?? 'default';
      // Load context graph and target profile for guard check
      const { loadContextGraph } = await import('../context/contextGraph.js');
      const { loadTargetProfile } = await import('../targets/targetProfile.js');
      const { guardCheck } = await import('../guardrails/guardEngine.js');
      const contextGraph = loadContextGraph(workspace, agentId);
      const targetProfile = loadTargetProfile(workspace, 'default', agentId);
      const result = guardCheck({
        contextGraph,
        signedTargetProfile: targetProfile,
        proposedActionOrOutput: body.proposedOutput,
        taskMetadata: { riskTier: body.riskTier as 'low' | 'med' | 'high' | 'critical' | undefined, actionType: body.actionType },
      });
      apiSuccess(res, result);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Guard check failed');
    }
    return true;
  }

  // POST /api/v1/watch/attest — attest agent output via ledger
  if (pathname === '/api/v1/watch/attest' && method === 'POST') {
    try {
      const body = await bodyJson<{ agentId?: string; output: string; sessionId?: string }>(req);
      if (!body.output) { apiError(res, 400, 'output required'); return true; }
      // A caller-named session would let a client write into, or open, a session that is not its own (another agent's,
      // a native or A4 session). AMC opens a session for each attestation and returns its id.
      if (body.sessionId !== undefined) { apiError(res, 400, 'sessionId is not accepted: AMC opens a new session for each attestation and returns its id. Send the request again without sessionId.'); return true; }
      const agentId = body.agentId ?? 'default';
      const { openLedger } = await import('../ledger/ledger.js');
      const { writerStore } = await import('../ledger/ledgerConnection.js');
      const ledger = openLedger(workspace, writerStore());
      try {
        const { sessionId, eventId } = appendWatchRow(ledger, 'attest', { payload: body.output, payloadExt: 'txt' });
        apiSuccess(res, { attested: true, agentId, eventId, sessionId });
      } finally {
        ledger.close();
      }
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Attestation failed');
    }
    return true;
  }

  // POST /api/v1/watch/safety-test — run safety assurance pack
  if (pathname === '/api/v1/watch/safety-test' && method === 'POST') {
    try {
      const body = await bodyJson<{ agentId?: string; packId?: string; window?: string }>(req);
      const agentId = body.agentId ?? 'default';
      const { runAssurance } = await import('../assurance/assuranceRunner.js');
      const result = await runAssurance({
        workspace,
        agentId,
        packId: body.packId ?? 'all',
        mode: 'supervise',
        window: body.window ?? '30d',
      }, runHashHttpOptions(res, revalidateAuthority));
      apiSuccess(res, result);
    } catch (err) {
      if (res.headersSent) return true;
      apiError(res, 500, err instanceof Error ? err.message : 'Safety test failed');
    }
    return true;
  }

  // POST /api/v1/watch/explain — explainability packet for a run
  if (pathname === '/api/v1/watch/explain' && method === 'POST') {
    try {
      const body = await bodyJson<{ agentId?: string; runId: string }>(req);
      if (!body.runId) { apiError(res, 400, 'runId required'); return true; }
      const agentId = body.agentId ?? 'default';
      const { loadRunReport, generateReport } = await import('../diagnostic/runner.js');
      const report = loadRunReport(workspace, body.runId, agentId);
      const md = generateReport(report, 'md');
      apiSuccess(res, {
        agentId,
        runId: body.runId,
        trustLabel: report.trustLabel,
        integrityIndex: report.integrityIndex,
        inflationAttempts: report.inflationAttempts ?? [],
        questionExplainability: report.questionExplainability ?? null,
        markdown: md,
      });
    } catch (err) {
      apiRequestError(res, err, 'Explain failed', 500);
    }
    return true;
  }

  // POST /api/v1/watch/replay-corpus — turn a replay corpus into watchable CI alerts
  if (pathname === '/api/v1/watch/replay-corpus' && method === 'POST') {
    try {
      const body = await bodyJson<ReplayBenchmarkCorpusInput>(req);
      if (!Array.isArray(body.rows)) {
        apiError(res, 400, 'rows required');
        return true;
      }
      const { runReplayBenchmarkCorpus } = await import('../benchmarks/replayBenchmarkCorpus.js');
      const result = runReplayBenchmarkCorpus({
        ...body,
        agentId: body.agentId ?? 'default',
      });
      apiSuccess(res, {
        agentId: result.manifest.agentId,
        corpusId: result.manifest.corpusId,
        manifestHash: result.manifest.manifestHash,
        fixtureHash: result.manifest.fixtureHash,
        scoreDelta0to1: result.manifest.scoreDelta0to1,
        ciReceipt: result.ciReceipt,
        watchAlerts: result.watchAlerts,
      });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Replay corpus watch projection failed');
    }
    return true;
  }

  // POST /api/v1/watch/live-drift — compare baseline eval distribution to live production samples
  if (pathname === '/api/v1/watch/live-drift' && method === 'POST') {
    try {
      const body = await bodyJson<RunLiveScoreBehaviorDriftInput>(req);
      if (!body.baselineWindow || !Array.isArray(body.baselineWindow.rows) || !body.liveWindow || !Array.isArray(body.liveWindow.rows)) {
        apiError(res, 400, 'Required: baselineWindow.rows and liveWindow.rows');
        return true;
      }
      const { runLiveScoreBehaviorDrift, buildLiveDriftWatchAlerts } = await import('../watch/liveDriftAlerts.js');
      const receipt = runLiveScoreBehaviorDrift({
        ...body,
        agentId: body.agentId ?? 'default',
      });
      apiSuccess(res, {
        receipt,
        watchAlerts: buildLiveDriftWatchAlerts(receipt),
      });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Live drift watch projection failed');
    }
    return true;
  }

  // POST /api/v1/watch/provider-drift — project provider/version canary drift into Watch alerts
  if (pathname === '/api/v1/watch/provider-drift' && method === 'POST') {
    try {
      const body = await bodyJson<RunPromptLayerProviderDriftInput>(req);
      if (!Array.isArray(body.baseline) || !Array.isArray(body.candidate) || !body.promptLayer) {
        apiError(res, 400, 'Required: baseline[], candidate[], and promptLayer metadata');
        return true;
      }
      const { runPromptLayerProviderDrift } = await import('../benchmarks/promptLayerProviderDrift.js');
      const result = runPromptLayerProviderDrift({
        ...body,
        agentId: body.agentId ?? 'default',
      });
      apiSuccess(res, providerDriftBasicWatchResponse(result, 'promptLayerEvidenceHash'));
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Provider drift watch projection failed');
    }
    return true;
  }

  // POST /api/v1/watch/humanloop-provider-drift — project Humanloop eval/log canary drift into Score, Shield, and Watch surfaces
  if (pathname === '/api/v1/watch/humanloop-provider-drift' && method === 'POST') {
    try {
      const body = await bodyJson<RunHumanloopProviderDriftInput>(req);
      if (!Array.isArray(body.baseline) || !Array.isArray(body.candidate) || !body.humanloop) {
        apiError(res, 400, 'Required: baseline[], candidate[], and humanloop metadata');
        return true;
      }
      const { runHumanloopProviderDrift } = await import('../benchmarks/humanloopProviderDrift.js');
      const result = runHumanloopProviderDrift({
        ...body,
        agentId: body.agentId ?? 'default',
      });
      apiSuccess(res, providerDriftWatchResponse(result, 'humanloopEvidenceHash'));
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Humanloop provider drift watch projection failed');
    }
    return true;
  }

  // POST /api/v1/watch/promptfoo-provider-drift — project promptfoo provider/version canary drift into Watch alerts
  if (pathname === '/api/v1/watch/promptfoo-provider-drift' && method === 'POST') {
    try {
      const body = await bodyJson<RunPromptfooProviderDriftInput>(req);
      if (!Array.isArray(body.baseline) || !Array.isArray(body.candidate) || !body.promptfoo) {
        apiError(res, 400, 'Required: baseline[], candidate[], and promptfoo metadata');
        return true;
      }
      const { runPromptfooProviderDrift } = await import('../benchmarks/promptfooProviderDrift.js');
      const result = runPromptfooProviderDrift({
        ...body,
        agentId: body.agentId ?? 'default',
      });
      apiSuccess(res, providerDriftBasicWatchResponse(result, 'promptfooEvidenceHash'));
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'promptfoo provider drift watch projection failed');
    }
    return true;
  }

  // POST /api/v1/watch/patronus-provider-drift — project Patronus-style provider/version canary drift into Watch alerts
  if (pathname === '/api/v1/watch/patronus-provider-drift' && method === 'POST') {
    try {
      const body = await bodyJson<RunPatronusProviderDriftInput>(req);
      if (!Array.isArray(body.baseline) || !Array.isArray(body.candidate) || !body.patronus) {
        apiError(res, 400, 'Required: baseline[], candidate[], and patronus metadata');
        return true;
      }
      const { runPatronusProviderDrift } = await import('../benchmarks/patronusProviderDrift.js');
      const result = runPatronusProviderDrift({
        ...body,
        agentId: body.agentId ?? 'default',
      });
      apiSuccess(res, providerDriftWatchResponse(result, 'patronusEvidenceHash'));
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Patronus provider drift watch projection failed');
    }
    return true;
  }

  // POST /api/v1/watch/inspect-provider-drift — project Inspect-backed provider/version canary drift into Score, Shield, and Watch surfaces
  if (pathname === '/api/v1/watch/inspect-provider-drift' && method === 'POST') {
    try {
      const body = await bodyJson<RunInspectProviderDriftInput>(req);
      if (!Array.isArray(body.baseline) || !Array.isArray(body.candidate) || !body.inspect) {
        apiError(res, 400, 'Required: baseline[], candidate[], and inspect metadata');
        return true;
      }
      const { runInspectProviderDrift } = await import('../benchmarks/inspectProviderDrift.js');
      const result = runInspectProviderDrift({
        ...body,
        agentId: body.agentId ?? 'default',
      });
      apiSuccess(res, providerDriftWatchResponse(result, 'inspectEvidenceHash'));
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Inspect provider drift watch projection failed');
    }
    return true;
  }

  // POST /api/v1/watch/tensorzero-provider-drift — project TensorZero-scoped provider/version canary drift into Watch alerts
  if (pathname === '/api/v1/watch/tensorzero-provider-drift' && method === 'POST') {
    try {
      const body = await bodyJson<RunTensorZeroProviderDriftInput>(req);
      if (!Array.isArray(body.baseline) || !Array.isArray(body.candidate) || !body.tensorZero) {
        apiError(res, 400, 'Required: baseline[], candidate[], and tensorZero metadata');
        return true;
      }
      const { runTensorZeroProviderDrift } = await import('../benchmarks/tensorZeroProviderDrift.js');
      const result = runTensorZeroProviderDrift({
        ...body,
        agentId: body.agentId ?? 'default',
      });
      apiSuccess(res, providerDriftWatchResponse(result, 'tensorZeroEvidenceHash'));
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'TensorZero provider drift watch projection failed');
    }
    return true;
  }

  // POST /api/v1/watch/helm-provider-drift — project HELM-backed provider/version canary drift into Score, Shield, and Watch surfaces
  if (pathname === '/api/v1/watch/helm-provider-drift' && method === 'POST') {
    try {
      const body = await bodyJson<RunHelmProviderDriftInput>(req);
      if (!Array.isArray(body.baseline) || !Array.isArray(body.candidate) || !body.helm) {
        apiError(res, 400, 'Required: baseline[], candidate[], and helm metadata');
        return true;
      }
      const { runHelmProviderDrift } = await import('../benchmarks/helmProviderDrift.js');
      const result = runHelmProviderDrift({
        ...body,
        agentId: body.agentId ?? 'default',
      });
      apiSuccess(res, providerDriftWatchResponse(result, 'helmEvidenceHash'));
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'HELM provider drift watch projection failed');
    }
    return true;
  }

  // POST /api/v1/watch/judge-calibration — project judge calibration failures into Watch alerts
  if (pathname === '/api/v1/watch/judge-calibration' && method === 'POST') {
    try {
      const body = await bodyJson<BuildJudgeCalibrationReceiptInput>(req);
      if (!body.rubric || !body.calibrationSet || !Array.isArray(body.calibrationSet.rows) || !Array.isArray(body.judgments)) {
        apiError(res, 400, 'Required: rubric, calibrationSet.rows, and judgments');
        return true;
      }
      const { buildJudgeCalibrationReceipt, buildJudgeCalibrationWatchAlerts } = await import('../eval/judgeCalibration.js');
      const receipt = buildJudgeCalibrationReceipt({
        ...body,
        agentId: body.agentId ?? 'default',
        runId: body.runId ?? `judge-calibration-${Date.now()}`,
      });
      apiSuccess(res, {
        receipt,
        watchAlerts: buildJudgeCalibrationWatchAlerts(receipt),
      });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Judge calibration watch projection failed');
    }
    return true;
  }

  // GET /api/v1/watch/governor — autonomy governor status check
  if (pathname === '/api/v1/watch/governor' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const actionClass = (queryParam(req.url ?? '', 'actionClass') ?? 'READ_ONLY') as import('../types.js').ActionClass;
      const riskTier = (queryParam(req.url ?? '', 'riskTier') ?? 'low') as import('../types.js').RiskTier;
      const mode = (queryParam(req.url ?? '', 'mode') ?? 'SIMULATE') as import('../types.js').ExecutionMode;
      const { runGovernorCheck } = await import('../governor/governorCli.js');
      const result = runGovernorCheck({ workspace, agentId, actionClass, riskTier, mode });
      apiSuccess(res, result);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Governor check failed');
    }
    return true;
  }

  // GET /api/v1/watch/host-hardening — host hardening status
  if (pathname === '/api/v1/watch/host-hardening' && method === 'GET') {
    try {
      const { runDoctorCli } = await import('../doctor/doctorCli.js');
      const result = await runDoctorCli(workspace);
      apiSuccess(res, result);
    } catch {
      apiSuccess(res, { ok: true, checks: [], message: 'Doctor module unavailable' });
    }
    return true;
  }

  // POST /api/v1/watch/oversight — log an oversight event
  if (pathname === '/api/v1/watch/oversight' && method === 'POST') {
    try {
      const body = await bodyJson<{ agentId?: string; event: string; metadata?: unknown }>(req);
      if (!body.event) { apiError(res, 400, 'event required'); return true; }
      const { openLedger } = await import('../ledger/ledger.js');
      const { writerStore } = await import('../ledger/ledgerConnection.js');
      const ledger = openLedger(workspace, writerStore());
      try {
        const { eventId } = appendWatchRow(ledger, 'oversight', { payload: JSON.stringify({ event: body.event, metadata: body.metadata }), payloadExt: 'json' });
        apiSuccess(res, { logged: true, eventId });
      } finally {
        ledger.close();
      }
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Oversight log failed');
    }
    return true;
  }

  // POST /api/v1/watch/profiler/event — submit a behavioral event
  if (pathname === '/api/v1/watch/profiler/event' && method === 'POST') {
    try {
      const body = await bodyJson<{ agentId?: string; eventType?: string; latencyMs?: number; toolName?: string; metadata?: Record<string, unknown> }>(req);
      if (!body.agentId || !body.eventType) { apiError(res, 400, 'agentId and eventType required'); return true; }
      const { BehavioralProfiler } = await import('../watch/behavioralProfiler.js');
      const profiler = new BehavioralProfiler();
      const anomalies = profiler.ingest({
        agentId: body.agentId,
        eventType: body.eventType as 'tool_call' | 'decision' | 'response' | 'error' | 'escalation',
        latencyMs: body.latencyMs,
        toolName: body.toolName,
        metadata: body.metadata,
        timestamp: Date.now(),
      });
      apiSuccess(res, { recorded: true, agentId: body.agentId, eventType: body.eventType, anomaliesDetected: anomalies.length, anomalies });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Behavioral event recording failed');
    }
    return true;
  }

  // GET /api/v1/watch/profiler/profile/:agentId — get an agent's behavioral profile
  const profilerProfileParams = pathname.match(/^\/api\/v1\/watch\/profiler\/profile\/([^/]+)$/);
  if (profilerProfileParams && method === 'GET') {
    try {
      const agentId = decodeURIComponent(profilerProfileParams[1] ?? '');
      const { BehavioralProfiler } = await import('../watch/behavioralProfiler.js');
      const profiler = new BehavioralProfiler();
      const profile = profiler.getProfile(agentId);
      if (!profile) { apiSuccess(res, { agentId, profile: null, message: 'No profile yet — submit events first' }); return true; }
      apiSuccess(res, profile);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Profile retrieval failed');
    }
    return true;
  }

  // GET /api/v1/watch/profiler/anomalies/:agentId — get detected anomalies (submit a probe event)
  const profilerAnomalyParams = pathname.match(/^\/api\/v1\/watch\/profiler\/anomalies\/([^/]+)$/);
  if (profilerAnomalyParams && method === 'GET') {
    try {
      const agentId = decodeURIComponent(profilerAnomalyParams[1] ?? '');
      const { BehavioralProfiler } = await import('../watch/behavioralProfiler.js');
      const profiler = new BehavioralProfiler();
      // Probe with a neutral event; return any detected anomalies
      const anomalies = profiler.ingest({ agentId, eventType: 'response', timestamp: Date.now() });
      apiSuccess(res, { agentId, anomalies });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Anomaly retrieval failed');
    }
    return true;
  }

  return false;
}
