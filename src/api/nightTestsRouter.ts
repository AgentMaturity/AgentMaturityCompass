import { z } from "zod";
import { allPlans, STUDIO_PLAN_IDS, STUDIO_PLANS } from "../autonomy/allPlans.js";
import { resolveAgentId } from "../fleet/paths.js";
import { draftNightPlan, nightHour, noFirstScore, readNightPlans, saveNightPlan } from "../loop/nightPlans.js";
import { nextNight, nightLast, nightWaits } from "../loop/nightRun.js";
import { getMode } from "../mode/mode.js";
import { StepRefusal, type LocalOwner } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { apiSuccess, pathParam } from "./apiHelpers.js";
import { AGENT_ID } from "./consoleReadRoutes2.js";
import type { ApiRouteHandler } from "./index.js";
import { answerRefusal, notUnderstood, ownerInput, ownerOf } from "./ownerRoute.js";

/**
 * Tests by plan on the page of an agent, and "Everything AMC does by itself" on the page Schedules (docs/HELPERS.md). Only an
 * owner who signed in at this computer. Switching tests on needs the password, because attack tests ask an AI without a
 * person there. Pause only takes away and needs none. A plan of Studio goes on without one, as in the terminal.
 */
const seen = z.string().regex(/^(?:[a-f0-9]{64})?$/), NOTHING = "Nothing changed.";
const testsBody = z.discriminatedUnion("what", [
  z.strictObject({ what: z.literal("save"), seen, time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(), timeZone: z.string().max(128), afterChange: z.boolean(),
    tests: z.enum(["score", "short", "all"]), model: z.string().max(200).nullable(), password: z.string().max(1024) }),
  z.strictObject({ what: z.literal("pause"), seen })
]);
const planBody = z.strictObject({ id: z.enum(STUDIO_PLAN_IDS), on: z.boolean() });

const ownerMode = (workspace: string): void => {
  if (getMode(workspace) !== "owner") throw new StepRefusal(409, "AGENT_MODE", `This workspace is set to agent mode, so nobody changes a plan here. In a terminal in this folder, type amc mode owner. ${NOTHING}`);
};

/** The plan of one agent as its page shows it. */
function testsOf(workspace: string, agentId: string) {
  const { damaged, plans, seen: digest } = readNightPlans(workspace), plan = plans.find(one => one.agentId === agentId), last = plan ? nightLast(workspace, plan) : null;
  return { damaged, seen: digest, missing: noFirstScore(workspace, agentId), last: last && { at: last.startedTs, why: last.why, result: last.result, words: last.words },
    plan: plan ? { on: plan.on, hour: nightHour(plan), afterChange: plan.afterChange, tests: plan.tests, model: plan.model,
      next: plan.on ? nextNight(plan, last ?? undefined) : null, waits: plan.on ? nightWaits(workspace, plan) : null } : null };
}

/** First the signed row, then the change, and a row of its own when the change did not work out. */
async function recorded(workspace: string, { userId, username }: LocalOwner, about: Record<string, unknown>, run: () => Promise<unknown>): Promise<void> {
  const row = (auditType: string): Promise<unknown> => writeStudioAuditEventAsync({ workspace, auditType, severity: "MEDIUM", payload: { by: "page", user: userId, username, ...about } });
  await row("PLAN_DECIDED");
  try { await run(); } catch (error) { await row("PLAN_DECISION_FAILED"); throw error; }
}

export const handleNightTestsRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  const everything = pathname === "/api/v1/schedules/all", agentId = everything ? undefined : pathParam(pathname, "/api/v1/agents/:id/tests-plan")?.id;
  if ((!everything && agentId === undefined) || (method !== "GET" && method !== "POST")) return false;
  res.setHeader("cache-control", "no-store");
  try {
    const owner = ownerOf(context), { workspace } = context;
    const answer = (data: unknown): true => { if (context.revalidateAuthority?.() !== false) apiSuccess(res, data); return true; };
    if (everything) {
      if (method === "GET") return answer(allPlans(workspace));
      const { id, on } = await ownerInput(req, context, planBody, NOTHING);
      ownerMode(workspace);
      if (allPlans(workspace).studio.find(plan => plan.id === id)?.state === "damaged")
        throw new StepRefusal(409, "PLAN_DAMAGED", `AMC cannot read this plan, or its signature does not fit. Type amc doctor in a terminal in this folder. ${NOTHING}`);
      await recorded(workspace, owner, { plan: `studio:${id}`, decision: on ? "enable" : "disable" }, async () => {
        try { await STUDIO_PLANS[id].set(workspace, on, () => { if (context.revalidateAuthority?.() === false) throw new Error("The sign-in ended."); }); } catch {
          throw new StepRefusal(409, "PLAN_NOT_SAVED", `AMC could not sign this. Open the page again. If it happens again, type amc doctor in a terminal. ${NOTHING}`);
        }
      });
      return answer(allPlans(workspace));
    }
    if (!AGENT_ID.test(agentId!) || resolveAgentId(workspace, agentId) !== agentId) throw notUnderstood();
    if (method === "GET") return answer(testsOf(workspace, agentId));
    const input = await ownerInput(req, context, testsBody, NOTHING);
    ownerMode(workspace);
    const plan = input.what === "pause" ? "pause" : draftNightPlan(workspace, agentId, input, owner.userId);
    if (input.what === "save") {
      if (!input.password) throw new StepRefusal(400, "PASSWORD_NEEDED", "Type your password, so that AMC knows who signs this plan.");
      await owner.confirm(input.password, { about: `tests by plan of ${agentId}`, nothing: NOTHING });
    }
    if (context.revalidateAuthority?.() === false) return true;
    await recorded(workspace, owner, { plan: `tests:${agentId}`, agentId, ...(plan === "pause" ? { decision: "disable" } : { decision: "put", hour: nightHour(plan), afterChange: plan.afterChange, tests: plan.tests, model: plan.model }) },
      () => saveNightPlan(workspace, input.seen, agentId, plan));
    return answer(testsOf(workspace, agentId));
  } catch (error) { answerRefusal(res, error); return true; }
};
