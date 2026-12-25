import { quietRequest, saveQuietRule } from "../fleet/quiet.js";
import { apiError, apiSuccess, bodyJson } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";

export const handleQuietRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  if (method !== "POST" || pathname !== "/api/v1/fleet/quiet") return false;
  const { workspace, browserOwnerId, revalidateAuthority } = context;
  if (!browserOwnerId || !revalidateAuthority) {
    apiError(res, 403, "Sign in as an owner to change this interval.", "OWNER_REQUIRED");
    return true;
  }
  const input = quietRequest.safeParse(await bodyJson(req));
  if (!input.success) {
    apiError(res, 400, "Choose an agent and a whole number from 1 to 168 hours. Clear the number to turn this off.", "INVALID_QUIET_RULE");
    return true;
  }
  try {
    await saveQuietRule(workspace, input.data.agentId, input.data.everyHours, browserOwnerId, revalidateAuthority);
    apiSuccess(res, input.data);
  } catch {
    if (!res.headersSent) apiError(res, 409, "AMC could not sign this change. Check owner access and unlock the vault.", "QUIET_NOT_SIGNED");
  }
  return true;
};
