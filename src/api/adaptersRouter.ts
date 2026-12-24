/**
 * adaptersRouter.ts — Adapter management API routes.
 * Full parity with: amc adapters *
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { bodyJson, apiSuccess, apiError, queryParam, startingErrorStatus } from './apiHelpers.js';
import { adapterRunModeSchema } from '../adapters/adapterTypes.js';
import { KeyProviderError } from '../keys/provider.js';

class AdaptersActorChanged extends Error {
  constructor() { super('authenticated authority changed while the request was prepared'); }
}

export async function handleAdaptersRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  revalidateAuthority?: () => boolean
): Promise<boolean> {
  if (!pathname.startsWith('/api/v1/adapters')) return false;
  const assertActor = () => { if (revalidateAuthority?.() === false) throw new AdaptersActorChanged(); };

  // POST /api/v1/adapters/init — create signed adapters.yaml defaults
  if (pathname === '/api/v1/adapters/init' && method === 'POST') {
    try {
      assertActor();
      const adapters = await import('../adapters/adapterCli.js');
      assertActor(); // Recheck the actual caller after the dynamic-import wait, before preparing Sign.
      const out = revalidateAuthority === undefined ? adapters.adaptersInitCli(workspace)
        : (await adapters.prepareAdaptersInitForHttp(workspace, assertActor)).publish(assertActor);
      apiSuccess(res, { initialized: true, ...out }, 201);
    } catch (err) {
      if (res.headersSent) return true;
      if (err instanceof AdaptersActorChanged) { apiError(res, 403, err.message); return true; }
      if (err instanceof KeyProviderError) { apiError(res, err.status, err.message); return true; }
      apiError(res, startingErrorStatus(err), err instanceof Error ? err.message : 'Adapters init failed');
    }
    return true;
  }

  // GET /api/v1/adapters/verify — verify adapters.yaml signature
  if (pathname === '/api/v1/adapters/verify' && method === 'GET') {
    try {
      const { adaptersVerifyCli } = await import('../adapters/adapterCli.js');
      const out = adaptersVerifyCli(workspace);
      apiSuccess(res, out);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Adapters verify failed');
    }
    return true;
  }

  // GET /api/v1/adapters/list — list built-in adapters and per-agent preferences
  if (pathname === '/api/v1/adapters/list' && method === 'GET') {
    try {
      const { adaptersListCli } = await import('../adapters/adapterCli.js');
      const out = adaptersListCli(workspace);
      apiSuccess(res, out);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Adapters list failed');
    }
    return true;
  }

  // GET /api/v1/adapters/detect — detect installed adapter runtimes
  if (pathname === '/api/v1/adapters/detect' && method === 'GET') {
    try {
      const given = queryParam(req.url ?? '', 'timeoutMs');
      const timeoutMs = given ? Number(given) : undefined;
      // Every tool found is started once, and Studio waits for each of them.
      if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000)) {
        apiError(res, 400, 'timeoutMs must be a whole number from 1 to 10000.');
        return true;
      }
      const { adaptersDetectCli } = await import('../adapters/adapterCli.js');
      const rows = adaptersDetectCli({ workspace, timeoutMs });
      apiSuccess(res, { adapters: rows, total: rows.length });
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Adapters detect failed');
    }
    return true;
  }

  // POST /api/v1/adapters/capability-receipts — issue a signed Passport adapter receipt
  if (pathname === '/api/v1/adapters/capability-receipts' && method === 'POST') {
    try {
      assertActor();
      const body = await bodyJson<unknown>(req);
      assertActor();
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        apiError(res, 400, 'Request body must be an object');
        return true;
      }
      const record = body as Record<string, unknown>;
      if (Object.keys(record).some((key) => key !== 'agentId' && key !== 'adapterId')) {
        apiError(res, 400, 'Unknown request field');
        return true;
      }
      if (typeof record.adapterId !== 'string' || record.adapterId.trim().length === 0) {
        apiError(res, 400, 'Required: adapterId');
        return true;
      }
      if (record.agentId !== undefined && (typeof record.agentId !== 'string' || record.agentId.trim().length === 0)) {
        apiError(res, 400, 'agentId must be a non-empty string');
        return true;
      }
      const adapters = await import('../adapters/adapterCli.js');
      assertActor();
      // The dispatcher must explicitly supply trusted revalidation before this HTTP route awaits signing.
      const input = {
        workspace,
        agentId: record.agentId as string | undefined,
        adapterId: record.adapterId,
      };
      const receipt = revalidateAuthority === undefined ? adapters.adaptersCapabilitiesCli(input) : await adapters.adaptersCapabilitiesCliAsync(input, assertActor);
      assertActor();
      apiSuccess(res, { receipt }, 201);
    } catch (err) {
      if (res.headersSent) return true;
      if (err instanceof KeyProviderError) { apiError(res, err.status, err.message); return true; }
      if (err instanceof AdaptersActorChanged) { apiError(res, 403, err.message); return true; }
      const message = err instanceof Error ? err.message : 'Adapter capability receipt failed';
      apiError(res, message.startsWith('Unknown adapter:') ? 404 : 500, message);
    }
    return true;
  }

  // POST /api/v1/adapters/configure — set adapter profile for an agent
  if (pathname === '/api/v1/adapters/configure' && method === 'POST') {
    try {
      assertActor();
      const body = await bodyJson<{
        agentId?: string;
        adapterId: string;
        route: string;
        model: string;
        mode: 'SUPERVISE' | 'SANDBOX';
      }>(req);
      if (!body.adapterId || !body.route || !body.model || !body.mode) {
        apiError(res, 400, 'Required: adapterId, route, model, mode');
        return true;
      }
      const mode = adapterRunModeSchema.safeParse(body.mode);
      if (!mode.success) {
        apiError(res, 400, 'Choose SUPERVISE or SANDBOX for mode.');
        return true;
      }
      assertActor();
      const adapters = await import('../adapters/adapterCli.js');
      assertActor(); // Recheck the actual caller after the dynamic-import wait, before preparing Sign.
      const input = { workspace, agentId: body.agentId, adapterId: body.adapterId, route: body.route, model: body.model, mode: mode.data };
      const out = revalidateAuthority === undefined ? adapters.adaptersConfigureCli(input)
        : (await adapters.prepareAdaptersConfigureForHttp(input, assertActor)).publish(assertActor);
      apiSuccess(res, { configured: true, ...out });
    } catch (err) {
      if (res.headersSent) return true;
      if (err instanceof AdaptersActorChanged) { apiError(res, 403, err.message); return true; }
      if (err instanceof KeyProviderError) { apiError(res, err.status, err.message); return true; }
      apiError(res, 500, err instanceof Error ? err.message : 'Adapters configure failed');
    }
    return true;
  }

  // GET /api/v1/adapters/env — print adapter-compatible environment exports
  if (pathname === '/api/v1/adapters/env' && method === 'GET') {
    try {
      const agentId = queryParam(req.url ?? '', 'agentId');
      const adapterId = queryParam(req.url ?? '', 'adapterId');
      const { adaptersEnvCli } = await import('../adapters/adapterCli.js');
      const out = adaptersEnvCli({
        workspace,
        agentId: agentId ?? undefined,
        adapterId: adapterId ?? undefined,
      });
      apiSuccess(res, out);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Adapters env failed');
    }
    return true;
  }

  // POST /api/v1/adapters/run — run adapter with minted lease
  if (pathname === '/api/v1/adapters/run' && method === 'POST') {
    try {
      const body = await bodyJson<{
        agentId?: string;
        adapterId?: string;
        workOrderId?: string;
        mode?: 'SUPERVISE' | 'SANDBOX';
        command: string[];
      }>(req);
      const mode = adapterRunModeSchema.optional().safeParse(body.mode);
      if (!mode.success) {
        apiError(res, 400, 'Choose SUPERVISE or SANDBOX for mode.');
        return true;
      }
      if (!Array.isArray(body.command) || !body.command.length || body.command.some(arg => typeof arg !== 'string')) {
        apiError(res, 400, 'Required: command (non-empty string array)');
        return true;
      }
      const { adaptersRunCli } = await import('../adapters/adapterCli.js');
      const out = await adaptersRunCli({
        workspace,
        agentId: body.agentId,
        adapterId: body.adapterId,
        workOrderId: body.workOrderId,
        mode: mode.data,
        command: body.command,
      });
      apiSuccess(res, out);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Adapters run failed');
    }
    return true;
  }

  // POST /api/v1/adapters/init-project — generate runnable local adapter sample
  if (pathname === '/api/v1/adapters/init-project' && method === 'POST') {
    try {
      const body = await bodyJson<{
        adapterId: string;
        agentId?: string;
        route?: string;
      }>(req);
      if (!body.adapterId) {
        apiError(res, 400, 'Required: adapterId');
        return true;
      }
      const { adaptersInitProjectCli } = await import('../adapters/adapterCli.js');
      const out = adaptersInitProjectCli({
        workspace,
        adapterId: body.adapterId,
        agentId: body.agentId,
        route: body.route,
      });
      apiSuccess(res, out, 201);
    } catch (err) {
      apiError(res, 500, err instanceof Error ? err.message : 'Adapters init-project failed');
    }
    return true;
  }

  return false;
}
