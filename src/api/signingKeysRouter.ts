/** The public halves of the keys that sign for this workspace, for owners and auditors (docs/KEY_LIFECYCLE.md). It changes nothing. */
import { signingKeys } from "../keys/keysView.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";

export const handleSigningKeysRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  if (pathname !== "/api/v1/signing-keys" || method !== "GET") return false;
  res.setHeader("cache-control", "no-store");
  if (new URL(req.url ?? pathname, "http://amc.invalid").search !== "") { apiError(res, 400, "AMC did not understand this request. Open the page again."); return true; }
  if (!context.roles?.has("OWNER") && !context.roles?.has("AUDITOR")) { apiError(res, 403, "Only an owner or an auditor can see the keys."); return true; }
  apiSuccess(res, signingKeys(context.workspace));
  return true;
};
