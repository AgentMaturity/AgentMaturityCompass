/**
 * toolsRouter.ts — Tools, Plugin, and Guardrails API routes.
 * Full parity with: amc tools *, amc plugin *, amc guardrails *
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { KeyProviderError } from '../keys/provider.js';
import { bodyJson, apiSuccess, apiError, isRequestBodyError, queryParam, pathParam, startingErrorStatus } from './apiHelpers.js';
import { requestFile, requestRegistryKey } from './requestFile.js';
import { withWorkspaceScope } from '../enforce/evidenceEmitter.js';
import { RegistryRefused } from '../registry/staticRegistry.js';

const guardrailMutationBodySchema = z.object({
  name: z.string().trim().min(1)
}).strict();

function guardrailErrorStatus(error: unknown): number {
  if (error instanceof KeyProviderError) return error.status;
  if (isRequestBodyError(error)) return error.statusCode;
  if (error instanceof z.ZodError) return 400;
  if (error && typeof error === "object" && "code" in error) {
    const code = String((error as { code?: unknown }).code ?? "");
    if (code === "UNKNOWN_GUARDRAIL" || code === "UNKNOWN_PROFILE") return 404;
    if (code === "UNBOUND_GUARDRAIL" || code === "INTEGRITY" || code === "PUBLICATION") return 409;
    if (code === "AUTHORIZATION") return 403;
    if (code === "LOCK_TIMEOUT") return 423;
  }
  if (error instanceof Error && error.message.toLowerCase().includes("integrity")) return 409;
  return 500;
}

/** A profile request; `mode` only for the untrusted-input guard (enforce, log_only or off). */
const guardrailProfileBodySchema = z.object({
  name: z.string().trim().min(1),
  mode: z.enum(['enforce', 'log_only', 'off']).optional()
}).strict();

function guardrailName(body: unknown): string {
  return guardrailMutationBodySchema.parse(body).name;
}

function guardrailErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof z.ZodError) return "Invalid guardrail request body";
  return error instanceof Error ? error.message : fallback;
}

export async function handleToolsRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  revalidateAuthority?: () => boolean
): Promise<boolean> {
  const currentActor = () => {
    if (revalidateAuthority?.() !== false) return true;
    if (!res.headersSent) apiError(res, 403, "Current control mutation authority refused.");
    return false;
  };
  /* ── Tools (ToolHub) ─────────────────────────────────────────── */

  if (pathname.startsWith('/api/v1/tools')) {
    // POST /api/v1/tools/init — create and sign .amc/tools.yaml
    if (pathname === '/api/v1/tools/init' && method === 'POST') {
      try {
        const { initToolhubConfig } = await import('../toolhub/toolhubCli.js');
        const out = initToolhubConfig(workspace);
        apiSuccess(res, { initialized: true, ...out }, 201);
      } catch (err) {
        apiError(res, startingErrorStatus(err), err instanceof Error ? err.message : 'Tools init failed');
      }
      return true;
    }

    // GET /api/v1/tools/verify — verify tools.yaml signature
    if (pathname === '/api/v1/tools/verify' && method === 'GET') {
      try {
        const { verifyToolhubConfig } = await import('../toolhub/toolhubCli.js');
        const out = verifyToolhubConfig(workspace);
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Tools verify failed');
      }
      return true;
    }

    // GET /api/v1/tools/list — list allowed ToolHub tools
    if (pathname === '/api/v1/tools/list' && method === 'GET') {
      try {
        const { inspectToolhubContextForCli } = await import('../toolhub/toolhubCli.js');
        apiSuccess(res, inspectToolhubContextForCli(workspace));
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Tools list failed');
      }
      return true;
    }

    return false;
  }

  /* ── Guardrails ──────────────────────────────────────────────── */

  if (pathname.startsWith('/api/v1/guardrails')) {
    // GET /api/v1/guardrails/list — list all guardrails with status
    if (pathname === '/api/v1/guardrails/list' && method === 'GET') {
      try {
        const { listGuardrailsWithRuntimeStatus } = await import('../enforce/guardrailRuntimeBindings.js');
        const list = listGuardrailsWithRuntimeStatus(workspace);
        const { inputGuardMode } = await import('../enforce/untrustedInputGuard.js');
        const guard = inputGuardMode(workspace);
        apiSuccess(res, { guardrails: list, total: list.length, untrustedInputGuard: guard.unreadable ? null : guard.mode });
      } catch (err) {
        apiError(res, guardrailErrorStatus(err), guardrailErrorMessage(err, 'Guardrails list failed'));
      }
      return true;
    }

    // POST /api/v1/guardrails/enable — enable a guardrail
    if (pathname === '/api/v1/guardrails/enable' && method === 'POST') {
      try {
        if (!currentActor()) return true;
        const name = guardrailName(await bodyJson<unknown>(req));
        if (!currentActor()) return true;
        const { recoverGuardrailControlState, setGuardrailRequested } = await import('../enforce/guardrailControlState.js');
        if (!currentActor()) return true;
        const { listGuardrailsWithRuntimeStatus } = await import('../enforce/guardrailRuntimeBindings.js');
        if (!currentActor()) return true;
        recoverGuardrailControlState(workspace);
        listGuardrailsWithRuntimeStatus(workspace);
        const input = {
          workspace,
          name,
          enabled: true,
          source: 'api' as const,
          actor: 'local-api'
        };
        let state: ReturnType<typeof setGuardrailRequested>;
        if (revalidateAuthority === undefined) state = setGuardrailRequested(input);
        else {
          const control = await import('../enforce/guardrailControlAsync.js');
          if (!currentActor()) return true;
          state = await control.setGuardrailRequestedForHandler(input, revalidateAuthority);
        }
        if (res.headersSent) return true;
        let guardrail = null;
        let statusError: string | null = null;
        try {
          guardrail = listGuardrailsWithRuntimeStatus(workspace).find((row) => row.name === name) ?? null;
        } catch (error) {
          statusError = guardrailErrorMessage(error, 'Runtime status unavailable after commit');
        }
        apiSuccess(res, { committed: true, requested: true, name, revision: state.revision, guardrail, statusError });
      } catch (err) {
        if (res.headersSent) return true;
        apiError(res, guardrailErrorStatus(err), guardrailErrorMessage(err, 'Guardrail enable failed'));
      }
      return true;
    }

    // POST /api/v1/guardrails/disable — disable a guardrail
    if (pathname === '/api/v1/guardrails/disable' && method === 'POST') {
      try {
        if (!currentActor()) return true;
        const name = guardrailName(await bodyJson<unknown>(req));
        if (!currentActor()) return true;
        const { recoverGuardrailControlState, setGuardrailRequested } = await import('../enforce/guardrailControlState.js');
        if (!currentActor()) return true;
        const { listGuardrailsWithRuntimeStatus } = await import('../enforce/guardrailRuntimeBindings.js');
        if (!currentActor()) return true;
        recoverGuardrailControlState(workspace);
        listGuardrailsWithRuntimeStatus(workspace);
        const input = {
          workspace,
          name,
          enabled: false,
          source: 'api' as const,
          actor: 'local-api'
        };
        let state: ReturnType<typeof setGuardrailRequested>;
        if (revalidateAuthority === undefined) state = setGuardrailRequested(input);
        else {
          const control = await import('../enforce/guardrailControlAsync.js');
          if (!currentActor()) return true;
          state = await control.setGuardrailRequestedForHandler(input, revalidateAuthority);
        }
        if (res.headersSent) return true;
        let guardrail = null;
        let statusError: string | null = null;
        try {
          guardrail = listGuardrailsWithRuntimeStatus(workspace).find((row) => row.name === name) ?? null;
        } catch (error) {
          statusError = guardrailErrorMessage(error, 'Runtime status unavailable after commit');
        }
        apiSuccess(res, { committed: true, requested: false, name, revision: state.revision, guardrail, statusError });
      } catch (err) {
        if (res.headersSent) return true;
        apiError(res, guardrailErrorStatus(err), guardrailErrorMessage(err, 'Guardrail disable failed'));
      }
      return true;
    }

    // POST /api/v1/guardrails/profile — apply a guardrail profile
    if (pathname === '/api/v1/guardrails/profile' && method === 'POST') {
      try {
        if (!currentActor()) return true;
        const { name, mode } = guardrailProfileBodySchema.parse(await bodyJson<unknown>(req));
        if (mode !== undefined && name !== 'untrusted-input-guard') {
          apiError(res, 400, 'mode applies only to untrusted-input-guard.');
          return true;
        }
        if (!currentActor()) return true;
        const { applyGuardrailControlProfile, recoverGuardrailControlState } = await import('../enforce/guardrailControlState.js');
        if (!currentActor()) return true;
        const { listGuardrailsWithRuntimeStatus } = await import('../enforce/guardrailRuntimeBindings.js');
        if (!currentActor()) return true;
        recoverGuardrailControlState(workspace);
        listGuardrailsWithRuntimeStatus(workspace);
        const input = {
          workspace,
          profileName: name,
          source: 'api' as const,
          actor: 'local-api',
          ...(mode === undefined ? {} : { mode })
        };
        let applied: ReturnType<typeof applyGuardrailControlProfile>;
        if (revalidateAuthority === undefined) applied = applyGuardrailControlProfile(input);
        else {
          const control = await import('../enforce/guardrailControlAsync.js');
          if (!currentActor()) return true;
          applied = await control.applyGuardrailControlProfileForHandler(input, revalidateAuthority);
        }
        if (res.headersSent) return true;
        let guardrails: ReturnType<typeof listGuardrailsWithRuntimeStatus> = [];
        let statusError: string | null = null;
        try {
          guardrails = listGuardrailsWithRuntimeStatus(workspace);
        } catch (error) {
          statusError = guardrailErrorMessage(error, 'Runtime status unavailable after commit');
        }
        const effective = guardrails.filter((guardrail) => guardrail.effective);
        apiSuccess(res, {
          committed: true,
          applied: true,
          profile: name,
          revision: applied.state.revision,
          untrustedInputGuard: applied.state.untrustedInputGuard ?? 'off',
          requestedCount: applied.state.requestedGuardrails.length,
          effectiveCount: statusError ? null : effective.length,
          unsupported: applied.unsupported,
          guardrails,
          statusError
        });
      } catch (err) {
        if (res.headersSent) return true;
        apiError(res, guardrailErrorStatus(err), guardrailErrorMessage(err, 'Guardrail profile failed'));
      }
      return true;
    }

    return false;
  }

  /* ── Plugins ─────────────────────────────────────────────────── */

  if (pathname.startsWith('/api/v1/plugins')) {
    // POST /api/v1/plugins/keygen — generate plugin publisher keypair
    if (pathname === '/api/v1/plugins/keygen' && method === 'POST') {
      try {
        const body = await bodyJson<{ outDir: string }>(req);
        if (!body.outDir) { apiError(res, 400, 'Required: outDir'); return true; }
        const { pluginKeygenCli } = await import('../plugins/pluginCli.js');
        const out = pluginKeygenCli({ outDir: requestFile(workspace, body.outDir, 'write') });
        apiSuccess(res, out, 201);
      } catch (err) {
        apiError(res, err instanceof RegistryRefused ? 409 : 500, err instanceof Error ? err.message : 'Plugin keygen failed');
      }
      return true;
    }

    // POST /api/v1/plugins/pack — create signed .amcplug package
    if (pathname === '/api/v1/plugins/pack' && method === 'POST') {
      try {
        const body = await bodyJson<{ inputDir: string; keyPath: string; outFile: string }>(req);
        if (!body.inputDir || !body.keyPath || !body.outFile) {
          apiError(res, 400, 'Required: inputDir, keyPath, outFile'); return true;
        }
        const { pluginPackCli } = await import('../plugins/pluginCli.js');
        const out = pluginPackCli({ inputDir: requestFile(workspace, body.inputDir, 'content'), keyPath: requestFile(workspace, body.keyPath, 'check'), outFile: requestFile(workspace, body.outFile, 'write') });
        apiSuccess(res, out, 201);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin pack failed');
      }
      return true;
    }

    // POST /api/v1/plugins/verify — verify plugin package signature
    if (pathname === '/api/v1/plugins/verify' && method === 'POST') {
      try {
        const body = await bodyJson<{ file: string }>(req);
        if (!body.file) { apiError(res, 400, 'Required: file'); return true; }
        // P0-09: the server operator's trust context decides; a request cannot add pins or allow flags.
        const { loadTrustContext, requestTrustOverride } = await import('../trust/index.js');
        const refused = requestTrustOverride(body);
        if (refused) { apiError(res, 400, refused); return true; }
        const { pluginVerifyCli } = await import('../plugins/pluginCli.js');
        const out = pluginVerifyCli({ file: requestFile(workspace, body.file, 'check'), trust: loadTrustContext() });
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin verify failed');
      }
      return true;
    }

    // POST /api/v1/plugins/print — print plugin manifest summary
    if (pathname === '/api/v1/plugins/print' && method === 'POST') {
      try {
        const body = await bodyJson<{ file: string }>(req);
        if (!body.file) { apiError(res, 400, 'Required: file'); return true; }
        // P0-09: the server operator's trust context decides; a request cannot add pins or allow flags.
        const { loadTrustContext, requestTrustOverride } = await import('../trust/index.js');
        const refused = requestTrustOverride(body);
        if (refused) { apiError(res, 400, refused); return true; }
        const { pluginPrintCli } = await import('../plugins/pluginCli.js');
        const out = pluginPrintCli(requestFile(workspace, body.file, 'check'), loadTrustContext());
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin print failed');
      }
      return true;
    }

    // POST /api/v1/plugins/init — initialize signed plugin workspace
    if (pathname === '/api/v1/plugins/init' && method === 'POST') {
      try {
        const { pluginInitCli } = await import('../plugins/pluginCli.js');
        const out = pluginInitCli(workspace);
        apiSuccess(res, { initialized: true, ...out }, 201);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin init failed');
      }
      return true;
    }

    // GET /api/v1/plugins/workspace-verify — verify workspace plugin integrity
    if (pathname === '/api/v1/plugins/workspace-verify' && method === 'GET') {
      try {
        const { pluginWorkspaceVerifyCli } = await import('../plugins/pluginCli.js');
        const out = pluginWorkspaceVerifyCli(workspace);
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin workspace-verify failed');
      }
      return true;
    }

    // GET /api/v1/plugins/list — list installed plugins
    if (pathname === '/api/v1/plugins/list' && method === 'GET') {
      try {
        const { pluginListCli } = await import('../plugins/pluginCli.js');
        const out = pluginListCli(workspace);
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin list failed');
      }
      return true;
    }

    // GET /api/v1/plugins/registries — list workspace registry configuration
    if (pathname === '/api/v1/plugins/registries' && method === 'GET') {
      try {
        const { pluginRegistriesListCli } = await import('../plugins/pluginCli.js');
        const out = pluginRegistriesListCli(workspace);
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin registries list failed');
      }
      return true;
    }

    // POST /api/v1/plugins/registries-apply — apply and sign workspace registries
    if (pathname === '/api/v1/plugins/registries-apply' && method === 'POST') {
      try {
        const body = await bodyJson<{ config: Record<string, unknown> }>(req);
        if (!body.config) { apiError(res, 400, 'Required: config'); return true; }
        const { pluginRegistryApplyCli } = await import('../plugins/pluginCli.js');
        const out = pluginRegistryApplyCli({ workspace, config: body.config });
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin registries-apply failed');
      }
      return true;
    }

    // POST /api/v1/plugins/registry/init — initialize local registry
    if (pathname === '/api/v1/plugins/registry/init' && method === 'POST') {
      try {
        const body = await bodyJson<{ dir: string; registryId?: string; registryName?: string }>(req);
        if (!body.dir) { apiError(res, 400, 'Required: dir'); return true; }
        const { pluginRegistryInitCli } = await import('../plugins/pluginCli.js');
        const out = pluginRegistryInitCli({ dir: requestFile(workspace, body.dir, 'write'), registryId: body.registryId, registryName: body.registryName });
        apiSuccess(res, out, 201);
      } catch (err) {
        apiError(res, err instanceof RegistryRefused ? 409 : 500, err instanceof Error ? err.message : 'Plugin registry init failed');
      }
      return true;
    }

    // POST /api/v1/plugins/registry/publish — publish plugin into registry
    if (pathname === '/api/v1/plugins/registry/publish' && method === 'POST') {
      try {
        const body = await bodyJson<{ dir: string; pluginFile: string; registryKeyPath: string }>(req);
        if (!body.dir || !body.pluginFile || !body.registryKeyPath) {
          apiError(res, 400, 'Required: dir, pluginFile, registryKeyPath'); return true;
        }
        const { pluginRegistryPublishCli } = await import('../plugins/pluginCli.js');
        const out = pluginRegistryPublishCli({ dir: requestFile(workspace, body.dir, 'write'), pluginFile: requestFile(workspace, body.pluginFile, 'check'), registryKeyPath: requestRegistryKey(workspace, body.registryKeyPath) });
        apiSuccess(res, out, 201);
      } catch (err) {
        apiError(res, err instanceof RegistryRefused ? 409 : 500, err instanceof Error ? err.message : 'Plugin registry publish failed');
      }
      return true;
    }

    // POST /api/v1/plugins/registry/verify — verify registry signature
    if (pathname === '/api/v1/plugins/registry/verify' && method === 'POST') {
      try {
        const body = await bodyJson<{ dir: string }>(req);
        if (!body.dir) { apiError(res, 400, 'Required: dir'); return true; }
        const { loadTrustContext, requestTrustOverride } = await import('../trust/index.js');
        const refused = requestTrustOverride(body);
        if (refused) { apiError(res, 400, refused); return true; }
        const { pluginRegistryVerifyCli } = await import('../plugins/pluginCli.js');
        const out = pluginRegistryVerifyCli(requestFile(workspace, body.dir, 'check'), loadTrustContext());
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin registry verify failed');
      }
      return true;
    }

    // POST /api/v1/plugins/search — search a plugin registry
    if (pathname === '/api/v1/plugins/search' && method === 'POST') {
      try {
        const body = await bodyJson<{ registry: string; query?: string }>(req);
        if (!body.registry) { apiError(res, 400, 'Required: registry'); return true; }
        const { pluginSearchCli } = await import('../plugins/pluginCli.js');
        const { resolvePluginRegistryBase } = await import('../plugins/pluginStore.js');
        const out = await withWorkspaceScope(workspace, () => pluginSearchCli({ ...body, registry: /^https?:/.test(body.registry) ? resolvePluginRegistryBase(body.registry, workspace) : requestFile(workspace, body.registry, 'check') }));
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin search failed');
      }
      return true;
    }

    // POST /api/v1/plugins/install — request plugin install
    if (pathname === '/api/v1/plugins/install' && method === 'POST') {
      try {
        const body = await bodyJson<{
          registryId: string; pluginRef: string; agentId?: string;
        }>(req);
        if (!body.registryId || !body.pluginRef) {
          apiError(res, 400, 'Required: registryId, pluginRef'); return true;
        }
        const { pluginInstallCli } = await import('../plugins/pluginCli.js');
        const out = await pluginInstallCli({
          workspace,
          agentId: body.agentId,
          registryId: body.registryId,
          pluginRef: body.pluginRef,
          action: 'install',
        });
        apiSuccess(res, out, 201);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin install failed');
      }
      return true;
    }

    // POST /api/v1/plugins/upgrade — request plugin upgrade
    if (pathname === '/api/v1/plugins/upgrade' && method === 'POST') {
      try {
        const body = await bodyJson<{
          registryId: string; pluginId: string; to?: string; agentId?: string;
        }>(req);
        if (!body.registryId || !body.pluginId) {
          apiError(res, 400, 'Required: registryId, pluginId'); return true;
        }
        const { pluginUpgradeCli } = await import('../plugins/pluginCli.js');
        const out = await pluginUpgradeCli({
          workspace,
          agentId: body.agentId,
          registryId: body.registryId,
          pluginId: body.pluginId,
          to: body.to ?? 'latest',
        });
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin upgrade failed');
      }
      return true;
    }

    // POST /api/v1/plugins/remove — request plugin removal
    if (pathname === '/api/v1/plugins/remove' && method === 'POST') {
      try {
        const body = await bodyJson<{ pluginId: string; agentId?: string }>(req);
        if (!body.pluginId) { apiError(res, 400, 'Required: pluginId'); return true; }
        const { pluginRemoveCli } = await import('../plugins/pluginCli.js');
        const out = pluginRemoveCli({
          workspace,
          agentId: body.agentId,
          pluginId: body.pluginId,
        });
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin remove failed');
      }
      return true;
    }

    // POST /api/v1/plugins/execute — execute approved plugin action
    if (pathname === '/api/v1/plugins/execute' && method === 'POST') {
      try {
        const body = await bodyJson<{ approvalRequestId: string }>(req);
        if (!body.approvalRequestId) { apiError(res, 400, 'Required: approvalRequestId'); return true; }
        const { pluginExecuteCli } = await import('../plugins/pluginCli.js');
        const out = pluginExecuteCli({ workspace, approvalRequestId: body.approvalRequestId });
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin execute failed');
      }
      return true;
    }

    // POST /api/v1/plugins/registry-fingerprint — compute registry pubkey fingerprint
    if (pathname === '/api/v1/plugins/registry-fingerprint' && method === 'POST') {
      try {
        const body = await bodyJson<{ pubkeyPath: string }>(req);
        if (!body.pubkeyPath) { apiError(res, 400, 'Required: pubkeyPath'); return true; }
        const { pluginRegistryFingerprintFromFile } = await import('../plugins/pluginCli.js');
        const fingerprint = pluginRegistryFingerprintFromFile(requestFile(workspace, body.pubkeyPath, 'check'));
        apiSuccess(res, { fingerprint });
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Plugin registry-fingerprint failed');
      }
      return true;
    }

    return false;
  }

  return false;
}
