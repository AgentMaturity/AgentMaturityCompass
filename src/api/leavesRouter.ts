/**
 * What leaves this computer (docs/WHAT_LEAVES.md). Everybody who may open the console reads which ways out are open. Only an owner
 * reads the names of the places, and only owners and auditors read what went out, because it tells about the chats of others.
 */
import { looksWeekly } from "../computer/newerVersion.js";
import { connectedAis, waysOut } from "../leaves/leaves.js";
import { wentOut } from "../leaves/wentOut.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";

const DAYS = 30, DAY = 86_400_000;

export const handleLeavesRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  if (pathname !== "/api/v1/leaves" && pathname !== "/api/v1/leaves/went") return false;
  res.setHeader("cache-control", "no-store");
  if (method !== "GET" || new URL(req.url ?? pathname, "http://amc.invalid").search !== "") { apiError(res, 400, "AMC did not understand this request. Open the page again."); return true; }
  const { workspace, roles = new Set<string>() } = context;
  if (pathname === "/api/v1/leaves") {
    const ais = await connectedAis(workspace, context.principalId ?? null);
    if (context.revalidateAuthority?.() === false) return true;
    apiSuccess(res, { ways: waysOut({ workspace, env: process.env, ais, weekly: roles.has("OWNER") && looksWeekly(browserPerson(context.principalId)) }, roles.has("OWNER")) });
    return true;
  }
  if (!roles.has("OWNER") && !roles.has("AUDITOR")) { apiError(res, 403, "Only an owner or an auditor can see what went out."); return true; }
  const now = Date.now();
  apiSuccess(res, wentOut(workspace, now - DAYS * DAY, now));
  return true;
};
