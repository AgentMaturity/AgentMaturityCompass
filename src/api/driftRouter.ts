/**
 * driftRouter.ts — Drift/regression detection, freeze, and alerts API routes.
 * Full parity with: amc drift *, amc freeze *, amc alerts *
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { KeyProviderError } from '../keys/provider.js';
import { initAlertsConfigAsync, NoAlertChannelError } from '../drift/alerts.js';
import { bodyJson, apiSuccess, apiError, queryParam } from './apiHelpers.js';

/** The answer to a failed freeze lift, shared by the drift and fleet lift routes: a refused agent (FreezeLiftRefused) gets 403 in words. */
export function answerFreezeLiftError(res: ServerResponse, err: unknown, checked: boolean): void {
  if (res.headersSent) return;
  if ((err as { code?: unknown } | null)?.code === 'PERSON_REQUIRED') { apiError(res, 403, (err as Error).message); return; }
  apiError(res, checked && err instanceof KeyProviderError ? err.status : 500,
    checked ? err instanceof KeyProviderError ? err.code : 'Freeze lift failed' : err instanceof Error ? err.message : 'Freeze lift failed');
}

export function answerFreezeUnavailable(res: ServerResponse): void {
  apiError(res, 503, "The execution pause could not be checked. Verify the signed incidents before continuing.", "FREEZE_UNAVAILABLE");
}

export async function handleDriftRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  revalidateAuthority?: () => boolean
): Promise<boolean> {
  if (!pathname.startsWith('/api/v1/drift')) return false;

  // POST /api/v1/drift/check — run drift detection
  if (pathname === '/api/v1/drift/check' && method === 'POST') {
    try {
      const body = await bodyJson<{ agentId?: string; against?: 'previous' }>(req);
      const drift = await import('../drift/driftCli.js');
      const input = { workspace, agentId: body.agentId, against: body.against ?? 'previous' as const };
      const guard = () => { if (!revalidateAuthority?.()) { if (!res.headersSent) apiError(res, 403, 'Current authority no longer permits this operation'); throw new Error('Current authority no longer permits this operation'); } };
      if (revalidateAuthority !== undefined) guard();
      const result = revalidateAuthority === undefined ? await drift.driftCheckCli(input) : await drift.driftCheckCliForAuthority(input, guard);
      apiSuccess(res, result);
    } catch (err) {
      if (!res.headersSent) apiError(res, revalidateAuthority !== undefined && err instanceof KeyProviderError ? err.status : 500,
        revalidateAuthority !== undefined ? err instanceof KeyProviderError ? err.code : 'Drift check failed' : err instanceof Error ? err.message : 'Drift check failed');
    }
    return true;
  }

  // GET /api/v1/drift/report — drift/regression markdown report
  if (pathname === '/api/v1/drift/report' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId');
      const format = (queryParam(req.url ?? '', 'format') ?? 'json') as 'json' | 'md';
      const { driftReportCli } = await import('../drift/driftCli.js');
      const report = await driftReportCli({ workspace, agentId });
      if (format === 'md') {
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
        res.end(report.markdown);
        return true;
      }
      apiSuccess(res, { markdown: report.markdown });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Drift report failed');
    }
    return true;
  }

  // GET /api/v1/drift/summary — last drift check summary
  if (pathname === '/api/v1/drift/summary' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId');
      const { lastDriftCheckSummary } = await import('../drift/driftDetector.js');
      const summary = lastDriftCheckSummary(workspace, agentId);
      apiSuccess(res, summary);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Drift summary failed');
    }
    return true;
  }

  // GET /api/v1/drift/freeze/status — execution freeze status
  if (pathname === '/api/v1/drift/freeze/status' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId');
      const { freezeStatusCli } = await import('../drift/driftCli.js');
      const status = freezeStatusCli({ workspace, agentId });
      apiSuccess(res, status);
    } catch {
      answerFreezeUnavailable(res);
    }
    return true;
  }

  // POST /api/v1/drift/freeze/lift — lift execution freeze
  if (pathname === '/api/v1/drift/freeze/lift' && method === 'POST') {
    try {
      const body = await bodyJson<{ agentId: string; incidentId: string; reason: string }>(req);
      if (!body.agentId || !body.incidentId || !body.reason) {
        apiError(res, 400, 'Required: agentId, incidentId, reason');
        return true;
      }
      const drift = await import('../drift/driftCli.js');
      const input = { workspace, agentId: body.agentId, incidentId: body.incidentId, reason: body.reason };
      const guard = () => { if (!revalidateAuthority?.()) { if (!res.headersSent) apiError(res, 403, 'Current authority no longer permits this operation'); throw new Error('Current authority no longer permits this operation'); } };
      if (revalidateAuthority !== undefined) guard();
      const result = revalidateAuthority === undefined ? drift.freezeLiftCli(input) : await drift.freezeLiftCliForAuthority(input, guard);
      apiSuccess(res, { lifted: true, ...result });
    } catch (err) {
      answerFreezeLiftError(res, err, revalidateAuthority !== undefined);
    }
    return true;
  }

  // POST /api/v1/drift/alerts/init — initialize alerts config
  if (pathname === '/api/v1/drift/alerts/init' && method === 'POST') {
    try {
      const guard = () => { if (!revalidateAuthority?.()) { if (!res.headersSent) apiError(res, 403, 'Current authority no longer permits this operation'); throw new Error('Current authority no longer permits this operation'); } };
      const result = await initAlertsConfigAsync(workspace, revalidateAuthority === undefined ? undefined : guard);
      apiSuccess(res, { initialized: true, ...result });
    } catch (err) {
      if (!res.headersSent && (err as { code?: unknown })?.code === "DRIFT_SETUP_CONFLICT") {
        apiError(res, 409, "This workspace has existing drift rules or needs recovery. Reload and check their signed history.", "DRIFT_SETUP_CONFLICT");
        return true;
      }
      if (!res.headersSent) apiError(res, revalidateAuthority !== undefined && err instanceof KeyProviderError ? err.status : 500,
        revalidateAuthority !== undefined ? err instanceof KeyProviderError ? err.code : 'Alerts init failed' : err instanceof Error ? err.message : 'Alerts init failed');
    }
    return true;
  }

  // GET /api/v1/drift/alerts/verify — verify alerts config signature
  if (pathname === '/api/v1/drift/alerts/verify' && method === 'GET') {
    try {
      const { driftSetupStatus, verifyAlertsConfigSignature } = await import('../drift/alerts.js');
      const result = verifyAlertsConfigSignature(workspace);
      apiSuccess(res, { ...result, setup: driftSetupStatus(workspace) });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Alerts verify failed');
    }
    return true;
  }

  // POST /api/v1/drift/alerts/test — send test alert
  if (pathname === '/api/v1/drift/alerts/test' && method === 'POST') {
    try {
      const { sendTestAlert } = await import('../drift/alerts.js');
      await sendTestAlert(workspace);
      apiSuccess(res, { sent: true });
    } catch (err) {
      apiError(res, err instanceof NoAlertChannelError ? 409 : 500, err instanceof Error ? err.message : 'Test alert failed');
    }
    return true;
  }

  return false;
}
