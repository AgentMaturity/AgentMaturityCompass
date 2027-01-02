import { z } from "zod";
import { readDropLimits, saveDropLimits } from "../drift/driftLimits.js";
import { resolveAgentId } from "../fleet/paths.js";
import { StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { apiSuccess, pathParam } from "./apiHelpers.js";
import { AGENT_ID } from "./consoleReadRoutes2.js";
import type { ApiRouteHandler } from "./index.js";
import { answerRefusal, notUnderstood, ownerInput, ownerOf } from "./ownerRoute.js";

/**
 * "Watch the score" on the page of an agent (docs/HELPERS.md): look at the limits first, then sign the same bytes. Only an
 * owner who signed in at this computer. The limits pause nothing, so they need no password, like the first drift rules.
 */
const NOTHING = "Nothing changed.", digest = z.string().regex(/^[a-f0-9]{64}$/), fall = z.number().min(0.1).max(5).nullable();
const body = z.strictObject({ limits: z.strictObject({ overall: fall, area: fall, evidence: z.number().min(1).max(100).nullable() }).nullable(),
  tell: z.boolean(), seen: z.union([digest, z.literal("")]), approve: digest.optional() });

export const handleScoreLimitsRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  const agentId = pathParam(pathname, "/api/v1/agents/:id/score-limits")?.id;
  if (agentId === undefined || (method !== "GET" && method !== "POST")) return false;
  res.setHeader("cache-control", "no-store");
  try {
    const { userId, username } = ownerOf(context), { workspace } = context;
    const answer = (data: unknown): true => { if (context.revalidateAuthority?.() !== false) apiSuccess(res, data); return true; };
    if (!AGENT_ID.test(agentId) || resolveAgentId(workspace, agentId) !== agentId) throw notUnderstood();
    if (method === "GET") return answer(readDropLimits(workspace, agentId));
    const input = await ownerInput(req, context, body, NOTHING);
    const save = (approve?: string): ReturnType<typeof saveDropLimits> => saveDropLimits(workspace, userId, { limits: input.limits, tell: input.tell, seen: input.seen, ...(approve === undefined ? {} : { approve }) },
      () => { if (context.revalidateAuthority?.() === false) throw new StepRefusal(403, "NO_ACCESS", "The sign-in ended."); });
    const look = await save();
    if (input.approve === undefined) return answer(look);
    const row = (auditType: string): Promise<unknown> => writeStudioAuditEventAsync({ workspace, auditType, severity: "MEDIUM",
      payload: { by: "page", user: userId, username, limits: input.limits, tell: input.tell, fingerprint: input.approve } });
    await row("SCORE_LIMITS_DECIDED");
    try { await save(input.approve); } catch (error) { await row("SCORE_LIMITS_FAILED"); throw error; }
    return answer(readDropLimits(workspace, agentId));
  } catch (error) { answerRefusal(res, error); return true; }
};
