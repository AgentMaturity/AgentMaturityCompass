/**
 * The steps that run without a question because somebody said "Yes, for this chat", and the way to end one. Shown to the
 * person who gave the yes, to the person whose chat it is and to owners. Everybody else reads an empty list. Whether people
 * may allow small changes for a chat in this folder is a rule of the house: everybody reads it, an owner sets it.
 */
import { loadApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import { askedBy } from "../approvals/approvalStudioService.js";
import { earlierLine, teaching } from "../approvals/earlierAnswers.js";
import { chatRows, endRow, otherRows, type ListReader } from "../approvals/standing/list.js";
import { allowSmallChanges, endSmallChanges, smallChangesPermission } from "../approvals/standing/smallChanges.js";
import { StandingRefusal } from "../approvals/standing/grant.js";
import { REGULATED } from "../approvals/standing/match.js";
import { ordinaryWorkspace } from "../studio/regulatedWorkspace.js";
import { letSmallChangesRunIn } from "../studio/chatSmallChanges.js";
import { z } from "zod";
import { apiError, apiSuccess, bodyJsonSchema, pathParam } from "./apiHelpers.js";
import type { ApiRouteContext, ApiRouteHandler } from "./index.js";

const PATH = "/api/v1/approvals/standing";

const readerOf = (context: ApiRouteContext, owner: boolean): ListReader =>
  ({ userId: context.nativeTasks?.admissionActor.userId ?? null, authSource: context.principalId?.split(":")[1] ?? "", owner });

export const handleStandingRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  res.setHeader("cache-control", "no-store");
  if (!context.nativeTasks) { apiError(res, 503, "Open AMC in the browser and sign in."); return true; }
  const { admissionActor: actor, demo } = context.nativeTasks, owner = !demo && (actor.isAdmin || context.roles?.has("OWNER") === true);
  const reader = readerOf(context, owner);
  if (pathname === PATH && method === "GET") {
    const chat = new URL(req.url ?? "/", "http://amc.invalid").searchParams.get("sessionId") ?? undefined;
    const permission = demo ? null : smallChangesPermission(context.workspace);
    apiSuccess(res, { smallChanges: permission && { id: permission.permissionId, givenBy: permission.givenBy.username, from: permission.from },
      ...(!ordinaryWorkspace(context.workspace) && { noSmallChanges: REGULATED }),
      steps: demo ? [] : chatRows(context.workspace, reader, chat),
      // One chat shows its own steps. The whole folder is the list on Approvals.
      others: chat === undefined ? otherRows(context.workspace, reader) : [] });
    return true;
  }
  if (pathname === `${PATH}/earlier` && method === "GET") {
    const query = new URL(req.url ?? "/", "http://amc.invalid").searchParams, approvalRequestId = query.get("approvalRequestId");
    if (demo) { apiSuccess(res, approvalRequestId === null ? { ideas: null, answers: [], partly: false } : { line: null }); return true; }
    if (approvalRequestId === null) { apiSuccess(res, teaching(context.workspace, reader, context.roles?.has("AUDITOR") === true)); return true; }
    let line: string | null = null;
    try {
      const request = loadApprovalRequestRecord({ workspace: context.workspace, agentId: query.get("agentId") ?? "default", approvalRequestId, requireValidSignature: true });
      // Only for somebody who sees the step itself: a person who may answer it, or whose work asked.
      if (request.rolesAllowed.some((role) => context.roles?.has(role)) || askedBy(request, reader)) line = earlierLine(context.workspace, request, reader);
    } catch { /* A question that AMC cannot check has no line. The question itself says why. */ }
    apiSuccess(res, { line });
    return true;
  }
  if (pathname === PATH && method === "POST") {
    const { sessionId } = await bodyJsonSchema(req, z.strictObject({ sessionId: z.string().min(1).max(200) }));
    if (context.revalidateAuthority?.() === false) return true;
    try { const { standingId, until } = await letSmallChangesRunIn(context.workspace, context.nativeTasks.principalId, sessionId); apiSuccess(res, { id: standingId, until }); }
    catch (error) { if (!(error instanceof StandingRefusal)) throw error; apiError(res, 409, error.message, "SMALL_CHANGES_REFUSED"); }
    return true;
  }
  if (pathname === `${PATH}/small-changes` && method === "POST") {
    // The record names a person, so the token of the administrator is not enough.
    if (!owner || actor.isAdmin || actor.userId === null) { apiError(res, 403, "Only an owner can allow this.", "OWNER_REQUIRED"); return true; }
    await bodyJsonSchema(req, z.strictObject({ weaker: z.literal(true) }));
    if (context.revalidateAuthority?.() === false) return true;
    if (!ordinaryWorkspace(context.workspace)) { apiError(res, 409, REGULATED, "SMALL_CHANGES_REFUSED"); return true; }
    const permission = await allowSmallChanges(context.workspace, actor.userId);
    apiSuccess(res, { id: permission.permissionId, givenBy: permission.givenBy.username, from: permission.from });
    return true;
  }
  const id = pathParam(pathname, "/api/v1/approvals/standing/:id/end")?.id;
  if (id && method === "POST") {
    const permission = owner ? smallChangesPermission(context.workspace) : null;
    if (permission !== null && permission.permissionId === id) {
      if (context.revalidateAuthority?.() === false) return true;
      apiSuccess(res, { ended: true, signed: await endSmallChanges(context.workspace, permission, context.principal ?? "an owner") });
      return true;
    }
    // The sign-in is read again: it may have ended since the request began.
    if (context.revalidateAuthority?.() === false) return true;
    const ended = demo ? null : await endRow(context.workspace, reader, id, context.principal ?? "an owner");
    if (ended === null) { apiError(res, 404, "This step asks already, or it is not in one of your chats.", "NOT_FOUND"); return true; }
    apiSuccess(res, { ended: true, signed: ended.signed });
    return true;
  }
  return false;
};
