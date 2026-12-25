/** Who changed which setting of the workspace (docs/SETTINGS.md). Everybody who signed in reads the settings and what changed; only an owner or an auditor reads who did it. */
import { settingHistory } from "../evidence/settingChanges.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";

const MOST = 200;

export const handleSettingChangesRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  if (pathname !== "/api/v1/setting-changes" || method !== "GET") return false;
  res.setHeader("cache-control", "no-store");
  if (new URL(req.url ?? pathname, "http://amc.invalid").search !== "") { apiError(res, 400, "AMC did not understand this request. Open the page again."); return true; }
  const { changes, unread } = settingHistory(context.workspace, context.roles ?? new Set());
  apiSuccess(res, { changes: changes.slice(0, MOST), more: Math.max(0, changes.length - MOST), unread });
  return true;
};
