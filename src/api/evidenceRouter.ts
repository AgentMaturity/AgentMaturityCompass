import { runHashHttpOptions } from "./runHashPublication.js";
/**
 * evidenceRouter.ts — Evidence lifecycle API routes.
 * Full parity with: amc evidence *, amc bundle *, amc ingest *
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { bodyJson, apiSuccess, apiError, apiRequestError, pathParam, queryParam } from './apiHelpers.js';
import { requestFile } from './requestFile.js';
import { basename, join, resolve } from 'node:path';
import { isRecordName } from '../utils/pathSafety.js';
import { readdirSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

export async function handleEvidenceRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  revalidateAuthority?: () => boolean,
  roles: ReadonlySet<string> = new Set(),
): Promise<boolean> {
  if (!pathname.startsWith('/api/v1/evidence')) return false;

  if (method === 'GET' && (pathname === "/api/v1/evidence/records" ||
    /^\/api\/v1\/evidence\/records\/[^/]+(\/check)?$/.test(pathname))) {
    const { handleRecordRead } = await import('./evidenceRecordsRouter.js');
    return handleRecordRead(pathname, req, res, workspace, roles);
  }

  // POST /api/v1/evidence/check — the whole check of the records, now. It changes no record, and one runs at a time.
  if (pathname === '/api/v1/evidence/check' && method === 'POST') {
    const [{ checkRecordsNow }, { lastChainCheck, recordCount }] = await Promise.all([import('../studio/recordChecks.js'), import('../evidence/chainCheck.js')]);
    await checkRecordsNow(workspace);
    apiSuccess(res, { chain: lastChainCheck(workspace), total: recordCount(workspace) });
    return true;
  }

  // GET /api/v1/evidence/status
  if (pathname === '/api/v1/evidence/status' && method === 'GET') {
    apiSuccess(res, { status: 'operational', module: 'evidence' });
    return true;
  }

  // GET /api/v1/evidence/list — list evidence files for agent
  if (pathname === '/api/v1/evidence/list' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const { getAgentPaths } = await import('../fleet/paths.js');
      const paths = getAgentPaths(workspace, agentId);
      // Evidence is stored in bundlesDir or a sibling evidence dir
      const bundlesDir = paths.bundlesDir;
      const runsDir = paths.runsDir;
      const files: Array<{ file: string; dir: string }> = [];
      if (existsSync(bundlesDir)) {
        readdirSync(bundlesDir).forEach(f => files.push({ file: f, dir: 'bundles' }));
      }
      if (existsSync(runsDir)) {
        readdirSync(runsDir).filter(f => f.endsWith('.json')).forEach(f => files.push({ file: f, dir: 'runs' }));
      }
      apiSuccess(res, { agentId, evidence: files, total: files.length });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Could not list evidence');
    }
    return true;
  }

  // GET /api/v1/evidence/gaps — evidence gaps for agent
  if (pathname === '/api/v1/evidence/gaps' && method === 'GET') {
    try {
      const { chosenAgentId } = await import('../fleet/chosenAgent.js');
      const agentId = chosenAgentId(workspace, queryParam(req.url ?? '', 'agentId'));
      const runId = queryParam(req.url ?? '', 'runId');
      const { loadRunReport } = await import('../diagnostic/runner.js');
      let report;
      if (runId) {
        report = loadRunReport(workspace, runId, agentId);
      } else {
        const { getAgentPaths } = await import('../fleet/paths.js');
        const paths = getAgentPaths(workspace, agentId);
        const { runFilesNewestFirst } = await import('../diagnostic/runReportResolution.js');
        const runs = runFilesNewestFirst(workspace, agentId);
        if (!runs.length) {
          const note = existsSync(paths.runsDir) ? {} : { note: 'No runs found' };
          apiSuccess(res, { agentId, gaps: [], total: 0, ...note }); return true;
        }
        report = loadRunReport(workspace, basename(runs[0]!, '.json'), agentId);
      }
      // evidenceGaps lives on the fleet report, not DiagnosticReport — derive from unsupportedClaimCount
      const gaps: string[] = [];
      if (report.unsupportedClaimCount > 0) {
        gaps.push(`${report.unsupportedClaimCount} unsupported claims detected`);
      }
      if (report.inflationAttempts?.length) {
        report.inflationAttempts.forEach((a: { questionId: string }) => gaps.push(`Inflation attempt: ${a.questionId}`));
      }
      apiSuccess(res, { agentId, runId: report.runId, gaps, total: gaps.length });
    } catch (err) {
      apiRequestError(res, err, 'Could not load evidence gaps', 500);
    }
    return true;
  }

  // GET /api/v1/evidence/episodes — list lifecycle episode records
  if (pathname === '/api/v1/evidence/episodes' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const limit = Number.parseInt(queryParam(req.url ?? '', 'limit') ?? '25', 10);
      const { listEpisodeRecords } = await import('../lifecycle/episodeRecord.js');
      const episodes = listEpisodeRecords({
        workspace,
        agentId,
        limit: Number.isFinite(limit) && limit > 0 ? limit : 25,
      });
      apiSuccess(res, { agentId, episodes, total: episodes.length });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Could not list episode records');
    }
    return true;
  }

  // GET /api/v1/evidence/episodes/:selector — inspect an episode by episode id, lifecycle id, or run id
  const episodeParams = pathParam(pathname, '/api/v1/evidence/episodes/:selector');
  if (episodeParams && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const redacted = queryParam(req.url ?? '', 'redacted') === 'true';
      const { loadEpisodeRecord, redactEpisodeRecord } = await import('../lifecycle/episodeRecord.js');
      const episode = loadEpisodeRecord({ workspace, agentId, selector: decodeURIComponent(episodeParams.selector!) });
      apiSuccess(res, redacted ? redactEpisodeRecord(episode) : episode);
    } catch (err) {
      apiError(res, 404, err instanceof Error ? err.message : 'Episode record not found');
    }
    return true;
  }

  // GET /api/v1/evidence/decisions — list decision receipts
  if (pathname === '/api/v1/evidence/decisions' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const limit = Number.parseInt(queryParam(req.url ?? '', 'limit') ?? '25', 10);
      const { listDecisionReceipts } = await import('../lifecycle/decisionReceipt.js');
      const receipts = listDecisionReceipts({
        workspace,
        agentId,
        limit: Number.isFinite(limit) && limit > 0 ? limit : 25,
      });
      apiSuccess(res, { agentId, receipts, total: receipts.length });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Could not list decision receipts');
    }
    return true;
  }

  // POST /api/v1/evidence/decisions/observe — update open decision receipts from a later full-score run
  if (pathname === '/api/v1/evidence/decisions/observe' && method === 'POST') {
    try {
      const body = await bodyJson<{ agentId?: string; runId: string }>(req);
      if (!body.runId) { apiError(res, 400, 'runId required'); return true; }
      const agentId = body.agentId ?? 'default';
      const { loadRunReport } = await import('../diagnostic/runner.js');
      const { observeDecisionOutcomes } = await import('../lifecycle/decisionReceipt.js');
      const report = loadRunReport(workspace, body.runId, agentId);
      const result = observeDecisionOutcomes({ workspace, agentId, report });
      apiSuccess(res, result);
    } catch (err) {
      apiRequestError(res, err, 'Could not observe decision outcomes', 500);
    }
    return true;
  }

  // GET /api/v1/evidence/decisions/:selector — inspect a decision receipt by receipt id or run id
  const decisionParams = pathParam(pathname, '/api/v1/evidence/decisions/:selector');
  if (decisionParams && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const { loadDecisionReceipt } = await import('../lifecycle/decisionReceipt.js');
      const receipt = loadDecisionReceipt({ workspace, agentId, selector: decodeURIComponent(decisionParams.selector!) });
      apiSuccess(res, receipt);
    } catch (err) {
      apiError(res, 404, err instanceof Error ? err.message : 'Decision receipt not found');
    }
    return true;
  }

  // GET /api/v1/evidence/observability — list component, experience, and decision observability records
  if (pathname === '/api/v1/evidence/observability' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const limit = Number.parseInt(queryParam(req.url ?? '', 'limit') ?? '25', 10);
      const { listObservabilityLaneRecords } = await import('../lifecycle/observabilityLane.js');
      const records = listObservabilityLaneRecords({
        workspace,
        agentId,
        limit: Number.isFinite(limit) && limit > 0 ? limit : 25,
      });
      apiSuccess(res, { agentId, records, total: records.length });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Could not list observability records');
    }
    return true;
  }

  // GET /api/v1/evidence/trace-indexes — list distilled trace failure indexes
  if (pathname === '/api/v1/evidence/trace-indexes' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const limit = Number.parseInt(queryParam(req.url ?? '', 'limit') ?? '25', 10);
      const redacted = queryParam(req.url ?? '', 'redacted') !== 'false';
      const { listTraceFailureIndexes } = await import('../watch/traceFailureIndex.js');
      const indexes = listTraceFailureIndexes({
        workspace,
        agentId,
        limit: Number.isFinite(limit) && limit > 0 ? limit : 25,
        redacted,
      });
      apiSuccess(res, { agentId, indexes, total: indexes.length });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Could not list trace failure indexes');
    }
    return true;
  }

  // GET /api/v1/evidence/trace-indexes/:selector — inspect an index by run, episode, or index id
  const traceIndexParams = pathParam(pathname, '/api/v1/evidence/trace-indexes/:selector');
  if (traceIndexParams && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const redacted = queryParam(req.url ?? '', 'redacted') !== 'false';
      const { loadTraceFailureIndex } = await import('../watch/traceFailureIndex.js');
      const index = loadTraceFailureIndex({
        workspace,
        agentId,
        selector: decodeURIComponent(traceIndexParams.selector!),
        redacted,
      });
      apiSuccess(res, index);
    } catch (err) {
      apiError(res, 404, err instanceof Error ? err.message : 'Trace failure index not found');
    }
    return true;
  }

  // GET /api/v1/evidence/failure-clusters — top recurring trace failure clusters
  if (pathname === '/api/v1/evidence/failure-clusters' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const limit = Number.parseInt(queryParam(req.url ?? '', 'limit') ?? '10', 10);
      const redacted = queryParam(req.url ?? '', 'redacted') !== 'false';
      const { topTraceFailureClusters } = await import('../watch/traceFailureIndex.js');
      const clusters = topTraceFailureClusters({
        workspace,
        agentId,
        limit: Number.isFinite(limit) && limit > 0 ? limit : 10,
        redacted,
      });
      apiSuccess(res, { agentId, clusters, total: clusters.length });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Could not list failure clusters');
    }
    return true;
  }

  // GET /api/v1/evidence/observability/:selector — inspect a component/experience/decision observability record
  const observabilityParams = pathParam(pathname, '/api/v1/evidence/observability/:selector');
  if (observabilityParams && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const redacted = queryParam(req.url ?? '', 'redacted') === 'true';
      const { loadObservabilityLaneRecord, redactObservabilityLaneRecord } = await import('../lifecycle/observabilityLane.js');
      const record = loadObservabilityLaneRecord({ workspace, agentId, selector: decodeURIComponent(observabilityParams.selector!) });
      apiSuccess(res, redacted ? redactObservabilityLaneRecord(record) : record);
    } catch (err) {
      apiError(res, 404, err instanceof Error ? err.message : 'Observability record not found');
    }
    return true;
  }

  // GET /api/v1/evidence/finding-proofs — list finding proof chains
  if (pathname === '/api/v1/evidence/finding-proofs' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const limit = Number.parseInt(queryParam(req.url ?? '', 'limit') ?? '50', 10);
      const { listFindingProofs } = await import('../lifecycle/findingProof.js');
      const proofs = listFindingProofs({
        workspace,
        agentId,
        limit: Number.isFinite(limit) && limit > 0 ? limit : 50,
      });
      apiSuccess(res, { agentId, proofs, total: proofs.length });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Could not list finding proofs');
    }
    return true;
  }

  // GET /api/v1/evidence/finding-proofs/:selector — inspect one proof by proof id, finding id, run id, or question id
  const findingProofParams = pathParam(pathname, '/api/v1/evidence/finding-proofs/:selector');
  if (findingProofParams && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const redacted = queryParam(req.url ?? '', 'redacted') === 'true';
      const { loadFindingProof, redactFindingProof } = await import('../lifecycle/findingProof.js');
      const proof = loadFindingProof({ workspace, agentId, selector: decodeURIComponent(findingProofParams.selector!) });
      apiSuccess(res, redacted ? redactFindingProof(proof) : proof);
    } catch (err) {
      apiError(res, 404, err instanceof Error ? err.message : 'Finding proof not found');
    }
    return true;
  }

  // GET /api/v1/evidence/lifecycle-receipts — list proposal/validation/commit/rollback/monitor receipts
  if (pathname === '/api/v1/evidence/lifecycle-receipts' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const limit = Number.parseInt(queryParam(req.url ?? '', 'limit') ?? '50', 10);
      const { listLifecycleChangeReceipts } = await import('../lifecycle/changeReceipt.js');
      const receipts = listLifecycleChangeReceipts({
        workspace,
        agentId,
        limit: Number.isFinite(limit) && limit > 0 ? limit : 50,
      });
      apiSuccess(res, { agentId, receipts, total: receipts.length });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Could not list lifecycle receipts');
    }
    return true;
  }

  // GET /api/v1/evidence/lifecycle-receipts/:selector — inspect receipt by receipt id, run id, or lifecycle id
  const lifecycleReceiptParams = pathParam(pathname, '/api/v1/evidence/lifecycle-receipts/:selector');
  if (lifecycleReceiptParams && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const redacted = queryParam(req.url ?? '', 'redacted') === 'true';
      const { loadLifecycleChangeReceipt, redactLifecycleChangeReceipt } = await import('../lifecycle/changeReceipt.js');
      const receipt = loadLifecycleChangeReceipt({ workspace, agentId, selector: decodeURIComponent(lifecycleReceiptParams.selector!) });
      apiSuccess(res, redacted ? redactLifecycleChangeReceipt(receipt) : receipt);
    } catch (err) {
      apiError(res, 404, err instanceof Error ? err.message : 'Lifecycle receipt not found');
    }
    return true;
  }

  // POST /api/v1/evidence/ingest — ingest evidence from content string
  if (pathname === '/api/v1/evidence/ingest' && method === 'POST') {
    try {
      const body = await bodyJson<{ agentId?: string; type: string; content: string; filename?: string }>(req);
      if (!body.type || !body.content) { apiError(res, 400, 'type and content required'); return true; }
      const agentId = body.agentId ?? 'default';
      // Write content to temp file, then ingest it
      const fileName = body.filename === undefined ? `evidence.${body.type === 'generic_json' ? 'json' : 'txt'}` : body.filename;
      if (!isRecordName(fileName)) {
        apiError(res, 400, 'filename must be a plain file name');
        return true;
      }
      const tmpDir = resolve(tmpdir(), `amc-ingest-${randomUUID()}`);
      const tmpFile = join(tmpDir, fileName);

      mkdirSync(tmpDir, { recursive: true });
      writeFileSync(tmpFile, body.content, 'utf8');
      const { ingestEvidence } = await import('../ingest/ingest.js');
      const result = ingestEvidence({
        workspace,
        agentId,
        inputPath: tmpDir,
        type: body.type as Parameters<typeof ingestEvidence>[0]['type'],
      });
      apiSuccess(res, { ingested: true, agentId, ...result }, 201);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Evidence ingest failed');
    }
    return true;
  }

  // POST /api/v1/evidence/collect — collect evidence from a path
  if (pathname === '/api/v1/evidence/collect' && method === 'POST') {
    try {
      const body = await bodyJson<{ agentId?: string; inputPath: string; type: string }>(req);
      if (!body.inputPath || !body.type) { apiError(res, 400, 'inputPath and type required'); return true; }
      const { ingestEvidence } = await import('../ingest/ingest.js');
      const result = ingestEvidence({
        workspace,
        agentId: body.agentId ?? 'default',
        inputPath: requestFile(workspace, body.inputPath, 'content'),
        type: body.type as Parameters<typeof ingestEvidence>[0]['type'],
      });
      apiSuccess(res, { collected: true, ...result }, 201);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Evidence collection failed');
    }
    return true;
  }

  // GET /api/v1/evidence/sessions — native agent sessions (CLI chats and runs) with the actions each took (UX-04).
  // GET /api/v1/evidence/sessions/<id>/export?format=json|html — one session for an auditor (UX-05). Read-only GETs:
  // every signed-in human role may call them (accessPolicy), and the file holds the signed record without message text.
  if (pathname === '/api/v1/evidence/sessions' && method === 'GET') {
    try {
      const { listAuditSessions } = await import('../evidence/sessionAudit.js');
      const url = req.url ?? '';
      res.setHeader('Cache-Control', 'no-store');
      apiSuccess(res, listAuditSessions(workspace, queryParam(url, 'agentId') ?? 'default', { limit: Number(queryParam(url, 'limit') ?? 20), cursor: queryParam(url, 'cursor') }));
    } catch (err) {
      // One session's broken record is a row of the list; this is the whole store failing its checks.
      const { SessionHistoryRefused } = await import('../session/sessionEventHistory.js');
      if (err instanceof SessionHistoryRefused) apiError(res, 409, `No session is listed: this workspace's evidence did not pass its checks (${err.code}). Run amc verify in this workspace for the detail.`);
      else apiError(res, 500, err instanceof Error ? err.message : 'Sessions could not be read');
    }
    return true;
  }
  if (method === "GET" && /^\/api\/v1\/evidence\/sessions\/[^/]+\/actions$/.test(pathname)) {
    const { handleActionRead } = await import("./evidenceRecordsRouter.js");
    return handleActionRead(pathname, req, res, workspace);
  }
  const sessionExport = pathname.match(/^\/api\/v1\/evidence\/sessions\/([^/]+)\/export$/);
  if (sessionExport && method === 'GET') {
    const format = queryParam(req.url ?? '', 'format') ?? 'json';
    if (format !== 'json' && format !== 'html') { apiError(res, 400, 'format must be json or html'); return true; }
    try {
      const { sessionAuditExport } = await import('../evidence/sessionAudit.js');
      const file = sessionAuditExport(workspace, decodeURIComponent(sessionExport[1]!), format);
      if (file.status !== 200) { apiError(res, file.status, file.error); return true; }
      res.writeHead(200, { 'Content-Type': file.contentType, 'Content-Disposition': `attachment; filename="${file.fileName}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
        ...(file.workspaceWarning === undefined ? {} : { 'X-AMC-Workspace-Notice': file.workspaceWarning }) });
      res.end(file.body);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'The session could not be exported');
    }
    return true;
  }

  // GET /api/v1/evidence/export — export evidence bundle
  if (pathname === '/api/v1/evidence/export' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
      const format = (queryParam(req.url ?? '', 'format') ?? 'json') as 'json' | 'csv';
      const { collectVerifierEvidence, renderVerifierEvidenceJson, renderVerifierEvidenceCsv } = await import('../evidence/index.js');
      const dataset = await collectVerifierEvidence({ workspace, agentId });
      if (format === 'csv') {
        const csv = renderVerifierEvidenceCsv(dataset);
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="evidence-${agentId}.csv"` });
        res.end(csv);
        return true;
      }
      apiSuccess(res, renderVerifierEvidenceJson(dataset));
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Evidence export failed');
    }
    return true;
  }

  // POST /api/v1/evidence/attest — attest an ingest session
  if (pathname === '/api/v1/evidence/attest' && method === 'POST') {
    try {
      const body = await bodyJson<{
        agentId?: string; ingestSessionId: string; attestedBy?: string; statement?: string; attesterSignature?: { keyId: string; sigB64: string };
      }>(req);
      if (!body.ingestSessionId) { apiError(res, 400, 'ingestSessionId required'); return true; }
      // An attestation names who vouches for the content; ATTESTED also needs a pinned third-party signature.
      if (!body.attestedBy || !body.statement) { apiError(res, 400, 'attestedBy and statement are required to attest'); return true; }
      const ingest = await import('../ingest/ingest.js');
      const { loadTrustContext } = await import('../trust/index.js');
      const input = {
        workspace,
        agentId: body.agentId ?? 'default',
        ingestSessionId: body.ingestSessionId,
        attestedBy: body.attestedBy,
        statement: body.statement,
        attesterSignature: body.attesterSignature,
        // The operator's trust lists from the AMC home, never from the request.
        trust: loadTrustContext(),
      };
      const result = revalidateAuthority ? await ingest.attestIngestSessionAsync(input, runHashHttpOptions(res, revalidateAuthority)) : ingest.attestIngestSession(input);
      apiSuccess(res, { attested: result.trustTier === 'ATTESTED', ...result });
    } catch (err) {
      if (res.headersSent) return true;
      apiError(res, 500, err instanceof Error ? err.message : 'Attestation failed');
    }
    return true;
  }

  // POST /api/v1/evidence/bundle — create portable bundle
  if (pathname === '/api/v1/evidence/bundle' && method === 'POST') {
    try {
      const body = await bodyJson<{ agentId?: string; runId?: string; outputPath?: string }>(req);
      const agentId = body.agentId ?? 'default';
      const { exportEvidenceBundle } = await import('../bundles/bundle.js');
      if (!body.runId) { apiError(res, 400, 'runId required for bundle'); return true; }
      const { getAgentPaths } = await import('../fleet/paths.js');
      const paths = getAgentPaths(workspace, agentId);
      const outFile = join(paths.bundlesDir, `${body.runId}.zip`);
      const result = exportEvidenceBundle({ workspace, agentId, runId: body.runId, outFile });
      apiSuccess(res, { bundled: true, agentId, ...result });
    } catch (err) {
      apiRequestError(res, err, 'Bundle creation failed', 500);
    }
    return true;
  }

  return false;
}
