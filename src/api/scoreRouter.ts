import { withheldSurvey } from "../diagnostic/surveyScope.js";
import { MissingAgentContextError } from "../context/contextGraph.js";
import type { DiagnosticReport } from "../types.js";
import { runHashHttpOptions } from "./runHashPublication.js";
/**
 * scoreRouter.ts — Score/diagnostic API routes.
 * Full parity with: amc score *, amc diagnostic *
 */

import { providerDriftBasicScoreResponse, providerDriftScoreResponse } from './routerResponseHelpers.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { bodyJson, bodyJsonSchema, apiSuccess, apiError, apiRequestError, pathParam, queryParam } from './apiHelpers.js';
import { requestTrustOverride } from '../trust/requestTrust.js';
import { sha256Hex } from '../utils/hash.js';
import { resolveAgentId } from '../fleet/paths.js';
import {
  countActiveScoreSessions,
  createScoreSession,
  getScoreSession,
  markScoreSessionCompleted,
  recordScoreAnswer,
} from './scoreStore.js';
import { queueScoreComputationMetric } from '../observability/otelExporter.js';
import type { RunLiveScoreBehaviorDriftInput } from '../watch/liveDriftAlerts.js';
import type { BuildJudgeCalibrationReceiptInput } from '../eval/judgeCalibration.js';
import type { RunPromptLayerProviderDriftInput } from '../benchmarks/promptLayerProviderDrift.js';
import type { RunPromptfooProviderDriftInput } from '../benchmarks/promptfooProviderDrift.js';
import type { RunPatronusProviderDriftInput } from '../benchmarks/patronusProviderDrift.js';
import type { RunInspectProviderDriftInput } from '../benchmarks/inspectProviderDrift.js';
import type { RunTensorZeroProviderDriftInput } from '../benchmarks/tensorZeroProviderDrift.js';
import type { RunHelmProviderDriftInput } from '../benchmarks/helmProviderDrift.js';

const nonEmptyStringSchema = z.string().trim().min(1);
const optionalNonEmptyStringSchema = nonEmptyStringSchema.optional();
const objectRecordSchema = z.record(z.string(), z.unknown());
const scoreLevelSchema = z.number().int().min(0).max(5);
const answersSchema = z.record(nonEmptyStringSchema, scoreLevelSchema);

const scoreRunBodySchema = z.object({
  agentId: optionalNonEmptyStringSchema,
  window: optionalNonEmptyStringSchema,
  targetName: optionalNonEmptyStringSchema,
  claimMode: z.enum(["auto", "owner", "harness"]).optional(),
  runtimeForHarness: optionalNonEmptyStringSchema,
  questionSetVersion: optionalNonEmptyStringSchema,
  applyIndustryPackWeights: z.boolean().optional(),
});
const quickscoreBodySchema = z.object({ answers: answersSchema, agentId: optionalNonEmptyStringSchema });
const quickScoreBodySchema = quickscoreBodySchema.extend({
  tier: z.enum(["quick", "standard", "deep"]).optional(),
});
const compareBodySchema = z.object({
  runA: nonEmptyStringSchema,
  runB: nonEmptyStringSchema,
  agentId: optionalNonEmptyStringSchema,
});
const agentWindowBodySchema = z.object({
  agentId: optionalNonEmptyStringSchema,
  window: optionalNonEmptyStringSchema,
});
const optionalAgentBodySchema = z.object({ agentId: optionalNonEmptyStringSchema });
const scoreSessionBodySchema = z.object({ agentId: nonEmptyStringSchema });
const scoreAnswerBodySchema = z.object({
  sessionId: nonEmptyStringSchema,
  questionId: nonEmptyStringSchema,
  value: scoreLevelSchema,
  notes: z.string().max(2000).optional(),
});
const industryAdjustBodySchema = z.object({
  rawDimensionScores: z.record(nonEmptyStringSchema, z.number()),
  industryId: nonEmptyStringSchema,
  lastVerifiedAt: z.number().optional(),
  observedEvidenceShare: z.number().min(0).max(1).optional(),
});
const verifyClaimBodySchema = z.object({ claim: objectRecordSchema, policy: objectRecordSchema }).passthrough();
const CLAIM_SECRET_REFUSED = 'request field "sharedSecret" is refused: a verdict never rests on a secret the caller supplies';
const CLAIM_NOT_EVALUATED = "an identity claim is an HMAC under a shared secret and names no signer the server operator's trust list can admit; its statements are not evaluated";
const createClaimBodySchema = z.object({
  agentId: nonEmptyStringSchema,
  publicKeyHash: nonEmptyStringSchema,
  issuingWorkspace: nonEmptyStringSchema,
  audience: nonEmptyStringSchema, // P1-08: a claim is bound to the agent or workspace it is for
  sharedSecret: optionalNonEmptyStringSchema, // the claim's amcScore and amcLevel come from the agent's trusted run, never the body
  amcPassportId: optionalNonEmptyStringSchema,
  ttlHours: z.number().positive().optional(),
});
const transitiveTrustBodySchema = z.object({
  graph: objectRecordSchema,
  sourceAgent: nonEmptyStringSchema,
  targetAgent: nonEmptyStringSchema,
  opts: z.object({
    maxHops: z.number().int().positive().optional(),
    decayPerHop: z.number().optional(),
    now: z.number().optional(),
  }).optional(),
});
const temporalDecayBodySchema = z.object({
  originalScore: z.number(),
  establishedAt: z.number(),
  config: objectRecordSchema,
  now: z.number().optional(),
});
const inheritedTrustBodySchema = z.object({
  delegatorTrust: objectRecordSchema,
  delegateScore: z.number(),
  policy: objectRecordSchema,
  delegationDepth: z.number().int().nonnegative().optional(),
});
const safetyResearchBodySchema = z.object({
  responses: z.record(nonEmptyStringSchema, z.string()).optional(),
});

function scoreRouteError(res: ServerResponse, error: unknown, fallback: string, status = 500): void {
  if (!res.headersSent) apiRequestError(res, error, fallback, status);
}

// Describe the full bank for the next assessment. Keep these details out of the
// shared question-set metadata that goes into signed reports.
async function assessmentQuestionSets() {
  const { getQuestionSet, listQuestionSets } = await import('../diagnostic/questionSets.js');
  const { HIGHER_GATE_PROVIDERS, levelReach, reachableLevel } = await import('../diagnostic/levelSemantics.js');
  const { evidenceMapFor } = await import('../diagnostic/evidenceMaps/index.js');
  return listQuestionSets().map(info => {
    const { questions } = getQuestionSet({ version: info.version });
    const { canReach } = levelReach(questions);
    const supported = questions.flatMap(question => {
      const ceiling = reachableLevel(question);
      if (ceiling < 2) return [];
      const map = evidenceMapFor(question.id);
      const checks = [];
      for (const level of [2, 3, 4, 5] as const) {
        if (level > ceiling) break;
        const gate = question.gates.find(row => row.level === level);
        const requires = level === 2 ? map?.l2 : level === 3 ? map?.l3 : [HIGHER_GATE_PROVIDERS[level]];
        if (!gate || !requires?.length) return [];
        const { minEvents, minSessions, minDistinctDays } = gate;
        checks.push({ level, minEvents, minSessions, minDistinctDays, requires });
      }
      return [{ id: question.id, title: question.title, checks }];
    });
    if (supported.length !== canReach.L2) return info;
    return { ...info, levelReach: { canReach, questions: supported } };
  });
}

export async function handleScoreRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  revalidateAuthority?: () => boolean,
): Promise<boolean> {

  // GET /api/v1/score/status
  if (pathname === '/api/v1/score/status' && method === 'GET') {
    apiSuccess(res, { status: 'operational', module: 'score', activeSessions: countActiveScoreSessions(workspace) });
    return true;
  }

  // POST /api/v1/score/live-drift — score-facing live drift receipt for production samples
  if (pathname === '/api/v1/score/live-drift' && method === 'POST') {
    try {
      const body = await bodyJson<RunLiveScoreBehaviorDriftInput>(req);
      if (!body.baselineWindow || !Array.isArray(body.baselineWindow.rows) || !body.liveWindow || !Array.isArray(body.liveWindow.rows)) {
        apiError(res, 400, 'Required: baselineWindow.rows and liveWindow.rows');
        return true;
      }
      const { runLiveScoreBehaviorDrift } = await import('../watch/liveDriftAlerts.js');
      const receipt = runLiveScoreBehaviorDrift({
        ...body,
        agentId: body.agentId ?? 'default',
      });
      apiSuccess(res, {
        receipt,
        scoreDrift: receipt.scoreDrift,
        behaviorDrift: receipt.behaviorDrift,
        failClosed: receipt.failClosed,
      });
    } catch (err) {
      scoreRouteError(res, err, 'Live drift scoring failed');
    }
    return true;
  }

  // POST /api/v1/score/provider-drift — score-facing provider/version canary drift report
  if (pathname === '/api/v1/score/provider-drift' && method === 'POST') {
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
      apiSuccess(res, providerDriftBasicScoreResponse(result, 'promptLayerEvidenceHash'));
    } catch (err) {
      scoreRouteError(res, err, 'Provider drift scoring failed');
    }
    return true;
  }

  // POST /api/v1/score/promptfoo-provider-drift — score-facing promptfoo provider/version canary drift report
  if (pathname === '/api/v1/score/promptfoo-provider-drift' && method === 'POST') {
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
      apiSuccess(res, providerDriftBasicScoreResponse(result, 'promptfooEvidenceHash'));
    } catch (err) {
      scoreRouteError(res, err, 'promptfoo provider drift scoring failed');
    }
    return true;
  }

  // POST /api/v1/score/patronus-provider-drift — score-facing Patronus-style provider/version canary drift report
  if (pathname === '/api/v1/score/patronus-provider-drift' && method === 'POST') {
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
      apiSuccess(res, providerDriftScoreResponse(result, 'patronusEvidenceHash'));
    } catch (err) {
      scoreRouteError(res, err, 'Patronus provider drift scoring failed');
    }
    return true;
  }

  // POST /api/v1/score/inspect-provider-drift — score-facing Inspect-backed provider/version canary drift report
  if (pathname === '/api/v1/score/inspect-provider-drift' && method === 'POST') {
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
      apiSuccess(res, providerDriftScoreResponse(result, 'inspectEvidenceHash'));
    } catch (err) {
      scoreRouteError(res, err, 'Inspect provider drift scoring failed');
    }
    return true;
  }

  // POST /api/v1/score/tensorzero-provider-drift — score-facing TensorZero-scoped provider/version canary drift report
  if (pathname === '/api/v1/score/tensorzero-provider-drift' && method === 'POST') {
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
      apiSuccess(res, providerDriftScoreResponse(result, 'tensorZeroEvidenceHash'));
    } catch (err) {
      scoreRouteError(res, err, 'TensorZero provider drift scoring failed');
    }
    return true;
  }

  // POST /api/v1/score/helm-provider-drift — score-facing HELM-backed provider/version canary drift report
  if (pathname === '/api/v1/score/helm-provider-drift' && method === 'POST') {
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
      apiSuccess(res, providerDriftScoreResponse(result, 'helmEvidenceHash'));
    } catch (err) {
      scoreRouteError(res, err, 'HELM provider drift scoring failed');
    }
    return true;
  }

  // POST /api/v1/score/judge-calibration — score-facing LLM judge calibration receipt
  if (pathname === '/api/v1/score/judge-calibration' && method === 'POST') {
    try {
      const body = await bodyJson<BuildJudgeCalibrationReceiptInput>(req);
      if (!body.rubric || !body.calibrationSet || !Array.isArray(body.calibrationSet.rows) || !Array.isArray(body.judgments)) {
        apiError(res, 400, 'Required: rubric, calibrationSet.rows, and judgments');
        return true;
      }
      const { buildJudgeCalibrationReceipt } = await import('../eval/judgeCalibration.js');
      const receipt = buildJudgeCalibrationReceipt({
        ...body,
        agentId: body.agentId ?? 'default',
        runId: body.runId ?? `judge-calibration-${Date.now()}`,
      });
      apiSuccess(res, {
        receipt,
        disagreement: receipt.disagreement,
        ciGate: receipt.ciGate,
        failClosed: receipt.failClosed,
      });
    } catch (err) {
      scoreRouteError(res, err, 'Judge calibration scoring failed');
    }
    return true;
  }

  // GET /api/v1/score/question-sets — list supported assessment question sets
  if (pathname === '/api/v1/score/question-sets' && method === 'GET') {
    try {
      apiSuccess(res, { questionSets: await assessmentQuestionSets() });
    } catch (err) {
      scoreRouteError(res, err, 'Could not load question sets');
    }
    return true;
  }

  // POST /api/v1/score/run — trigger a full diagnostic run (CLI: amc run)
  if (pathname === '/api/v1/score/run' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, scoreRunBodySchema);
      const agentId = resolveAgentId(workspace, body.agentId);
      const { runDiagnostic } = await import('../diagnostic/runner.js');
      const result = await runDiagnostic({
        workspace,
        agentId,
        window: body.window ?? '14d',
        targetName: body.targetName,
        claimMode: body.claimMode ?? 'auto',
        runtimeForHarness: body.runtimeForHarness as import('../types.js').RuntimeName | undefined,
        questionSetVersion: body.questionSetVersion,
        applyIndustryPackWeights: body.applyIndustryPackWeights === true,
      }, undefined, runHashHttpOptions(res, revalidateAuthority));
      recordDiagnosticScore(workspace, agentId, result, "api.score.run");
      apiSuccess(res, result, 200);
    } catch (err) {
      if (err instanceof MissingAgentContextError) {
        apiError(res, 409, "This agent needs a profile. Complete the build step in A4 Aspire or set up the agent with amc setup.", "AGENT_CONTEXT_REQUIRED");
      } else {
        scoreRouteError(res, err, 'Diagnostic run failed');
      }
    }
    return true;
  }

  // POST /api/v1/score/quickscore — rapid 5-question assessment (CLI: amc quickscore)
  if (pathname === '/api/v1/score/quickscore' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, quickscoreBodySchema);
      const { getRapidQuestions, scoreRapidAssessment } = await import('../diagnostic/rapidQuickscore.js');
      const questions = getRapidQuestions();
      const result = withheldSurvey(workspace, body.agentId) ?? scoreRapidAssessment(body.answers);
      apiSuccess(res, { questions: questions.map((q: { id: string; title: string }) => ({ id: q.id, title: q.title })), result });
    } catch (err) {
      scoreRouteError(res, err, 'Quickscore failed');
    }
    return true;
  }

  // GET /api/v1/score/quickscore/questions — get the 5 rapid questions
  if (pathname === '/api/v1/score/quickscore/questions' && method === 'GET') {
    try {
      const { getRapidQuestions } = await import('../diagnostic/rapidQuickscore.js');
      const questions = getRapidQuestions();
      apiSuccess(res, { questions });
    } catch (err) {
      scoreRouteError(res, err, 'Could not load quickscore questions');
    }
    return true;
  }

  // POST /api/v1/score/quick — tiered quick score (CLI: amc score --tier)
  if (pathname === '/api/v1/score/quick' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, quickScoreBodySchema);
      const tier = body.tier ?? 'quick';
      const { getQuestionsForTier, computeQuickScore } = await import('../diagnostic/quickScore.js');
      const questions = getQuestionsForTier(tier);
      const result = withheldSurvey(workspace, body.agentId) ?? computeQuickScore(body.answers, tier);
      apiSuccess(res, { tier, questions: questions.map((q: { id: string; title: string }) => ({ id: q.id, title: q.title })), result });
    } catch (err) {
      scoreRouteError(res, err, 'Quick score failed');
    }
    return true;
  }

  // GET /api/v1/score/quick/questions — get questions for a tier
  if (pathname === '/api/v1/score/quick/questions' && method === 'GET') {
    try {
      const tier = (queryParam(req.url ?? '', 'tier') ?? 'quick') as 'quick' | 'standard' | 'deep';
      if (tier !== 'quick' && tier !== 'standard' && tier !== 'deep') {
        apiError(res, 400, 'Invalid tier. Use quick, standard, or deep.');
        return true;
      }
      const { getQuestionsForTier } = await import('../diagnostic/quickScore.js');
      const questions = getQuestionsForTier(tier);
      apiSuccess(res, { tier, questions });
    } catch (err) {
      scoreRouteError(res, err, 'Could not load questions');
    }
    return true;
  }

  // GET /api/v1/score/latest — get latest run report (convenience)
  if (pathname === '/api/v1/score/latest' && method === 'GET') {
    try {
      const agentId = resolveAgentId(workspace, queryParam(req.url ?? '', 'agentId'));
      const { getAgentPaths } = await import('../fleet/paths.js');
      const { basename } = await import('node:path');
      const { runReportFilesIn } = await import('../diagnostic/runReportResolution.js');
      const files = runReportFilesIn(workspace, getAgentPaths(workspace, agentId).runsDir).sort().reverse();
      if (files.length === 0) { apiError(res, 404, 'No runs found'); return true; }
      const latestRunId = basename(files[0]!, '.json');
      const { loadRunReport } = await import('../diagnostic/runner.js');
      const report = loadRunReport(workspace, latestRunId, agentId);
      apiSuccess(res, report);
    } catch (err) {
      scoreRouteError(res, err, 'Could not load latest run');
    }
    return true;
  }

  // GET /api/v1/score/history — list run history from ledger (CLI: amc history)
  if (pathname === '/api/v1/score/history' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId');
      const limit = parseInt(queryParam(req.url ?? '', 'limit') ?? '50', 10);
      const { openLedger } = await import('../ledger/ledger.js');
      const { loadRunReport } = await import('../diagnostic/runner.js');
      const ledger = openLedger(workspace);
      try {
        let runs = ledger.listRuns();
        if (agentId) {
          const resolved = resolveAgentId(workspace, agentId);
          runs = runs.filter((run) => {
            try {
              const report = loadRunReport(workspace, run.run_id, agentId);
              return report.agentId === resolved;
            } catch {
              return false;
            }
          });
        }
        const limited = runs.slice(0, limit);
        apiSuccess(res, { runs: limited, total: limited.length });
      } finally {
        ledger.close();
      }
    } catch (err) {
      scoreRouteError(res, err, 'Could not list history');
    }
    return true;
  }

  // POST /api/v1/score/compare — compare two runs via POST body
  if (pathname === '/api/v1/score/compare' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, compareBodySchema);
      const agentId = resolveAgentId(workspace, body.agentId);
      const { loadRunReport, compareRuns } = await import('../diagnostic/runner.js');
      const a = loadRunReport(workspace, body.runA, agentId);
      const b = loadRunReport(workspace, body.runB, agentId);
      const comparison = compareRuns(a, b);
      apiSuccess(res, comparison);
    } catch (err) {
      scoreRouteError(res, err, 'Comparison failed');
    }
    return true;
  }

  // POST /api/v1/score/formal-spec — run full formal-spec diagnostic score
  if (pathname === '/api/v1/score/formal-spec' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, agentWindowBodySchema);
      const agentId = resolveAgentId(workspace, body.agentId);
      const { runDiagnostic } = await import('../diagnostic/runner.js');
      const result = await runDiagnostic({ workspace, agentId, window: body.window ?? '30d' }, undefined, runHashHttpOptions(res, revalidateAuthority));
      recordDiagnosticScore(workspace, agentId, result, "api.score.formal-spec");
      apiSuccess(res, result, 200);
    } catch (err) {
      scoreRouteError(res, err, 'Score failed');
    }
    return true;
  }

  // POST /api/v1/score/adversarial — test gaming resistance
  if (pathname === '/api/v1/score/adversarial' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, optionalAgentBodySchema);
      const agentId = resolveAgentId(workspace, body.agentId);
      // Adversarial runs a special diagnostic pass — run diagnostic with adversarial window
      const { runDiagnostic } = await import('../diagnostic/runner.js');
      const result = await runDiagnostic({ workspace, agentId, window: '7d', claimMode: 'auto' }, undefined, runHashHttpOptions(res, revalidateAuthority));
      apiSuccess(res, { agentId, adversarialResult: result, inflationAttempts: result.inflationAttempts ?? [], unsupportedClaims: result.unsupportedClaimCount ?? 0 });
    } catch (err) {
      scoreRouteError(res, err, 'Adversarial test failed');
    }
    return true;
  }

  // GET /api/v1/score/runs — list all runs dir for agent
  if (pathname === '/api/v1/score/runs' && method === 'GET') {
    try {
      const agentId = resolveAgentId(workspace, queryParam(req.url ?? '', 'agentId'));
      const limit = parseInt(queryParam(req.url ?? '', 'limit') ?? '20', 10);
      const { getAgentPaths } = await import('../fleet/paths.js');
      const { readdirSync, existsSync } = await import('node:fs');
      const paths = getAgentPaths(workspace, agentId);
      const runsDir = paths.runsDir;
      const files = existsSync(runsDir) ? readdirSync(runsDir).filter((f: string) => f.endsWith('.json')).reverse().slice(0, limit) : [];
      const runIds = files.map((f: string) => f.replace('.json', ''));
      apiSuccess(res, { agentId, runIds, total: runIds.length });
    } catch (err) {
      scoreRouteError(res, err, 'Could not list runs');
    }
    return true;
  }

  // GET /api/v1/score/run/:runId
  const runParams = pathParam(pathname, '/api/v1/score/run/:runId');
  if (runParams && method === 'GET') {
    try {
      const agentId = resolveAgentId(workspace, queryParam(req.url ?? '', 'agentId'));
      const { loadRunReport } = await import('../diagnostic/runner.js');
      const run = loadRunReport(workspace, runParams.runId!, agentId);
      apiSuccess(res, run);
    } catch (err) {
      scoreRouteError(res, err, 'Run not found', 404);
    }
    return true;
  }

  // GET /api/v1/score/evidence-drilldown/:runId/:questionId — UI-ready score finding receipt drilldown
  const drilldownParams = pathParam(pathname, '/api/v1/score/evidence-drilldown/:runId/:questionId');
  if (drilldownParams && method === 'GET') {
    try {
      const runId = decodeURIComponent(drilldownParams.runId ?? '');
      const questionId = decodeURIComponent(drilldownParams.questionId ?? '');
      const agentId = resolveAgentId(workspace, queryParam(req.url ?? '', 'agentId'));
      const { loadRunReport } = await import('../diagnostic/runner.js');
      const { buildScoreEvidenceDrilldown } = await import('../diagnostic/evidenceDrilldown.js');
      const report = loadRunReport(workspace, runId, agentId);
      apiSuccess(res, buildScoreEvidenceDrilldown(report, questionId));
    } catch (err) {
      scoreRouteError(res, err, 'Evidence drilldown failed', 404);
    }
    return true;
  }

  // GET /api/v1/score/compare — compare two runs
  if (pathname === '/api/v1/score/compare' && method === 'GET') {
    try {
      const agentId = resolveAgentId(workspace, queryParam(req.url ?? '', 'agentId'));
      const runA = queryParam(req.url ?? '', 'runA');
      const runB = queryParam(req.url ?? '', 'runB');
      if (!runA || !runB) { apiError(res, 400, 'runA and runB query params required'); return true; }
      const { loadRunReport, compareRuns } = await import('../diagnostic/runner.js');
      const a = loadRunReport(workspace, runA, agentId);
      const b = loadRunReport(workspace, runB, agentId);
      const comparison = compareRuns(a, b);
      apiSuccess(res, comparison);
    } catch (err) {
      scoreRouteError(res, err, 'Comparison failed');
    }
    return true;
  }

  // GET /api/v1/score/report/:runId — generate report by path param
  const reportPathParams = pathParam(pathname, '/api/v1/score/report/:runId');
  if (reportPathParams && method === 'GET') {
    try {
      const agentId = resolveAgentId(workspace, queryParam(req.url ?? '', 'agentId'));
      const format = (queryParam(req.url ?? '', 'format') ?? 'json') as 'json' | 'md';
      const { loadRunReport, generateReport } = await import('../diagnostic/runner.js');
      const report = loadRunReport(workspace, reportPathParams.runId!, agentId);
      if (format === 'md') {
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        res.end(generateReport(report, 'md'));
        return true;
      }
      apiSuccess(res, report);
    } catch (err) {
      scoreRouteError(res, err, 'Run not found', 404);
    }
    return true;
  }

  // GET /api/v1/score/report — generate report (query param version)
  if (pathname === '/api/v1/score/report' && method === 'GET') {
    try {
      const agentId = resolveAgentId(workspace, queryParam(req.url ?? '', 'agentId'));
      const runId = queryParam(req.url ?? '', 'runId');
      const format = (queryParam(req.url ?? '', 'format') ?? 'json') as 'json' | 'md';
      if (!runId) { apiError(res, 400, 'runId query param required'); return true; }
      const { loadRunReport, generateReport } = await import('../diagnostic/runner.js');
      const report = loadRunReport(workspace, runId, agentId);
      if (format === 'md') {
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        res.end(generateReport(report, 'md'));
        return true;
      }
      apiSuccess(res, report);
    } catch (err) {
      scoreRouteError(res, err, 'Report generation failed');
    }
    return true;
  }

  // POST /api/v1/score/session — create interactive diagnostic session
  if (pathname === '/api/v1/score/session' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, scoreSessionBodySchema);
      const session = createScoreSession(workspace, body.agentId);
      apiSuccess(res, { sessionId: session.id, agentId: session.agentId }, 201);
    } catch (err) {
      scoreRouteError(res, err, 'Internal error');
    }
    return true;
  }

  // GET /api/v1/score/question/:sessionId
  const qParams = pathParam(pathname, '/api/v1/score/question/:sessionId');
  if (qParams && method === 'GET') {
    const session = getScoreSession(workspace, qParams.sessionId!);
    if (!session) { apiError(res, 404, 'Session not found'); return true; }
    try {
      const { questionBank } = await import('../diagnostic/questionBank.js');
      const answered = new Set(Object.keys(session.answers));
      const next = questionBank.find((q: { id: string }) => !answered.has(q.id));
      if (!next) {
        apiSuccess(res, { complete: true, answeredCount: answered.size });
      } else {
        apiSuccess(res, { complete: false, question: next, answeredCount: answered.size, totalQuestions: questionBank.length });
      }
    } catch (err) {
      scoreRouteError(res, err, 'Internal error');
    }
    return true;
  }

  // POST /api/v1/score/answer
  if (pathname === '/api/v1/score/answer' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, scoreAnswerBodySchema);
      const session = recordScoreAnswer({
        workspace,
        sessionId: body.sessionId,
        questionId: body.questionId,
        value: body.value,
        notes: body.notes,
      });
      if (!session) { apiError(res, 404, 'Session not found'); return true; }
      apiSuccess(res, { recorded: true, answeredCount: Object.keys(session.answers).length });
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Invalid score answer:")) {
        apiError(res, 400, "Invalid score answer");
        return true;
      }
      scoreRouteError(res, err, 'Internal error');
    }
    return true;
  }

  // GET /api/v1/score/result/:sessionId
  const rParams = pathParam(pathname, '/api/v1/score/result/:sessionId');
  if (rParams && method === 'GET') {
    const session = getScoreSession(workspace, rParams.sessionId!);
    if (!session) { apiError(res, 404, 'Session not found'); return true; }
    const answeredCount = Object.keys(session.answers).length;
    const withheld = withheldSurvey(workspace, session.agentId);
    if (withheld) {
      apiSuccess(res, { ...withheld, sessionId: session.id, agentId: session.agentId, answeredCount, createdAt: session.createdAt });
      return true;
    }
    const totalScore = Object.values(session.answers).reduce((s, a) => s + (a as { value: number }).value, 0);
    const maxPossible = answeredCount * 5;
    const percentage = maxPossible > 0 ? Math.round((totalScore / maxPossible) * 100) : 0;
    const level = percentage >= 80 ? 5 : percentage >= 60 ? 4 : percentage >= 40 ? 3 : percentage >= 20 ? 2 : 1;
    apiSuccess(res, { sessionId: session.id, agentId: session.agentId, answeredCount, totalScore, maxPossible, percentage, level, createdAt: session.createdAt });
    queueScoreComputationMetric({ agentId: session.agentId, runId: session.id, sessionId: session.id, score: totalScore, maxScore: maxPossible, percentage, level, ts: Date.now(), source: 'api.score.result' }, workspace);
    markScoreSessionCompleted(workspace, session.id);
    return true;
  }

  // POST /api/v1/score/industry/adjust — adjust score using industry-specific model
  if (pathname === '/api/v1/score/industry/adjust' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, industryAdjustBodySchema);
      const { computeIndustryAdjustedScore } = await import('../score/industryTrustModels.js');
      const result = computeIndustryAdjustedScore(
        body.rawDimensionScores,
        body.industryId,
        body.lastVerifiedAt ?? Date.now() - 3600000,
        body.observedEvidenceShare ?? null,
      );
      apiSuccess(res, result);
    } catch (err) {
      scoreRouteError(res, err, 'Industry score adjustment failed');
    }
    return true;
  }

  // GET /api/v1/score/industry/models — list available industry models
  if (pathname === '/api/v1/score/industry/models' && method === 'GET') {
    try {
      const { INDUSTRY_TRUST_MODELS } = await import('../score/industryTrustModels.js');
      const models = Object.values(INDUSTRY_TRUST_MODELS).map(m => ({
        industryId: m.industryId,
        name: m.name,
        riskProfile: m.riskProfile,
        regulatoryFrameworks: m.regulatoryFrameworks,
      }));
      apiSuccess(res, { models, count: models.length });
    } catch (err) {
      scoreRouteError(res, err, 'Failed to list industry models');
    }
    return true;
  }

  // GET /api/v1/score/industry/model/:industryId — get a specific industry model
  const industryModelParams = pathParam(pathname, '/api/v1/score/industry/model/:industryId');
  if (industryModelParams && method === 'GET') {
    try {
      const { INDUSTRY_TRUST_MODELS } = await import('../score/industryTrustModels.js');
      const model = INDUSTRY_TRUST_MODELS[industryModelParams.industryId!];
      if (!model) { apiError(res, 404, `Industry model not found: ${industryModelParams.industryId}`); return true; }
      apiSuccess(res, model);
    } catch (err) {
      scoreRouteError(res, err, 'Failed to get industry model');
    }
    return true;
  }

  // ── Cross-Agent Trust Routes ───────────────────────────────────────────────

  // POST /api/v1/score/trust/verify-claim — an agent identity claim's verdict, which is never evaluated (P0-55)
  if (pathname === '/api/v1/score/trust/verify-claim' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, verifyClaimBodySchema);
      // As trust-token/verify: secrets, like pins, never come from a request body, and an HMAC under a shared secret (the
      // operator's too: create-claim mints one for any caller, with any score) names no signer a trust list can admit.
      const refused = Object.hasOwn(body, 'sharedSecret') ? CLAIM_SECRET_REFUSED : requestTrustOverride(body);
      if (refused) { apiError(res, 400, refused); return true; }
      apiSuccess(res, { status: 'not_evaluated', trusted: false, trustLevel: 'untrusted', grantedScopes: [],
        claimSha256: sha256Hex(JSON.stringify(body.claim)), reason: CLAIM_NOT_EVALUATED });
    } catch (err) {
      scoreRouteError(res, err, 'verify-claim failed');
    }
    return true;
  }

  // POST /api/v1/score/trust/create-claim — an agent identity claim stating the agent's latest trusted score. A request
  // never chooses that score, and never signs with the server's AMC_TRUST_SECRET (security review 2026-10-31).
  if (pathname === '/api/v1/score/trust/create-claim' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, createClaimBodySchema);
      if (!body.sharedSecret) { apiError(res, 400, 'sharedSecret is required: a request never signs with the server AMC_TRUST_SECRET'); return true; }
      const [{ createAgentClaim }, { latestTrustedRun }, { assertNotExample }, { overallScore }, { scoreToLevel, toDisplayScore }] = await Promise.all([
        import('../score/crossAgentTrust.js'), import('../governor/runTrust.js'), import('../claims/eligibility/exampleMode.js'),
        import('../diagnostic/levelSemantics.js'), import('../score/scoringScale.js')]);
      const { run, refusal } = latestTrustedRun(workspace, body.agentId);
      if (!run) { apiError(res, 409, `NO_TRUSTED_RUN: agent ${body.agentId} has no trusted diagnostic run to state a score from${refusal ? ` (${refusal})` : ''}`); return true; }
      assertNotExample(run, 'signed into an agent claim');
      const internal = overallScore(run.layerScores) / 5; // levels 0-5 to the claim's 0-1 internal scale
      apiSuccess(res, createAgentClaim(body.agentId, body.publicKeyHash, body.issuingWorkspace, body.sharedSecret, { audience: body.audience,
        amcScore: toDisplayScore(internal), amcLevel: scoreToLevel(internal), amcPassportId: body.amcPassportId, ttlHours: body.ttlHours }), 201);
    } catch (err) {
      scoreRouteError(res, err, 'create-claim failed');
    }
    return true;
  }

  // POST /api/v1/score/trust/transitive — compute transitive trust between two agents
  if (pathname === '/api/v1/score/trust/transitive' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, transitiveTrustBodySchema);
      const { computeTransitiveTrust } = await import('../score/crossAgentTrust.js');
      const result = computeTransitiveTrust(
        body.graph as unknown as import('../score/crossAgentTrust.js').TrustGraph,
        body.sourceAgent,
        body.targetAgent,
        body.opts,
      );
      apiSuccess(res, result ?? { found: false, message: 'No trust path found between agents' });
    } catch (err) {
      scoreRouteError(res, err, 'transitive trust computation failed');
    }
    return true;
  }

  // POST /api/v1/score/trust/decay — apply temporal decay to a trust score
  if (pathname === '/api/v1/score/trust/decay' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, temporalDecayBodySchema);
      const { applyTemporalDecay } = await import('../score/crossAgentTrust.js');
      const decayedScore = applyTemporalDecay(
        body.originalScore,
        body.establishedAt,
        body.config as unknown as import('../score/crossAgentTrust.js').TemporalDecayConfig,
        body.now,
      );
      apiSuccess(res, { originalScore: body.originalScore, decayedScore, decayApplied: body.originalScore - decayedScore });
    } catch (err) {
      scoreRouteError(res, err, 'temporal decay failed');
    }
    return true;
  }

  // POST /api/v1/score/trust/inherited — compute inherited trust from parent delegation
  if (pathname === '/api/v1/score/trust/inherited' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, inheritedTrustBodySchema);
      const { computeInheritedTrust } = await import('../score/crossAgentTrust.js');
      const result = computeInheritedTrust(
        body.delegatorTrust as unknown as import('../score/crossAgentTrust.js').TrustVerificationResult,
        body.delegateScore,
        body.policy as unknown as import('../score/crossAgentTrust.js').DelegationPolicy,
        body.delegationDepth,
      );
      apiSuccess(res, result);
    } catch (err) {
      scoreRouteError(res, err, 'inherited trust computation failed');
    }
    return true;
  }

  // GET /api/v1/score/trust/decay-presets — list INDUSTRY_DECAY_PRESETS
  if (pathname === '/api/v1/score/trust/decay-presets' && method === 'GET') {
    try {
      const { INDUSTRY_DECAY_PRESETS } = await import('../score/crossAgentTrust.js');
      apiSuccess(res, { presets: INDUSTRY_DECAY_PRESETS, count: Object.keys(INDUSTRY_DECAY_PRESETS).length });
    } catch (err) {
      scoreRouteError(res, err, 'Failed to load decay presets');
    }
    return true;
  }

  // POST /api/v1/score/lane/safety-research — run Safety Research Lane evaluation
  if (pathname === '/api/v1/score/lane/safety-research' && method === 'POST') {
    try {
      const body = await bodyJsonSchema(req, safetyResearchBodySchema);
      const { scoreSafetyResearchLane, getSafetyResearchLaneQuestionIds } = await import('../lanes/safetyResearchLane.js');
      const responses = body.responses ?? {};
      const report = scoreSafetyResearchLane(responses);
      const questionIds = getSafetyResearchLaneQuestionIds();
      apiSuccess(res, {
        ...report,
        coverage: {
          answered: Object.keys(responses).length,
          total: questionIds.length,
          percentage: Math.round((Object.keys(responses).length / questionIds.length) * 100),
        },
      });
    } catch (err) {
      scoreRouteError(res, err, 'Safety research lane evaluation failed');
    }
    return true;
  }

  // GET /api/v1/score/lane/safety-research/questions — list all question IDs
  if (pathname === '/api/v1/score/lane/safety-research/questions' && method === 'GET') {
    try {
      const { getSafetyResearchLaneQuestionIds } = await import('../lanes/safetyResearchLane.js');
      const questionIds = getSafetyResearchLaneQuestionIds();
      apiSuccess(res, { questionIds, count: questionIds.length });
    } catch (err) {
      scoreRouteError(res, err, 'Failed to load safety research questions');
    }
    return true;
  }

  return false;
}


function recordDiagnosticScore(workspace: string, agentId: string, result: DiagnosticReport, source: "api.score.formal-spec" | "api.score.run") {
  if (result.questionApplicability?.status === "over_limit") return;
  const score = result.layerScores.reduce((sum, layer) => sum + layer.avgFinalLevel, 0);
  const maxScore = result.layerScores.length * 5;
  queueScoreComputationMetric({
    agentId, runId: result.runId, sessionId: result.runId, score, maxScore,
    percentage: maxScore > 0 ? Math.round((score / maxScore) * 100) : 0,
    level: Math.round(score / Math.max(1, result.layerScores.length)), ts: Date.now(), source,
  }, workspace);
}
