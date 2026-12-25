import { requestCase, caseDownload, hasShare, reviewerCopy } from "../audit/caseShare.js";
import { optionalRequestFile } from "../api/requestFile.js";
import {
  auditBinderExportExecuteForApi,
  auditBinderExportRequestForApi,
  auditBinderExportForApi,
  auditBindersForApi,
  type auditBinderVerifyForApi
} from "../audit/auditApi.js";
import type { ServerResponse } from "node:http";
import { AdminTokenApprovalRefusedError } from "../approvals/adminTokenApproval.js";
import { resolveAgentId } from "../fleet/paths.js";

import type { IncomingMessage } from "node:http";
import { isDirectPerson } from "./directPerson.js";
import type { AuthContext } from "./toolhubIntentAuthority.js";
import { type CaseActor, confirmationSchema } from "../audit/caseSchema.js";
import { previewCase, sealCase } from "../audit/caseReview.js";
import type { AuditPublicationOptions } from "../audit/binderPublication.js";
import { AuditSelectionError, parseAuditInput, auditRequestId, exportSelection, parseScope } from "../audit/auditSelection.js";
import { parseProviderFrame } from "../utils/json.js";

function directOwner(req: IncomingMessage, auth: AuthContext): CaseActor | null {
  if (
    auth.isAdmin ||
    auth.agentId ||
    !auth.userId ||
    !auth.username ||
    !auth.nativeCsrfToken ||
    auth.userId === "local-demo" ||
    !auth.scopes.has("console:session") ||
    !isDirectPerson(req, { authSource: auth.sessionAuthSource ?? "", roles: [...auth.roles] }, "OWNER")
  )
    return null;
  return { id: auth.userId, name: auth.username };
}

function reviewedBody(text: string): unknown {
  try {
    return parseProviderFrame(text || "{}", true);
  } catch {
    throw new AuditSelectionError("Send one complete value for each field.");
  }
}

export async function reviewedPost(
  workspace: string,
  req: IncomingMessage,
  auth: AuthContext,
  preview: boolean,
  text: string,
  options: AuditPublicationOptions
): Promise<{ status: 200 | 202 | 403; body: unknown }> {
  const body = reviewedBody(text);
  const reviewed = preview || (body && typeof body === "object" && ("reviewId" in body || "digest" in body));
  const legacy = reviewed ? null : parseAuditInput(exportSelection, body);
  if ((legacy?.externalShare || legacy?.approvalRequestId) && (auth.isAdmin || !auth.username))
    throw new AdminTokenApprovalRefusedError(
      "Sign in as an owner to share a full report. A shared token cannot identify the requester."
    );
  const actor = directOwner(req, auth);
  if (!actor || req.headers["x-amc-native-csrf"] !== auth.nativeCsrfToken)
    return { status: 403, body: { error: "Open AMC directly on this computer and sign in as an owner." } };
  options.beforePublish?.();
  if (legacy) {
    if (legacy.approvalRequestId)
      return {
        status: 200,
        body: await auditBinderExportExecuteForApi(
          {
            workspace,
            approvalRequestId: legacy.approvalRequestId
          },
          options
        )
      };
    const input = { workspace, ...parseScope(legacy), outFile: optionalRequestFile(workspace, legacy.outFile, "write") };
    if (legacy.externalShare)
      return {
        status: 202,
        body: auditBinderExportRequestForApi(
          { ...input, initiator: actor.name, agentId: resolveAgentId(workspace, "default") },
          options
        )
      };
    return { status: 200, body: await auditBinderExportForApi(input, options) };
  }
  if (preview) return { status: 200, body: await previewCase(workspace, actor, body, options) };
  const confirm = parseAuditInput(confirmationSchema, body);
  if (confirm.externalShare) return { status: 202, body: requestCase(workspace, actor, confirm) };
  return { status: 200, body: await sealCase(workspace, actor, confirm, options) };
}

function person(auth: AuthContext): CaseActor | null {
  if (
    auth.isAdmin ||
    !auth.username ||
    auth.agentId ||
    !auth.userId ||
    !auth.nativeCsrfToken ||
    !auth.scopes.has("console:session") ||
    auth.userId === "local-demo" ||
    !auth.sessionAuthSource
  )
    return null;
  return { id: auth.userId, name: auth.username };
}

type Reply = (res: ServerResponse, status: number, body: unknown) => void;
export function sendCase(
  workspace: string,
  req: IncomingMessage,
  res: ServerResponse,
  auth: AuthContext,
  id: string,
  authorize: () => void,
  json: Reply
): void {
  res.setHeader("Cache-Control", "private, no-store");
  const actor = person(auth);
  if (!actor) {
    json(res, 403, { error: "Sign in as an auditor or owner to save a file." });
    return;
  }
  if (req.url?.includes("?") || req.headers.range) throw new AuditSelectionError("Choose one complete case file.");
  const result = caseDownload(workspace, auditRequestId(id), Boolean(directOwner(req, auth)));
  authorize();
  if (result.status !== 200) {
    json(res, result.status, { code: result.code, error: result.error });
    return;
  }
  res.setHeader("Content-Type", "application/gzip");
  res.setHeader("Content-Disposition", 'attachment; filename="case-' + result.sha256.slice(0, 16) + '.amcaudit"');
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Length", result.bytes.length);
  res.setHeader("X-AMC-Check", "Check the seal and code before relying on this file.");
  res.end(result.bytes);
}

export function sendReview(
  workspace: string,
  req: IncomingMessage,
  res: ServerResponse,
  auth: AuthContext,
  id: string,
  authorize: () => void,
  json: Reply
): void {
  res.setHeader("Cache-Control", "private, no-store");
  const actor = person(auth);
  if (!actor) {
    json(res, 403, { error: "Sign in as a reviewer." });
    return;
  }
  if (req.url?.includes("?")) throw new AuditSelectionError("Choose one request.");
  const approvalRequestId = auditRequestId(id);
  try {
    const copy = reviewerCopy(workspace, approvalRequestId, actor, [...auth.roles]);
    authorize();
    if (!copy) json(res, 403, { error: "Only another eligible reviewer can read this copy." });
    else json(res, 200, copy);
  } catch {
    if (!res.headersSent) json(res, 404, { error: "AMC cannot find this review. Ask the owner for a new request." });
  }
}

type Inventory = ReturnType<typeof auditBindersForApi>;
type VisibleExport = Omit<Inventory["exports"][number], "checkCode"> & { checkCode?: string };
export function visibleInventory(
  workspace: string,
  req: IncomingMessage,
  auth: AuthContext
): Omit<Inventory, "exports"> & { exports: VisibleExport[] } {
  const inventory = auditBindersForApi(workspace);
  if (directOwner(req, auth)) return inventory;
  const signedIn = person(auth) && (auth.roles.has("OWNER") || auth.roles.has("AUDITOR"));
  const cache = inventory.cache;
  return {
    ...inventory,
    cache: cache.workspace ? { ...cache, workspace: { ...cache.workspace, caseFile: undefined } } : cache,
    exports: inventory.exports.map((row) =>
      signedIn && hasShare(workspace, row.binderId, row.sha256) ? row : { ...row, checkCode: undefined }
    )
  };
}

export function visibleVerification(
  req: IncomingMessage,
  auth: AuthContext,
  result: ReturnType<typeof auditBinderVerifyForApi>
): ReturnType<typeof auditBinderVerifyForApi> {
  if (directOwner(req, auth) || !("binder" in result) || !result.binder || result.binder.v !== 1 || !result.binder.caseFile)
    return result;
  return { ...result, binder: { ...result.binder, caseFile: undefined } };
}
