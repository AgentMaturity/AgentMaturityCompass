/**
 * The steps that run without a question because somebody said "Yes, for this chat", and the way to end one. Shown to the
 * person who gave the yes, to the person whose chat it is and to owners. Everybody else reads an empty list. Whether people
 * may allow small changes for a chat in this folder is a rule of the house: everybody reads it, an owner sets it.
 */
import { askedBy } from "../approvals/approvalStudioService.js";
import { endYesForChat, shellStep, standingYesNow, type StandingStep } from "../approvals/standing/grant.js";
import { allowSmallChanges, endSmallChanges, smallChangesPermission } from "../approvals/standing/smallChanges.js";
import { askedStep } from "../evidence/sessionAudit.js";
import { loadAgentConfig } from "../fleet/registry.js";
import { z } from "zod";
import { apiError, apiSuccess, bodyJsonSchema, pathParam } from "./apiHelpers.js";
import type { ApiRouteContext, ApiRouteHandler } from "./index.js";

const PATH = "/api/v1/approvals/standing";

function agentName(workspace: string, agentId: string): string {
  try { return loadAgentConfig(workspace, agentId).agentName; } catch { return agentId; }
}

/** What this person may see, and so also end. */
function visible(context: ApiRouteContext, sessionId?: string): StandingStep[] {
  const actor = context.nativeTasks?.admissionActor;
  if (!actor || context.nativeTasks?.demo) return [];
  return standingYesNow(context.workspace, sessionId).filter(({ record, request }) => actor.isAdmin || context.roles?.has("OWNER")
    || (actor.userId !== null && (record.givenBy.userId === actor.userId
      || askedBy(request, { userId: actor.userId, authSource: context.principalId?.split(":")[1] ?? "" }))));
}

export const handleStandingRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  res.setHeader("cache-control", "no-store");
  if (!context.nativeTasks) { apiError(res, 503, "Open AMC in the browser and sign in."); return true; }
  if (pathname === PATH && method === "GET") {
    const chat = new URL(req.url ?? "/", "http://amc.invalid").searchParams.get("sessionId") ?? undefined;
    const permission = context.nativeTasks.demo ? null : smallChangesPermission(context.workspace);
    apiSuccess(res, { smallChanges: permission && { id: permission.permissionId, givenBy: permission.givenBy.username, from: permission.from }, steps: visible(context, chat).map(({ record, request }) => {
      const asked = askedStep(context.workspace, request), step = asked && shellStep(asked.call);
      return { id: record.standingId, covers: record.covers, sessionId: record.sessionId, agentId: record.agentId, agentName: agentName(context.workspace, record.agentId), command: step?.command ?? null, folder: step?.workdir ?? null,
        givenBy: record.givenBy.username, mine: record.givenBy.userId === context.nativeTasks!.admissionActor.userId, from: record.from, until: record.until };
    }) });
    return true;
  }
  const actor = context.nativeTasks.admissionActor, owner = !context.nativeTasks.demo && (actor.isAdmin || context.roles?.has("OWNER") === true);
  if (pathname === `${PATH}/small-changes` && method === "POST") {
    // The record names a person, so the token of the administrator is not enough.
    if (!owner || actor.isAdmin || actor.userId === null) { apiError(res, 403, "Only an owner can allow this.", "OWNER_REQUIRED"); return true; }
    await bodyJsonSchema(req, z.strictObject({ weaker: z.literal(true) }));
    if (context.revalidateAuthority?.() === false) return true;
    const permission = await allowSmallChanges(context.workspace, actor.userId);
    apiSuccess(res, { id: permission.permissionId, givenBy: permission.givenBy.username, from: permission.from });
    return true;
  }
  const end = pathParam(pathname, "/api/v1/approvals/standing/:id/end");
  if (end && method === "POST") {
    const permission = owner ? smallChangesPermission(context.workspace) : null;
    if (permission !== null && permission.permissionId === end.id) {
      if (context.revalidateAuthority?.() === false) return true;
      apiSuccess(res, { ended: true, signed: await endSmallChanges(context.workspace, permission, context.principal ?? "an owner") });
      return true;
    }
    const held = visible(context).find(({ record }) => record.standingId === end.id);
    if (!held) { apiError(res, 404, "This step asks already, or it is not in one of your chats.", "NOT_FOUND"); return true; }
    // The sign-in is read again: it may have ended since the request began.
    if (context.revalidateAuthority?.() === false) return true;
    const signed = await endYesForChat(context.workspace, held.record, context.principal ?? "an owner");
    apiSuccess(res, { ended: true, signed });
    return true;
  }
  return false;
};
