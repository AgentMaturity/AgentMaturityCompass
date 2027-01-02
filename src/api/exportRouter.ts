/**
 * exportRouter.ts — Export, attestation, and badge API routes.
 * Full parity with: amc export *, amc notary attest/verify-attest,
 * amc outcomes attest, amc badge *
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { bodyJson, apiSuccess, apiError, queryParam } from './apiHelpers.js';
import { requestFile } from './requestFile.js';
import { KEY_PROVIDER_ERRORS, KeyProviderError } from '../keys/provider.js';
import { refuseNotaryDir } from './cryptoRouter.js';

function parseBadgeLevel(value: string): number | null {
  const level = Number(value);
  return Number.isInteger(level) && level >= 0 && level <= 5 ? level : null;
}

export async function handleExportRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  revalidateAuthority?: () => boolean
): Promise<boolean> {
  if (
    !pathname.startsWith('/api/v1/export') &&
    !pathname.startsWith('/api/v1/attest')
  ) return false;

  // ── Export ───────────────────────────────────────────────────────

  // POST /api/v1/export/policy — export policy pack
  if (pathname === '/api/v1/export/policy' && method === 'POST') {
    try {
      const body = await bodyJson<{ target: string; outDir: string; agentId?: string }>(req);
      if (!body.target || !body.outDir) {
        apiError(res, 400, 'target and outDir required'); return true;
      }
      const { exportPolicyPack } = await import('../exports/policyExport.js');
      const result = exportPolicyPack({
        workspace,
        agentId: body.agentId,
        targetName: body.target,
        outDir: requestFile(workspace, body.outDir, 'write'),
      });
      apiSuccess(res, result);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Policy export failed');
    }
    return true;
  }

  // POST /api/v1/export/badge — export maturity badge SVG
  if (pathname === '/api/v1/export/badge' && method === 'POST') {
    try {
      const body = await bodyJson<{ runId: string; outFile: string; agentId?: string }>(req);
      if (!body.runId || !body.outFile) {
        apiError(res, 400, 'runId and outFile required'); return true;
      }
      const { exportBadge } = await import('../exports/policyExport.js');
      const result = exportBadge({
        workspace,
        agentId: body.agentId,
        runId: body.runId,
        outFile: requestFile(workspace, body.outFile, 'write'),
      });
      apiSuccess(res, result);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Badge export failed');
    }
    return true;
  }

  // GET /api/v1/export/badge/url — generate badge URL
  if (pathname === '/api/v1/export/badge/url' && method === 'GET') {
    try {
      const level = queryParam(req.url ?? '', 'level');
      const label = queryParam(req.url ?? '', 'label');
      const format = queryParam(req.url ?? '', 'format') as 'markdown' | 'html' | 'url' | undefined;
      if (!level) {
        apiError(res, 400, 'level query parameter required'); return true;
      }
      const parsedLevel = parseBadgeLevel(level);
      if (parsedLevel === null) {
        apiError(res, 400, 'level must be an integer from 0 through 5'); return true;
      }
      const { badgeUrl } = await import('../badge/badgeCli.js');
      const url = badgeUrl({ level: parsedLevel, label: label ?? undefined, format });
      apiSuccess(res, { url });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Badge URL generation failed');
    }
    return true;
  }

  // GET /api/v1/export/badge/generate — generate badge markup
  if (pathname === '/api/v1/export/badge/generate' && method === 'GET') {
    try {
      const level = queryParam(req.url ?? '', 'level');
      const label = queryParam(req.url ?? '', 'label');
      const format = (queryParam(req.url ?? '', 'format') ?? 'markdown') as 'markdown' | 'html' | 'url';
      if (!level) {
        apiError(res, 400, 'level query parameter required'); return true;
      }
      const parsedLevel = parseBadgeLevel(level);
      if (parsedLevel === null) {
        apiError(res, 400, 'level must be an integer from 0 through 5'); return true;
      }
      const { generateBadge, formatBadgeOutput } = await import('../badge/badgeCli.js');
      const opts = { level: parsedLevel, label: label ?? undefined, format };
      const badge = generateBadge(opts);
      const formatted = formatBadgeOutput(opts);
      apiSuccess(res, { badge, formatted });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Badge generation failed');
    }
    return true;
  }

  // ── Attestation ─────────────────────────────────────────────────

  // POST /api/v1/attest/notary — generate signed notary attestation bundle
  if (pathname === '/api/v1/attest/notary' && method === 'POST') {
    try {
      const body = await bodyJson<{ outFile: string; notaryDir?: string }>(req);
      if (refuseNotaryDir(res, body.notaryDir !== undefined)) return true;
      if (!body.outFile) {
        apiError(res, 400, 'outFile required'); return true;
      }
      const { notaryAttestCliAsync } = await import('../notary/notaryCli.js');
      const result = await notaryAttestCliAsync({
        workspace,
        outFile: requestFile(workspace, body.outFile, 'write'),
      });
      apiSuccess(res, result);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Notary attestation failed');
    }
    return true;
  }

  // POST /api/v1/attest/notary/verify — verify a .amcattest bundle
  if (pathname === '/api/v1/attest/notary/verify' && method === 'POST') {
    try {
      const body = await bodyJson<{ file: string }>(req);
      if (!body.file) {
        apiError(res, 400, 'file required'); return true;
      }
      // P0-51: the server operator's trust context decides; a request cannot add pins or allow flags.
      const { loadTrustContext, requestTrustOverride } = await import('../trust/index.js');
      const refused = requestTrustOverride(body);
      if (refused) { apiError(res, 400, refused); return true; }
      const { notaryVerifyAttestCli } = await import('../notary/notaryCli.js');
      const result = notaryVerifyAttestCli(requestFile(workspace, body.file, 'check'), loadTrustContext());
      apiSuccess(res, result);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Notary verification failed');
    }
    return true;
  }

  // POST /api/v1/attest/outcome — record manual attested outcome signal
  if (pathname === '/api/v1/attest/outcome' && method === 'POST') {
    try {
      const beforePublish = () => {
        if (revalidateAuthority?.() === false) {
          if (!res.headersSent) apiError(res, 403, 'authenticated authority changed before outcome attestation');
          throw new Error('authenticated authority changed before outcome attestation');
        }
      };
      beforePublish();
      const body = await bodyJson<{
        metricId: string; value: string; reason: string;
        workOrderId?: string; unit?: string; agentId?: string;
      }>(req);
      if (!body.metricId || !body.value || !body.reason) {
        apiError(res, 400, 'metricId, value, and reason required'); return true;
      }
      const outcomes = await import('../outcomes/outcomeCli.js');
      const input = {
        workspace,
        agentId: body.agentId,
        metricId: body.metricId,
        value: body.value,
        reason: body.reason,
        workOrderId: body.workOrderId,
        unit: body.unit,
      };
      // Registry callers retain the synchronous path until their trusted dispatcher explicitly forwards authority.
      const result = revalidateAuthority === undefined ? outcomes.outcomesAttestCli(input) : await outcomes.outcomesAttestCliAsync(input, { beforePublish });
      apiSuccess(res, result);
    } catch (err) {
      if (res.headersSent) return true;
      if (err instanceof KeyProviderError && Object.hasOwn(KEY_PROVIDER_ERRORS, err.code)) {
        apiError(res, KEY_PROVIDER_ERRORS[err.code], err.code + ': manual outcome signing refused'); return true;
      }
      apiError(res, 500, err instanceof Error ? err.message : 'Outcome attestation failed');
    }
    return true;
  }

  return false;
}
