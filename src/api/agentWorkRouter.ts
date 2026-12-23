import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { agentDay, countsSinceRelease } from "../evidence/agentWork.js";
import { apiError, apiSuccess, pathParam } from "./apiHelpers.js";
import { AGENT_ID } from "./consoleReadRoutes2.js";

const instant = z.union([z.string().regex(/^\d{1,16}$/).transform(Number), z.string().datetime({ offset: true }).transform(Date.parse)])
  .pipe(z.number().int().nonnegative().max(8.64e15));
const dayQuery = z.object({ from: instant, to: instant }).strict();
const countsQuery = z.object({ since: z.literal("release") }).strict();

export async function handleAgentWorkRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, workspace: string): Promise<boolean> {
  if (method !== "GET") return false;
  const day = pathParam(pathname, "/api/v1/agents/:id/day");
  const counts = pathParam(pathname, "/api/v1/agents/:id/counts");
  if (!day && !counts) return false;
  const agentId = day?.id ?? counts?.id ?? "";
  const params = new URL(req.url ?? pathname, "http://localhost").searchParams;
  const query = Object.fromEntries(params);
  if (!AGENT_ID.test(agentId) || params.size !== Object.keys(query).length) {
    apiError(res, 400, "Give the exact agent ID and each option once.", "INVALID_WORK_QUERY");
    return true;
  }
  try {
    if (day) {
      const input = dayQuery.safeParse(query);
      if (!input.success || input.data.from > input.data.to) apiError(res, 400, "Give the start and end of the day in order.", "INVALID_DAY_WINDOW");
      else apiSuccess(res, agentDay(workspace, agentId, input.data.from, input.data.to));
    } else if (!countsQuery.safeParse(query).success) {
      apiError(res, 400, "Use since=release to count work since this agent went live.", "INVALID_COUNTS_WINDOW");
    } else {
      const result = countsSinceRelease(workspace, agentId);
      if (result) apiSuccess(res, result);
      else apiError(res, 404, "AMC has no current release date for this agent.", "NO_RECORDED_RELEASE");
    }
  } catch { apiError(res, 503, "AMC could not check this agent's records. Try again.", "WORK_UNAVAILABLE"); }
  return true;
}
