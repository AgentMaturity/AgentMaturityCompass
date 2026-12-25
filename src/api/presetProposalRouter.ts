import type { ApiRouteHandler } from "./index.js";
import { handleAgentWorkRoute } from "./agentWorkRouter.js";
import { handleAgentDetailsRoute } from "./agentDetailsRouter.js";
import { handleNightTestsRoute } from "./nightTestsRouter.js";
import { handleScoreLimitsRoute } from "./scoreLimitsRouter.js";
import { handleAgentTimelineRoute } from "./agentTimelineRouter.js";
import { apiError, apiSuccess, bodyJson } from "./apiHelpers.js";

export const handleAgentRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  const { workspace, browserOwnerId, revalidateAuthority: revalidate } = context;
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
  return await handleAgentDetailsRoute(pathname, method, req, res, context)
    || await handleNightTestsRoute(pathname, method, req, res, context)
    || await handleScoreLimitsRoute(pathname, method, req, res, context)
    || await handleAgentWorkRoute(pathname, method, req, res, workspace)
    || handleAgentTimelineRoute(pathname, method, req, res, workspace);
};
