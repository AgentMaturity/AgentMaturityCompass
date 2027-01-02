/** One page about some days, for an owner or an auditor to save and hand on (docs/EVIDENCE_SUMMARY.md). */
import { daysPage } from "../evidence/daysPage.js";
import { daysSummary, SummaryDaysError } from "../evidence/daysSummary.js";
import { apiError } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";

export const handleEvidenceSummaryRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  if (pathname !== "/api/v1/days-summary" || method !== "GET") return false;
  res.setHeader("cache-control", "no-store");
  if (!context.roles?.has("OWNER") && !context.roles?.has("AUDITOR")) { apiError(res, 403, "Only an owner or an auditor can save this page."); return true; }
  const asked = new URL(req.url ?? pathname, "http://amc.invalid").searchParams, from = asked.get("from") ?? "", to = asked.get("to") ?? "";
  if (asked.size !== 2) { apiError(res, 400, "Choose a first and a last day."); return true; }
  try {
    const page = daysPage(daysSummary(context.workspace, from, to));
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-disposition": `attachment; filename="amc-${from}-to-${to}.html"`, "x-content-type-options": "nosniff" });
    res.end(page);
  } catch (error) {
    if (!(error instanceof SummaryDaysError)) throw error;
    apiError(res, 400, error.message);
  }
  return true;
};
