import { z } from "zod";
import { planAgentDetails, readAgentDetails } from "../fleet/agentDetails.js";
import { getMode } from "../mode/mode.js";
import { StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { apiSuccess, pathParam } from "./apiHelpers.js";
import { AGENT_ID } from "./consoleReadRoutes2.js";
import type { ApiRouteHandler } from "./index.js";
import { answerRefusal, notUnderstood, ownerInput, ownerOf } from "./ownerRoute.js";

const body = z.strictObject({ name: z.string().max(1_000), endDays: z.number(), reviewDays: z.number(), seen: z.string().regex(/^[a-f0-9]{64}$/) });

/** The name of an agent and how long its notes last, for the owner who signed in (docs/CONSOLE.md). First the signed row, then the change. */
export const handleAgentDetailsRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  const agentId = pathParam(pathname, "/api/v1/agents/:id/details")?.id;
  if (agentId === undefined || (method !== "GET" && method !== "POST")) return false;
  res.setHeader("cache-control", "no-store");
  try {
    const owner = ownerOf(context), { workspace } = context;
    if (!AGENT_ID.test(agentId)) throw notUnderstood();
    if (method === "GET") {
      const details = readAgentDetails(workspace, agentId);
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, details);
      return true;
    }
    const input = await ownerInput(req, context, body, "Nothing was saved.");
    if (getMode(workspace) !== "owner") throw new StepRefusal(409, "AGENT_MODE", "This workspace is set to agent mode, so nobody changes an agent here. In a terminal in this folder, type amc mode owner.");
    const change = planAgentDetails(workspace, agentId, input);
    if (context.revalidateAuthority?.() === false) return true;
    const { seen: _, ...before } = change.before;
    const record = (auditType: string): Promise<unknown> => writeStudioAuditEventAsync({ workspace, agentId, auditType, severity: "LOW",
      payload: { by: "page", user: owner.userId, username: owner.username, before, after: change.after } });
    await record("AGENT_DETAILS_CHANGED");
    try { apiSuccess(res, await change.run()); } catch (error) { await record("AGENT_DETAILS_FAILED"); throw error; }
    return true;
  } catch (error) { answerRefusal(res, error); return true; }
};
