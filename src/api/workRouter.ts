import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { limitSnapshot } from "../fleet/limitSnapshot.js";
import { AGENT_ID } from "./consoleReadRoutes2.js";
import { today } from "../evidence/workToday.js";
import { apiError, apiSuccess } from "./apiHelpers.js";

const millis = z.string().regex(/^\d{1,16}$/).transform(Number).pipe(z.number().int().nonnegative().max(8.64e15));
const limitsQuery = z.object({ agentId: z.string().regex(AGENT_ID) }).strict();
const todayQuery = z.object({ since: millis.optional(), until: millis.optional() }).strict();

export async function handleWorkRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, workspace: string): Promise<boolean> {
  if (method !== "GET") return false;
  const params = new URL(req.url ?? pathname, "http://localhost").searchParams;
  if (pathname === "/api/v1/console/limits-today") {
    const input = limitsQuery.safeParse(Object.fromEntries(params));
    if (!input.success || params.size !== 1) {
      apiError(res, 400, "Give the exact agent ID.", "INVALID_LIMIT_AGENT");
      return true;
    }
    const { agentId } = input.data;
    try {
      const snapshot = limitSnapshot(workspace, [agentId], Date.now());
      apiSuccess(res, { agentId, generatedTs: snapshot.at, ...snapshot.statuses.get(agentId) });
    } catch { apiError(res, 503, "AMC could not check the limits. Check the records and try again.", "LIMITS_UNAVAILABLE"); }
    return true;
  }
  if (pathname !== "/api/v1/console/today") return false;
  const input = todayQuery.safeParse(Object.fromEntries(params));
  const { since, until } = input.data ?? {};
  if (!input.success || params.size !== Object.keys(input.data).length || (since ?? 0) > (until ?? Date.now()) || (until ?? 0) > Date.now()) {
    apiError(res, 400, "Give the start and the end in milliseconds. The start comes first, and neither lies in the future.", "INVALID_TODAY_WINDOW");
    return true;
  }
  try { apiSuccess(res, today(workspace, since, until)); }
  catch { apiError(res, 503, "AMC could not check today's records. Try again.", "TODAY_UNAVAILABLE"); }
  return true;
}
