/**
 * The steps that run without a question because somebody said "Yes, for this chat", and the way to end one. Shown to the
 * person who gave the yes, to the person whose chat it is and to owners. Everybody else reads an empty list. Whether people
 * may allow small changes for a chat in this folder is a rule of the house: everybody reads it, an owner sets it.
 */
import { chatRows, endRow, otherRows, type ListReader } from "../approvals/standing/list.js";
import { allowSmallChanges, endSmallChanges, smallChangesPermission } from "../approvals/standing/smallChanges.js";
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
      steps: demo ? [] : chatRows(context.workspace, reader, chat),
      // One chat shows its own steps. The whole folder is the list on Approvals.
      others: chat === undefined ? otherRows(context.workspace, reader) : [] });
    return true;
  }
  if (pathname === `${PATH}/small-changes` && method === "POST") {
    // The record names a person, so the token of the administrator is not enough.
    if (!owner || actor.isAdmin || actor.userId === null) { apiError(res, 403, "Only an owner can allow this.", "OWNER_REQUIRED"); return true; }
    await bodyJsonSchema(req, z.strictObject({ weaker: z.literal(true) }));
    if (context.revalidateAuthority?.() === false) return true;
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
