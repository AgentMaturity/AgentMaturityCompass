import * as policyPacks from "../policyPacks/packCli.js";
/**
 * complianceRouter.ts — Compliance, policy, waiver, and regulatory scoring API routes.
 * Full parity with: amc compliance *, amc policy *, amc waiver *,
 *   amc eu-ai-act, amc owasp-llm, amc regulatory-readiness
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { fleetSelection, reportComparison, reportSelection } from '../compliance/reportSelection.js';
import { readReportText, validReportPath } from './complianceFiles.js';
import { handleAiRulesRoute } from './aiRulesRouter.js';
import { handleKeptSettingsRoute } from './keptSettingsRouter.js';
import { handleRulesRoute } from './rulesRouter.js';
import type { SigningRequest } from '../studio/studioPassword.js';
import { verifyUsersConfigSignature } from '../auth/authApi.js';
import { z } from 'zod';
import { bodyJson, bodyJsonSchema, bodyWithoutQuery, apiRequestError, apiSuccess, apiError, isRequestBodyError, pathParam, queryParam } from './apiHelpers.js';
import { verifyTrustConfigSignature } from '../trust/trustConfig.js';
import { KEY_PROVIDER_ERRORS, KeyProviderError } from '../keys/provider.js';
import { KeyRevokedError } from '../keys/keyRevocations.js';
import { assertVaultMaySign } from '../keys/signingKeys.js';
import { isVaultLockedError } from '../vault/vaultLockedError.js';

const SCOPE_TEMPLATE_ERROR_CODES = new Set([
  'TEMPLATE_NOT_FOUND',
  'PACK_NOT_FOUND',
  'BASELINE_UNTRUSTED',
  'POLICY_SCHEMA_INVALID',
  'POLICY_DUPLICATE_ACTION',
  'PACK_SCOPE_INCOMPLETE',
  'CONFIRMATION_REQUIRED',
  'STATE_CHANGED',
  'LOCK_BUSY',
  'APPLY_FAILED',
]);

const ACTION_EVIDENCE_LOGIC_ERROR_CODES = new Set([
  'ACTION_RULE_MISSING',
  'BASELINE_UNTRUSTED',
  'POLICY_SCHEMA_INVALID',
  'POLICY_DUPLICATE_ACTION',
  'LOGIC_INVALID',
  'NO_EVIDENCE_GATES',
  'CONFIRMATION_REQUIRED',
  'ALTERNATIVE_ACK_REQUIRED',
  'STATE_CHANGED',
  'LOCK_BUSY',
  'APPLY_FAILED',
]);

function actionEvidenceLogicErrorCode(error: unknown): string | null {
  if (!(error instanceof Error) || error.name !== 'ActionEvidenceLogicError') return null;
  const code = (error as Error & { code?: unknown }).code;
  return typeof code === 'string' && ACTION_EVIDENCE_LOGIC_ERROR_CODES.has(code) ? code : null;
}

function actionEvidenceLogicHttpStatus(error: unknown): number {
  if (isRequestBodyError(error)) return error.statusCode;
  const code = actionEvidenceLogicErrorCode(error);
  if (!code) return 500;
  if (code === 'LOCK_BUSY') return 423;
  if (code === 'APPLY_FAILED') return 500;
  if (
    code === 'BASELINE_UNTRUSTED'
    || code === 'CONFIRMATION_REQUIRED'
    || code === 'ALTERNATIVE_ACK_REQUIRED'
    || code === 'STATE_CHANGED'
  ) return 409;
  return 400;
}

function actionEvidenceLogicHttpMessage(error: unknown): string {
  const code = actionEvidenceLogicErrorCode(error);
  if (code && error instanceof Error) return `${code}: ${error.message}`;
  if (isRequestBodyError(error) && error.statusCode === 413) return error.message;
  return isRequestBodyError(error)
    ? 'LOGIC_INVALID: Invalid Action Policy evidence-logic request.'
    : 'APPLY_FAILED: Action Policy evidence-logic operation failed.';
}

function scopeTemplateErrorCode(error: unknown): string | null {
  if (!(error instanceof Error) || error.name !== 'ScopeTemplateError') return null;
  const code = (error as Error & { code?: unknown }).code;
  return typeof code === 'string' && SCOPE_TEMPLATE_ERROR_CODES.has(code) ? code : null;
}

function scopeTemplateHttpStatus(error: unknown): number {
  if (isRequestBodyError(error)) return error.statusCode;
  const code = scopeTemplateErrorCode(error);
  if (!code) return 500;
  if (code === 'LOCK_BUSY') return 423;
  if (code === 'APPLY_FAILED') return 500;
  if (
    code === 'BASELINE_UNTRUSTED'
    || code === 'CONFIRMATION_REQUIRED'
    || code === 'STATE_CHANGED'
  ) return 409;
  return 400;
}

function scopeTemplateHttpMessage(error: unknown): string {
  const code = scopeTemplateErrorCode(error);
  if (code && error instanceof Error) return `${code}: ${error.message}`;
  if (isRequestBodyError(error) && error.statusCode === 413) return error.message;
  return isRequestBodyError(error) ? 'INVALID_REQUEST: Invalid scope template request.' : 'APPLY_FAILED: Scope template operation failed.';
}

async function sourceError(res: ServerResponse, error: unknown) {
  const { WatchError } = await import('../compliance/regulatory/workspaceWatch.js');
  if (error instanceof WatchError) apiError(res, error.status, error.message);
  else apiRequestError(res, error, 'The source check could not be completed.');
}

export async function handleComplianceRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  revalidateAuthority?: () => boolean,
  browserOwnerId?: string,
  signing?: SigningRequest
): Promise<boolean> {
  // ── Compliance routes (/api/v1/compliance/*) ───────────────────
  if (pathname.startsWith('/api/v1/compliance')) {


    // POST /api/v1/compliance/init — create and sign compliance-maps.yaml
    if (pathname === '/api/v1/compliance/init' && method === 'POST') {
      try {
        const { initComplianceMapsCli } = await import('../compliance/complianceCli.js');
        const out = initComplianceMapsCli(workspace);
        apiSuccess(res, { path: out.path, sigPath: out.sigPath }, 201);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Compliance init failed');
      }
      return true;
    }

    // GET /api/v1/compliance/verify — verify compliance maps signature
    if (pathname === '/api/v1/compliance/verify' && method === 'GET') {
      try {
        const { verifyComplianceMapsCli } = await import('../compliance/complianceCli.js');
        const out = verifyComplianceMapsCli(workspace);
        apiSuccess(res, out);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Compliance verify failed');
      }
      return true;
    }

    // POST /api/v1/compliance/report — generate evidence-linked compliance report
    if (pathname === '/api/v1/compliance/report' && method === 'POST') {
      try {
        const body = await bodyWithoutQuery(req, reportSelection);
        const format = body.format ?? (body.outFile.toLowerCase().endsWith('.json') ? 'json' : 'md');
        const { complianceReportCli } = await import('../compliance/complianceCli.js');
        if (revalidateAuthority?.() === false) return true;
        if (!validReportPath(workspace, body.outFile, format)) {
          apiError(res, 400, 'Choose a new workspace-relative .json or .md file matching the report format.'); return true;
        }
        const out = complianceReportCli({ workspace, ...body, format, createOnly: true });
        apiSuccess(res, {
          outFile: body.outFile, framework: body.framework, ...(body.station ? { station: body.station } : {}),

          // Null when no category had control-bound evidence (not evaluated), never a default 0.
          coverageScore: out.report.coverage.score,
          coverageEvaluated: out.report.coverage.evaluated,
          // Experimental until a named expert signs off, with the family's currency flags (P1-45).
          familyReview: out.report.familyReview,
        }, 201);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') apiError(res, 409, 'This file exists. Choose a new report name.');
        else apiRequestError(res, err, 'Compliance report failed', 500);
      }
      return true;
    }

    // POST /api/v1/compliance/fleet — generate fleet compliance summary
    if (pathname === '/api/v1/compliance/fleet' && method === 'POST') {
      try {
        const body = await bodyWithoutQuery(req, fleetSelection);
        const { complianceFleetReportCli } = await import('../compliance/complianceCli.js');
        if (revalidateAuthority?.() === false) return true;
        const report = complianceFleetReportCli({ workspace, ...body });

        apiSuccess(res, report);
      } catch (err) {
        apiRequestError(res, err, 'Fleet compliance report failed', 500);
      }
      return true;
    }

    // POST /api/v1/compliance/diff — diff two compliance report JSON files
    if (pathname === '/api/v1/compliance/diff' && method === 'POST') {
      try {
        const body = await bodyWithoutQuery(req, reportComparison);
        const { complianceDiffCli } = await import('../compliance/complianceCli.js');
        if (revalidateAuthority?.() === false) return true;
        const a = readReportText(workspace, body.reportA), b = readReportText(workspace, body.reportB);
        if (a === null || b === null) {
          apiError(res, 400, 'Choose two workspace-relative JSON report files up to 16 MiB each.'); return true;
        }
        const diff = complianceDiffCli(a, b);

        apiSuccess(res, diff);
      } catch (err) {
        apiRequestError(res, err, 'Choose two valid compliance reports.');
      }
      return true;
    }

    // GET /api/v1/compliance/regulatory/feeds — list configured regulatory feeds
    if (pathname === '/api/v1/compliance/regulatory/feeds' && method === 'GET') {
      try {
        const { sourceCatalog } = await import('../compliance/regulatory/feeds.js');
        const feeds = sourceCatalog();
        apiSuccess(res, { feeds, count: feeds.length });
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Failed to list regulatory feeds');
      }
      return true;
    }

    // POST /api/v1/compliance/regulatory/check — check all feeds for regulatory changes
    if (pathname === '/api/v1/compliance/regulatory/check' && method === 'POST') {
      try {
        const query = new URL(req.url ?? pathname, 'http://localhost').searchParams;
        if (query.size > 0) {
          apiError(res, 400, 'Use the request body to choose a framework.'); return true;
        }
        const { checkSources } = await import('../compliance/regulatory/workspaceWatch.js');
        apiSuccess(res, await checkSources(workspace, await bodyJson(req), revalidateAuthority));
      } catch (err) {
        if (!res.writableEnded) await sourceError(res, err);
      }
      return true;
    }

    // GET /api/v1/compliance/regulatory/changes — get recent regulatory changes
    if (pathname === '/api/v1/compliance/regulatory/changes' && method === 'GET') {
      try {
        const { readSourceHistory } = await import('../compliance/regulatory/workspaceWatch.js');
        const query = new URL(req.url ?? pathname, 'http://localhost').searchParams;
        if (query.size !== new Set(query.keys()).size) {
          apiError(res, 400, 'Send each source filter once.'); return true;
        }
        if (revalidateAuthority?.() === false) return true;
        apiSuccess(res, readSourceHistory(workspace, Object.fromEntries(query)));
      } catch (err) {
        if (!res.writableEnded) await sourceError(res, err);
      }
      return true;
    }

    return false;
  }

  // ── Policy routes (/api/v1/policy/*) ───────────────────────────
  if (pathname.startsWith('/api/v1/policy')) {
    if (pathname === '/api/v1/policy/settings' && (method === 'GET' || method === 'POST')) return handleKeptSettingsRoute(pathname, method, req, res, workspace, revalidateAuthority, browserOwnerId);
    if (pathname === '/api/v1/policy/ai-rules' || pathname === '/api/v1/policy/ai-rules/earlier' || pathname === '/api/v1/policy/ai-rules/try' || pathname === '/api/v1/policy/ai-rules/sentences' || pathname === '/api/v1/policy/ai-rules/bring') return handleAiRulesRoute(pathname, method, req, res, workspace, revalidateAuthority, browserOwnerId, signing);
    if (pathname === '/api/v1/policy/working-rules' || pathname === '/api/v1/policy/agent-rules') return handleRulesRoute(pathname, method, req, res, workspace, revalidateAuthority, browserOwnerId);
    if (pathname === '/api/v1/policy/action/evidence-logic' && method === 'GET') {
      try {
        const actionClass = queryParam(req.url ?? pathname, 'actionClass');
        if (!actionClass) {
          apiError(res, 400, 'ACTION_RULE_MISSING: actionClass query parameter is required.');
          return true;
        }
        const { inspectActionEvidenceLogic } = await import('../enforce/actionEvidenceLogic.js');
        apiSuccess(res, inspectActionEvidenceLogic({ workspace, actionClass }));
      } catch (error) {
        apiError(res, actionEvidenceLogicHttpStatus(error), actionEvidenceLogicHttpMessage(error));
      }
      return true;
    }

    if (pathname === '/api/v1/policy/action/evidence-logic/compile' && method === 'POST') {
      try {
        const module = await import('../enforce/actionEvidenceLogic.js');
        const body = await bodyJsonSchema(req, module.actionEvidenceLogicCompileRequestSchema);
        apiSuccess(res, module.compileActionEvidenceLogic({ workspace, ...body }));
      } catch (error) {
        apiError(res, actionEvidenceLogicHttpStatus(error), actionEvidenceLogicHttpMessage(error));
      }
      return true;
    }

    if (pathname === '/api/v1/policy/action/evidence-logic/apply' && method === 'POST') {
      try {
        const users = verifyUsersConfigSignature(workspace);
        const trust = verifyTrustConfigSignature(workspace);
        if ((users.signatureExists && !users.valid) || !trust.valid) {
          apiError(res, 403, 'READ_ONLY_MODE: Signed identity or trust configuration is not valid.');
          return true;
        }
        const module = await import('../enforce/actionEvidenceLogic.js');
        const body = await bodyJsonSchema(req, module.actionEvidenceLogicApplyRequestSchema);
        apiSuccess(res, module.applyActionEvidenceLogic({ workspace, ...body }));
      } catch (error) {
        apiError(res, actionEvidenceLogicHttpStatus(error), actionEvidenceLogicHttpMessage(error));
      }
      return true;
    }

    if (pathname === '/api/v1/policy/scope-templates' && method === 'GET') {
      try {
        const { listScopeTemplates } = await import('../enforce/scopeTemplates.js');
        apiSuccess(res, { templates: listScopeTemplates() });
      } catch {
        apiError(res, 500, 'APPLY_FAILED: Scope template catalog failed.');
      }
      return true;
    }

    if (pathname === '/api/v1/policy/scope-templates/compile' && method === 'POST') {
      try {
        const { compileScopeTemplate, scopeTemplateCompileRequestSchema } = await import('../enforce/scopeTemplates.js');
        const body = await bodyJsonSchema(req, scopeTemplateCompileRequestSchema);
        apiSuccess(res, compileScopeTemplate({ workspace, ...body }));
      } catch (error) {
        apiError(res, scopeTemplateHttpStatus(error), scopeTemplateHttpMessage(error));
      }
      return true;
    }

    if (pathname === '/api/v1/policy/scope-templates/apply' && method === 'POST') {
      try {
        const { applyScopeTemplate, scopeTemplateApplyRequestSchema } = await import('../enforce/scopeTemplates.js');
        const users = verifyUsersConfigSignature(workspace);
        const trust = verifyTrustConfigSignature(workspace);
        if ((users.signatureExists && !users.valid) || !trust.valid) {
          apiError(res, 403, 'READ_ONLY_MODE: Signed identity or trust configuration is not valid.');
          return true;
        }
        const body = await bodyJsonSchema(req, scopeTemplateApplyRequestSchema);
        apiSuccess(res, applyScopeTemplate({ workspace, ...body }));
      } catch (error) {
        apiError(res, scopeTemplateHttpStatus(error), scopeTemplateHttpMessage(error));
      }
      return true;
    }

    // POST /api/v1/policy/simulate — run an existing control evaluator without recording
    if (pathname === '/api/v1/policy/simulate' && method === 'POST') {
      try {
        const simulation = await import('../enforce/controlSimulation.js');
        const body = await bodyJsonSchema(req, simulation.controlSimulationRequestSchema);
        apiSuccess(res, simulation.simulateControlDecision({ workspace, ...body }));
      } catch (err) {
        const invalidInput = isRequestBodyError(err) || (err instanceof Error && err.name === 'ControlSimulationInputError');
        apiError(
          res,
          invalidInput ? 400 : 500,
          err instanceof Error ? err.message : invalidInput ? 'Invalid control simulation request' : 'Control simulation failed',
        );
      }
      return true;
    }

    // GET /api/v1/policy/controls — project existing signed controls without mutation
    if (pathname === '/api/v1/policy/controls' && method === 'GET') {
      try {
        const { buildControlProjection } = await import('../enforce/controlProjection.js');
        apiSuccess(res, buildControlProjection(workspace));
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Control projection failed');
      }
      return true;
    }

    // POST /api/v1/policy/action/init — create and sign action policy
    if (pathname === '/api/v1/policy/action/init' && method === 'POST') {
      try {
        const { initActionPolicy } = await import('../governor/actionPolicyEngine.js');
        const created = initActionPolicy(workspace);
        apiSuccess(res, { policyPath: created.policyPath, signaturePath: created.signaturePath }, 201);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Action policy init failed');
      }
      return true;
    }

    // GET /api/v1/policy/action/verify — verify action policy signature
    if (pathname === '/api/v1/policy/action/verify' && method === 'GET') {
      try {
        const { verifyActionPolicySignature } = await import('../governor/actionPolicyEngine.js');
        const verify = verifyActionPolicySignature(workspace);
        apiSuccess(res, { valid: verify.valid, reason: verify.reason ?? null, sigPath: verify.sigPath });
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Action policy verify failed');
      }
      return true;
    }

    // POST /api/v1/policy/drift/init — preview or save the first local drift rules
    if (pathname === '/api/v1/policy/drift/init' && method === 'POST') {
      if (!browserOwnerId || !revalidateAuthority) {
        apiError(res, 403, "Sign in as a workspace owner to set up drift rules.");
        return true;
      }
      const { reviewLocalDriftRules, DriftSetupConflict } = await import("../drift/alerts.js");
      const requireCurrent = () => {
        if (revalidateAuthority() === false) {
          if (!res.headersSent) apiError(res, 403, "Sign in as a workspace owner to set up drift rules.");
          throw new Error("The workspace owner session changed.");
        }
      };
      try {
        const body = await bodyWithoutQuery(req, z.strictObject({
          preset: z.literal("local-score-v1"), approve: z.string().regex(/^[a-f0-9]{64}$/).optional()
        }));
        const result = await reviewLocalDriftRules(workspace, browserOwnerId, requireCurrent, body.approve);
        apiSuccess(res, result, result.saved ? 201 : 200);
      } catch (err) {
        if (res.headersSent) return true;
        if (err instanceof DriftSetupConflict) apiError(res, 409, err.message, err.code);
        else if (isRequestBodyError(err)) apiError(res, err.statusCode, err.message);
        else apiError(res, 409, "AMC could not confirm the drift rules. Reload and check the rules and their signed history.");
      }
      return true;
    }

    if (pathname === '/api/v1/policy/approval/edit' && method === 'POST') {
      const { editHouseApproval } = await import("./houseApproval.js");
      await editHouseApproval(req, res, workspace, browserOwnerId, revalidateAuthority);
      return true;
    }

    // POST /api/v1/policy/approval/init — create and sign approval policy
    if (pathname === '/api/v1/policy/approval/init' && method === 'POST') {
      if (!browserOwnerId || !revalidateAuthority) {
        apiError(res, 403, "Sign in as a workspace owner to set up approval rules.");
        return true;
      }
      const { createFirstApprovalPolicy, ApprovalSetupConflict } = await import("../approvals/approvalPolicyEngine.js");
      let refused = false;
      const requireCurrent = () => {
        if (refused || revalidateAuthority?.() === false) {
          refused = true;
          throw new Error("The workspace owner session changed.");
        }
      };
      try {
        await bodyWithoutQuery(req, z.strictObject({}));
        const created = await createFirstApprovalPolicy(workspace, requireCurrent, browserOwnerId);
        apiSuccess(res, { path: created.path, sigPath: created.sigPath }, 201);
      } catch (err) {
        if (refused || res.headersSent) return true;
        if (err instanceof ApprovalSetupConflict) apiError(res, 409, err.message, "APPROVAL_SETUP_CONFLICT");
        else if (isRequestBodyError(err)) apiError(res, err.statusCode, err.message);
        else apiError(res, 409, "AMC could not finish saving the approval rules. Reload and verify the rules and signing history before trying again.");
      }

      return true;
    }

    // GET /api/v1/policy/approval/verify — verify approval policy signature
    if (pathname === '/api/v1/policy/approval/verify' && method === 'GET') {
      try {
        const { verifyApprovalPolicySignature } = await import('../approvals/approvalPolicyEngine.js');
        const verify = verifyApprovalPolicySignature(workspace);
        apiSuccess(res, { valid: verify.valid, reason: verify.reason ?? null, sigPath: verify.sigPath });
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Approval policy verify failed');
      }
      return true;
    }

    // GET /api/v1/policy/pack/list — list built-in policy packs
    if (pathname === '/api/v1/policy/pack/list' && method === 'GET') {
      try {
        const { policyPackListCli } = await import('../policyPacks/packCli.js');
        const packs = policyPackListCli();
        apiSuccess(res, { packs, total: packs.length });
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Policy pack list failed');
      }
      return true;
    }

    // GET /api/v1/policy/pack/describe/:packId — describe policy pack
    const describeParams = pathParam(pathname, '/api/v1/policy/pack/describe/:packId');
    if (describeParams && method === 'GET') {
      try {
        const { policyPackDescribeCli } = await import('../policyPacks/packCli.js');
        const pack = policyPackDescribeCli(describeParams.packId!);
        apiSuccess(res, pack);
      } catch (err) {
        apiError(res, 404, err instanceof Error ? err.message : 'Policy pack not found');
      }
      return true;
    }

    // POST /api/v1/policy/pack/diff — show diff for applying a policy pack
    if (pathname === '/api/v1/policy/pack/diff' && method === 'POST') {
      try {
        const body = await bodyJson<{ packId: string; agentId?: string }>(req);
        if (!body.packId) { apiError(res, 400, 'packId required'); return true; }
        const { policyPackDiffCli } = await import('../policyPacks/packCli.js');
        const diff = policyPackDiffCli({
          workspace,
          agentId: body.agentId,
          packId: body.packId,
        });
        apiSuccess(res, diff);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Policy pack diff failed');
      }
      return true;
    }

    // POST /api/v1/policy/pack/apply — apply policy pack
    if (pathname === '/api/v1/policy/pack/apply' && method === 'POST') {
      try {
        const body = await bodyJson<{ packId: string; agentId?: string }>(req);
        if (!body.packId) { apiError(res, 400, 'packId required'); return true; }
        const beforePublish = () => {
          if (revalidateAuthority?.() === false) {
            if (!res.headersSent) apiError(res, 403, 'authenticated authority changed while policy-pack application was prepared');
            throw new Error('policy-pack caller authority changed');
          }
        };
        const input = { workspace, agentId: body.agentId, packId: body.packId }; beforePublish();
        const applied = revalidateAuthority === undefined ? policyPacks.policyPackApplyCli(input)
          : await policyPacks.policyPackApplyCliAsync(input, { beforePublish });
        apiSuccess(res, applied);
      } catch (err) {
        if (res.headersSent) return true;
        if (err instanceof KeyProviderError && Object.hasOwn(KEY_PROVIDER_ERRORS, err.code)) { apiError(res, KEY_PROVIDER_ERRORS[err.code], err.code + ': policy-pack signing refused'); return true; }
        if (err instanceof KeyRevokedError) { apiError(res, 409, 'KEY_REVOKED: policy-pack signing key was revoked'); return true; }
        apiError(res, 500, 'Policy pack apply failed');
      }
      return true;
    }

    // POST /api/v1/policy/debt/add — register policy debt
    if (pathname === '/api/v1/policy/debt/add' && method === 'POST') {
      try {
        const body = await bodyJson<{
          agentId?: string; requirement: string; justification: string;
          expires: string; createdBy?: string;
        }>(req);
        if (!body.requirement || !body.justification || !body.expires) {
          apiError(res, 400, 'requirement, justification, and expires required'); return true;
        }
        const debt = await import('../governor/policyCanary.js');
        const agentId = body.agentId ?? 'default';
        let expiresTs: number;
        if (/^\d+$/.test(body.expires)) {
          expiresTs = parseInt(body.expires, 10);
        } else {
          const match = body.expires.match(/^(\d+)([dhm])$/);
          if (match) {
            const val = parseInt(match[1]!, 10);
            const unit = match[2];
            const ms = unit === 'd' ? val * 86400000 : unit === 'h' ? val * 3600000 : val * 60000;
            expiresTs = Date.now() + ms;
          } else {
            expiresTs = Date.now() + 86400000;
          }
        }
        const input = {
          agentId,
          waivedRequirement: body.requirement,
          justification: body.justification,
          expiresTs,
          createdBy: body.createdBy ?? 'operator',
        };
        const beforePublish = () => {
          if (revalidateAuthority?.() === false) {
            if (!res.headersSent) apiError(res, 403, 'authenticated authority changed while the request was prepared');
            throw new Error('policy debt authority changed while signing was prepared');
          }
        };
        beforePublish();
        if (revalidateAuthority === undefined) assertVaultMaySign(workspace, 'artifact-seal');
        const entry = revalidateAuthority === undefined ? debt.registerPolicyDebt(input, workspace)
          : await debt.registerPolicyDebtAsync(input, workspace, { beforePublish });
        apiSuccess(res, { debtId: entry.debtId }, 201);
      } catch (err) {
        if (res.headersSent) return true;
        if (err instanceof KeyProviderError && Object.hasOwn(KEY_PROVIDER_ERRORS, err.code)) { apiError(res, KEY_PROVIDER_ERRORS[err.code], err.code + ': policy debt signing refused'); return true; }
        if (err instanceof KeyRevokedError) { apiError(res, 409, 'KEY_REVOKED: policy debt signing key was revoked'); return true; }
        if (isVaultLockedError(err)) { apiError(res, 423, 'VAULT_LOCKED: unlock the vault to sign policy debt'); return true; }
        apiError(res, 500, 'Policy debt registration failed');
      }
      return true;
    }

    // GET /api/v1/policy/debt/list — list active policy debt
    if (pathname === '/api/v1/policy/debt/list' && method === 'GET') {
      try {
        const agentId = queryParam(req.url ?? '', 'agentId') ?? 'default';
        const includeExpired = queryParam(req.url ?? '', 'all') === 'true';
        const { getActivePolicyDebt, getExpiredPolicyDebt } = await import('../governor/policyCanary.js');
        const active = getActivePolicyDebt(agentId);
        const expired = includeExpired ? getExpiredPolicyDebt(agentId) : [];
        apiSuccess(res, { active, expired, activeCount: active.length, expiredCount: expired.length });
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Policy debt list failed');
      }
      return true;
    }

    // POST /api/v1/policy/ops/init — create and sign ops policy
    if (pathname === '/api/v1/policy/ops/init' && method === 'POST') {
      try {
        const beforePublish = () => {
          if (revalidateAuthority?.() === false) {
            if (!res.headersSent) apiError(res, 403, 'authenticated authority changed before ops policy publication');
            throw new Error('authenticated authority changed before ops policy publication');
          }
        };
        beforePublish();
        const opsPolicy = await import('../ops/policy.js');
        // No registry async upgrade until the trusted dispatcher explicitly supplies its current-authority callback.
        const created = revalidateAuthority === undefined ? opsPolicy.initOpsPolicy(workspace) : await opsPolicy.initOpsPolicyAsync(workspace, { beforePublish });
        apiSuccess(res, { configPath: created.configPath, sigPath: created.sigPath }, 201);
      } catch (err) {
        if (res.headersSent) return true;
        if (err instanceof KeyProviderError && Object.hasOwn(KEY_PROVIDER_ERRORS, err.code)) {
          apiError(res, KEY_PROVIDER_ERRORS[err.code], err.code + ': ops policy signing refused'); return true;
        }
        apiError(res, 500, 'Ops policy init failed; inspect the policy pair before retrying');
      }
      return true;
    }

    // GET /api/v1/policy/ops/verify — verify ops policy signature
    if (pathname === '/api/v1/policy/ops/verify' && method === 'GET') {
      try {
        const { verifyOpsPolicySignature } = await import('../ops/policy.js');
        const verify = verifyOpsPolicySignature(workspace);
        apiSuccess(res, { valid: verify.valid, reason: verify.reason ?? null, sigPath: verify.sigPath });
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Ops policy verify failed');
      }
      return true;
    }

    // GET /api/v1/policy/ops/print — print effective ops policy
    if (pathname === '/api/v1/policy/ops/print' && method === 'GET') {
      try {
        const { loadOpsPolicy } = await import('../ops/policy.js');
        const policy = loadOpsPolicy(workspace);
        apiSuccess(res, policy);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Ops policy load failed');
      }
      return true;
    }

    return false;
  }

  // ── Waiver routes (/api/v1/waiver/*) ───────────────────────────
  if (pathname.startsWith('/api/v1/waiver')) {
    // POST /api/v1/waiver/request — request time-limited readiness waiver
    if (pathname === '/api/v1/waiver/request' && method === 'POST') {
      try {
        const body = await bodyJson<{ hours: number; reason: string; agentId?: string }>(req);
        if (!body.hours || !body.reason) {
          apiError(res, 400, 'hours and reason required'); return true;
        }
        const { assuranceWaiverRequestCli } = await import('../assurance/assuranceCli.js');
        const out = assuranceWaiverRequestCli({
          workspace,
          agentId: body.agentId ?? 'default',
          reason: body.reason,
          hours: body.hours,
        });
        apiSuccess(res, out, 201);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Waiver request failed');
      }
      return true;
    }

    // GET /api/v1/waiver/status — show waiver status
    if (pathname === '/api/v1/waiver/status' && method === 'GET') {
      try {
        const { assuranceWaiverStatusCli } = await import('../assurance/assuranceCli.js');
        const status = assuranceWaiverStatusCli(workspace);
        apiSuccess(res, status);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Waiver status failed');
      }
      return true;
    }

    // POST /api/v1/waiver/revoke — revoke active waiver
    if (pathname === '/api/v1/waiver/revoke' && method === 'POST') {
      try {
        const body = await bodyJson<{ waiverId?: string }>(req);
        const { assuranceWaiverRevokeCli } = await import('../assurance/assuranceCli.js');
        const out = assuranceWaiverRevokeCli({
          workspace,
          waiverId: body.waiverId,
        });
        if (!out.revoked) {
          apiError(res, 404, out.reason ?? 'No active waiver to revoke');
          return true;
        }
        apiSuccess(res, { revoked: true, waiverId: out.waiverId });
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Waiver revoke failed');
      }
      return true;
    }

    return false;
  }

  // ── Regulatory scoring routes (/api/v1/regulatory/*) ───────────
  if (pathname.startsWith('/api/v1/regulatory')) {
    // GET /api/v1/regulatory/eu-ai-act — score EU AI Act compliance
    if (pathname === '/api/v1/regulatory/eu-ai-act' && method === 'GET') {
      try {
        const { scoreEUAIActCompliance } = await import('../score/euAIActCompliance.js');
        const { detectControlSurfaceScope } = await import('../score/controlSurfaceScope.js');
        const scope = detectControlSurfaceScope(workspace);
        if (!scope.applicable) {
          // Grades AMC's own control surface; not applicable to an arbitrary workspace.
          apiError(res, 422, scope.reason);
          return true;
        }
        const result = scoreEUAIActCompliance(workspace);
        apiSuccess(res, result);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'EU AI Act scoring failed');
      }
      return true;
    }

    // GET /api/v1/regulatory/owasp-llm — score OWASP LLM Top 10 coverage
    if (pathname === '/api/v1/regulatory/owasp-llm' && method === 'GET') {
      try {
        const { scoreOWASPLLMCoverage } = await import('../score/owaspLLMCoverage.js');
        const { detectControlSurfaceScope } = await import('../score/controlSurfaceScope.js');
        const scope = detectControlSurfaceScope(workspace);
        if (!scope.applicable) {
          // Grades AMC's own control surface; not applicable to an arbitrary workspace.
          apiError(res, 422, scope.reason);
          return true;
        }
        const result = scoreOWASPLLMCoverage(workspace);
        apiSuccess(res, result);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'OWASP LLM scoring failed');
      }
      return true;
    }

    // GET /api/v1/regulatory/readiness — compute weighted regulatory readiness score
    if (pathname === '/api/v1/regulatory/readiness' && method === 'GET') {
      try {
        const agentId = queryParam(req.url ?? '', 'agentId');
        if (!agentId) { apiError(res, 400, 'agentId query parameter required'); return true; }
        const { scoreRegulatoryReadiness } = await import('../score/regulatoryReadiness.js');
        const result = scoreRegulatoryReadiness({ workspace, agentId });
        apiSuccess(res, result);
      } catch (err) {
        apiError(res, 500, err instanceof Error ? err.message : 'Regulatory readiness scoring failed');
      }
      return true;
    }

    return false;
  }

  return false;
}
