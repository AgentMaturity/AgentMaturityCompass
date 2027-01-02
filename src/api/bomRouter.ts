/**
 * bomRouter.ts — BOM, SBOM, badge, and bundle API routes.
 * Full parity with: amc bom *, amc release sbom, amc export badge, amc bundle *
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { bodyJson, apiSuccess, apiError, apiRequestError, queryParam } from './apiHelpers.js';
import { optionalRequestFile, requestFile } from './requestFile.js';

export async function handleBomRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  revalidateAuthority?: () => boolean
): Promise<boolean> {
  // ── BOM routes (/api/v1/bom/*) ─────────────────────────────────
  if (pathname.startsWith('/api/v1/bom')) {
    // POST /api/v1/bom/generate — generate maturity BOM
    if (pathname === '/api/v1/bom/generate' && method === 'POST') {
      try {
        const body = await bodyJson<{
          runId: string; outFile: string; agentId?: string;
          bundleId?: string; certId?: string;
        }>(req);
        if (!body.runId || !body.outFile) {
          apiError(res, 400, 'runId and outFile required'); return true;
        }
        const { generateBom } = await import('../bom/bomGenerator.js');
        let { runId, agentId } = body;
        if (runId === 'latest') {
          const { chosenAgentId } = await import('../fleet/chosenAgent.js');
          const { resolveAgentId } = await import('../fleet/paths.js');
          const { latestRunId } = await import('../diagnostic/runReportResolution.js');
          agentId = resolveAgentId(workspace, chosenAgentId(workspace, agentId));
          const latest = latestRunId(workspace, agentId);
          if (!latest) { apiError(res, 404, 'No runs available for agent'); return true; }
          runId = latest;
        }
        const out = generateBom({
          workspace,
          agentId,
          runId,
          outFile: requestFile(workspace, body.outFile, 'write'),
          bundleId: body.bundleId ?? null,
          certId: body.certId ?? null,
        });
        apiSuccess(res, { outFile: out.outFile }, 201);
      } catch (err) {
        apiRequestError(res, err, 'BOM generation failed', 500);
      }
      return true;
    }

    // POST /api/v1/bom/sign — sign a BOM file
    if (pathname === '/api/v1/bom/sign' && method === 'POST') {
      try {
        const body = await bodyJson<{ inputFile: string; outputSigFile?: string }>(req);
        if (!body.inputFile) { apiError(res, 400, 'inputFile required'); return true; }
        const bom = await import('../bom/bomVerifier.js');
        // Without a name of its own the signature is written beside the file.
        const input = { workspace, inputFile: requestFile(workspace, body.inputFile, body.outputSigFile === undefined ? 'write' : 'check'),
          outputSigFile: optionalRequestFile(workspace, body.outputSigFile, 'write') };
        // Only a trusted caller can opt into an awaited write with fresh authority; request fields cannot supply this.
        const signed = revalidateAuthority ? await bom.signBomFileAsync(input, { beforePublish: () => {
          if (!revalidateAuthority()) {
            if (!res.headersSent) apiError(res, 401, 'authenticated authority changed before BOM publication');
            throw new Error('authenticated authority changed before BOM publication');
          }
        } }) : bom.signBomFile(input);
        apiSuccess(res, { sigFile: signed.sigFile });
      } catch (err) {
        if (res.headersSent) return true;
        apiError(res, 500, err instanceof Error ? err.message : 'BOM signing failed');
      }
      return true;
    }

    // POST /api/v1/bom/verify — verify a BOM signature
    if (pathname === '/api/v1/bom/verify' && method === 'POST') {
      try {
        const body = await bodyJson<{ inputFile: string; sigFile: string }>(req);
        if (!body.inputFile || !body.sigFile) {
          apiError(res, 400, 'inputFile and sigFile required'); return true;
        }
        // P0-51: the server operator's trust context decides; a request cannot add pins (pubkeyPemFile) or allow flags.
        const { loadTrustContext, requestTrustOverride } = await import('../trust/index.js');
        const refused = requestTrustOverride(body);
        if (refused) { apiError(res, 400, refused); return true; }
        const { verifyBomSignature } = await import('../bom/bomVerifier.js');
        const result = verifyBomSignature({ workspace, inputFile: requestFile(workspace, body.inputFile, 'check'), sigFile: requestFile(workspace, body.sigFile, 'check'), trust: loadTrustContext() });
        apiSuccess(res, { ok: result.ok, reason: result.reason ?? null, report: result.report });
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'BOM verification failed');
      }
      return true;
    }

    return false;
  }

  // ── SBOM route (/api/v1/sbom/*) ────────────────────────────────
  if (pathname.startsWith('/api/v1/sbom')) {
    // POST /api/v1/sbom/generate — generate CycloneDX SBOM
    if (pathname === '/api/v1/sbom/generate' && method === 'POST') {
      try {
        const body = await bodyJson<{ outPath: string }>(req);
        if (!body.outPath) { apiError(res, 400, 'outPath required'); return true; }
        const { releaseSbomCli } = await import('../release/releaseCli.js');
        const out = releaseSbomCli({
          workspace,
          outPath: requestFile(workspace, body.outPath, 'write'),
        });
        apiSuccess(res, { path: out.path, sha256: out.sha256 }, 201);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'SBOM generation failed');
      }
      return true;
    }

    return false;
  }

  // ── Badge route (/api/v1/badge/*) ──────────────────────────────
  if (pathname.startsWith('/api/v1/badge')) {
    // POST /api/v1/badge/export — export maturity badge SVG
    if (pathname === '/api/v1/badge/export' && method === 'POST') {
      try {
        const body = await bodyJson<{ runId: string; outFile: string; agentId?: string }>(req);
        if (!body.runId || !body.outFile) {
          apiError(res, 400, 'runId and outFile required'); return true;
        }
        const { exportBadge } = await import('../exports/policyExport.js');
        const badge = exportBadge({
          workspace,
          agentId: body.agentId,
          runId: body.runId,
          outFile: requestFile(workspace, body.outFile, 'write'),
        });
        apiSuccess(res, { outFile: badge.outFile, runId: badge.runId, agentId: badge.agentId }, 201);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Badge export failed');
      }
      return true;
    }

    return false;
  }

  // ── Bundle routes (/api/v1/bundle/*) ───────────────────────────
  if (pathname.startsWith('/api/v1/bundle')) {
    // POST /api/v1/bundle/export — export signed evidence bundle
    if (pathname === '/api/v1/bundle/export' && method === 'POST') {
      try {
        const body = await bodyJson<{ runId: string; outFile: string; agentId?: string }>(req);
        if (!body.runId || !body.outFile) {
          apiError(res, 400, 'runId and outFile required'); return true;
        }
        const { exportEvidenceBundle } = await import('../bundles/bundle.js');
        const result = exportEvidenceBundle({
          workspace,
          runId: body.runId,
          outFile: requestFile(workspace, body.outFile, 'write'),
          agentId: body.agentId,
        });
        apiSuccess(res, {
          outFile: result.outFile,
          fileCount: result.fileCount,
          eventCount: result.eventCount,
          sessionCount: result.sessionCount,
        }, 201);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Bundle export failed');
      }
      return true;
    }

    // POST /api/v1/bundle/verify — verify evidence bundle offline
    if (pathname === '/api/v1/bundle/verify' && method === 'POST') {
      try {
        const body = await bodyJson<{ file: string }>(req);
        if (!body.file) { apiError(res, 400, 'file required'); return true; }
        // P0-09: the server operator's trust context decides; a request cannot add pins or allow flags.
        const { loadTrustContext, requestTrustOverride } = await import('../trust/index.js');
        const refused = requestTrustOverride(body);
        if (refused) { apiError(res, 400, refused); return true; }
        const { verifyEvidenceBundle } = await import('../bundles/bundle.js');
        const result = await verifyEvidenceBundle(requestFile(workspace, body.file, 'check'), loadTrustContext());
        apiSuccess(res, {
          ok: result.ok,
          errors: result.errors,
          runId: result.runId,
          agentId: result.agentId,
          report: result.report,
        });
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Bundle verification failed');
      }
      return true;
    }

    // POST /api/v1/bundle/inspect — inspect bundle metadata
    if (pathname === '/api/v1/bundle/inspect' && method === 'POST') {
      try {
        const body = await bodyJson<{ file: string }>(req);
        if (!body.file) { apiError(res, 400, 'file required'); return true; }
        const { inspectEvidenceBundle, loadBundleRunAndTrustMap } = await import('../bundles/bundle.js');
        const inspected = inspectEvidenceBundle(requestFile(workspace, body.file, 'check'));
        const trustMap = loadBundleRunAndTrustMap(requestFile(workspace, body.file, 'check')).eventTrustTier;
        const observedCount = [...trustMap.values()].filter((tier) => tier === 'OBSERVED').length;
        apiSuccess(res, {
          runId: inspected.run.runId,
          agentId: inspected.run.agentId,
          integrityIndex: inspected.run.integrityIndex,
          trustLabel: inspected.run.trustLabel,
          manifest: inspected.manifest,
          fileCount: inspected.files.length,
          observedEvidenceEvents: observedCount,
        });
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Bundle inspect failed');
      }
      return true;
    }

    // POST /api/v1/bundle/diff — diff two bundles
    if (pathname === '/api/v1/bundle/diff' && method === 'POST') {
      try {
        const body = await bodyJson<{ bundleA: string; bundleB: string }>(req);
        if (!body.bundleA || !body.bundleB) {
          apiError(res, 400, 'bundleA and bundleB required'); return true;
        }
        const { diffEvidenceBundles } = await import('../bundles/bundle.js');
        const diff = diffEvidenceBundles(
          requestFile(workspace, body.bundleA, 'check'),
          requestFile(workspace, body.bundleB, 'check'),
        );
        apiSuccess(res, diff);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Bundle diff failed');
      }
      return true;
    }

    return false;
  }

  return false;
}
