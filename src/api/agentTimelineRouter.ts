import type { IncomingMessage, ServerResponse } from "node:http";
import { buildAgentTimelineData } from "../observability/timeline.js";
import { bodyJson, apiError, apiSuccess, pathParam, queryParam } from "./apiHelpers.js";

function parsePositiveInt(value: string | undefined, fallback: number, maxValue: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.max(1, Math.min(maxValue, parsed));
}

export async function handleAgentTimelineRoute(
  pathname: string,
  method: string,
  req: IncomingMessage,
  res: ServerResponse,
  workspace = process.cwd(),
  browserOwnerId?: string,
  revalidate?: () => boolean
): Promise<boolean> {
  if (pathname === "/api/v1/agents/proposals" && method === "POST") {
    if (!browserOwnerId || !revalidate) {
      apiError(res, 403, "Use a signed-in owner session.");
      return true;
    }
    const body = await bodyJson(req);
    const { reviewPresetProposal, ProposalError } = await import("../presets/presetProposals.js");
    try {
      const result = await reviewPresetProposal(workspace, body, () => {
        if (!revalidate()) throw new Error("Session changed.");
      });
      apiSuccess(res, result);
    } catch (error) {
      if (!res.headersSent) apiError(res, 409, error instanceof ProposalError ? error.message : "Could not verify the preset. Check owner mode, vault access and the signed file.");
    }
    return true;
  }
  const params = pathParam(pathname, "/api/v1/agents/:id/timeline");
  if (!params) {
    return false;
  }

  if (method !== "GET") {
    apiError(res, 405, `Method ${method} not allowed, expected GET`);
    return true;
  }

  const agentId = params.id?.trim();
  if (!agentId) {
    apiError(res, 400, "Missing required path param: id");
    return true;
  }

  try {
    const maxRuns = parsePositiveInt(queryParam(req.url ?? "", "maxRuns"), 200, 5000);
    const maxEvidenceEvents = parsePositiveInt(queryParam(req.url ?? "", "maxEvidenceEvents"), 1000, 20_000);
    const payload = buildAgentTimelineData({
      workspace,
      agentId,
      maxRuns,
      maxEvidenceEvents
    });
    apiSuccess(res, payload);
  } catch (error) {
    apiError(res, 500, error instanceof Error ? error.message : "Internal error");
  }
  return true;
}
