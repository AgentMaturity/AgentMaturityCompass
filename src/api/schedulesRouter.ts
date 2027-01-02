import { basename } from "node:path";
import { z } from "zod";
import { MOST_PLAN_STEPS } from "../autonomy/scheduleStore.js";
import { isPersonOnlyProvider, NativeTaskServiceError, type NativeTaskActor } from "../studio/nativeTaskTypes.js";
import { resolveAgentId } from "../fleet/paths.js";
import { chatMaxTokens, CHAT_MAX_TOKENS } from "../llm/chatOutputLimit.js";
import { assertOpenaiRequest } from "../llm/providers/openaiLevels.js";
import { refusedChatRoutes } from "../studio/chatNext.js";
import { StepRefusal, type LocalOwner } from "../studio/localOwner.js";
import { planLimit, planReads, planRefusal, plansOff } from "../studio/planAdmission.js";
import { assertPlanChange, changePlans, draftPlan, MOST_RUNS, planBody, readPlans, USUAL_PLAN_STEPS, type PlanChange } from "../studio/scheduleDesk.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { apiSuccess } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";
import { handleNightTestsRoute } from "./nightTestsRouter.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/**
 * The plans that ask an AI at set times, in the browser (docs/HELPERS.md). Only an owner who signed in at this computer sees
 * and signs them, and an AI never does. Saving and going on need the password, because AMC then asks without a person there.
 * Pause and Remove only take away. "Start now" spends one run of a plan that is signed already, like a question in a chat.
 */
const stepBody = z.strictObject({ id: z.string().min(1).max(128), what: z.enum(["pause", "go-on", "remove", "start"]), digest: z.string().max(64), password: z.string().max(1024).optional() });
const NOTHING = "Nothing changed.";

type Native = NonNullable<OwnerRouteContext["nativeTasks"]>;
const unfenced = ({ service }: Native): boolean => !!service.shellOptIn;

function actorOf(context: OwnerRouteContext, native: Native, agentId?: string): NativeTaskActor {
  let agent: string;
  try { agent = resolveAgentId(context.workspace, agentId); } catch { throw new StepRefusal(400, "PLAN_AGENT", "AMC does not know this agent. Choose another one."); }
  return { principalId: native.principalId, agentId: agent, demo: native.demo };
}

/** The AIs that can answer without a person there: with a key that AMC holds, or a program on this computer. */
async function plannedAis(context: OwnerRouteContext, native: Native, actor: NativeTaskActor) {
  const { providers } = await native.service.configuration(actor), refused = refusedChatRoutes(context.workspace, providers.map(row => row.id));
  return providers.filter(row => !isPersonOnlyProvider(row.id) && !row.plan && !refused.has(row.id) && (row.local || row.credential === null || row.credential.configured));
}

/** Whether this AI can use a tool at all. Two names of OpenAI cannot on its older way. */
function opensFiles({ id, tools }: Awaited<ReturnType<typeof plannedAis>>[number], model: string | null): boolean {
  try { assertOpenaiRequest(id, model ?? "", {}, true); return tools !== false; } catch { return false; }
}

/** First the signed row, then the change: no change without a row, and a row of its own when the change did not work out. */
async function record<T>(workspace: string, owner: LocalOwner, about: Record<string, unknown>, run: () => Promise<T>): Promise<T> {
  const row = (auditType: string): Promise<unknown> => writeStudioAuditEventAsync({ workspace, auditType, severity: "MEDIUM", payload: { by: "page", user: owner.userId, username: owner.username, ...about } });
  await row("PLAN_DECIDED");
  try { return await run(); } catch (error) { await row("PLAN_DECISION_FAILED"); throw error; }
}

export const handleSchedulesRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  if ((pathname === "/api/v1/schedules/all" && method === "GET") || (pathname === "/api/v1/schedules/all" && method === "POST")) return handleNightTestsRoute(pathname, method, req, res, context);
  res.setHeader("cache-control", "no-store");
  try {
    const owner = ownerOf(context), { workspace } = context, native = context.nativeTasks!; // the owner first, before anything is read
    const list = () => readPlans(workspace, owner.userId, unfenced(native));
    const answer = (data: unknown): true => { if (context.revalidateAuthority?.() !== false) apiSuccess(res, data); return true; };
    if (pathname === "/api/v1/schedules" && method === "GET") {
      const actor = actorOf(context, native), ais = await plannedAis(context, native, actor), files = planReads(workspace, actor.agentId);
      return answer({ ...list(), off: plansOff(workspace, unfenced(native)), mostTimes: MOST_RUNS, mostTokens: CHAT_MAX_TOKENS,
        files: { folder: basename(workspace), why: "why" in files ? files.why : null, usualSteps: USUAL_PLAN_STEPS, mostSteps: MOST_PLAN_STEPS },
        ais: ais.map(({ id, model, models }) => ({ id, needsModel: model === "required", models: models ?? [], usualTokens: chatMaxTokens(id, null) })) });
    }
    if (method !== "POST") return false;
    let change: PlanChange, seen: string, password: string | undefined;
    if (pathname === "/api/v1/schedules") {
      const input = await ownerInput(req, context, planBody, NOTHING), actor = actorOf(context, native, input.agentId);
      const ai = (await plannedAis(context, native, actor)).find(({ id }) => id === input.provider);
      if (!ai) {
        throw new StepRefusal(409, "PLAN_AI", planRefusal(workspace, unfenced(native), { ownerUserId: owner.userId, agentId: actor.agentId, provider: input.provider })
          ?? "AMC cannot ask this AI by itself. Choose an AI with a key, or one on this computer.");
      }
      const files = input.readsFolder ? planReads(workspace, actor.agentId) : undefined;
      if (files && "why" in files) throw new StepRefusal(409, "PLAN_FILES", `${files.why} ${NOTHING}`);
      if (files && !opensFiles(ai, input.model)) throw new StepRefusal(409, "PLAN_FILES", "This AI cannot open files here. Choose another one, or take the tick away.");
      if (ai.model === "required" && !input.model?.trim()) throw new StepRefusal(400, "PLAN_MODEL", "Say which AI of this company or program answers.");
      [change, seen, password] = [{ kind: "put", schedule: draftPlan({ ...input, agentId: actor.agentId }, owner.userId, Date.now(), files?.toolsDigest) }, input.digest, input.password];
    } else if (pathname === "/api/v1/schedules/step") {
      const { id, what, digest, password: given } = await ownerInput(req, context, stepBody, NOTHING);
      [change, seen, password] = [{ id, kind: what === "pause" ? "disable" : what === "go-on" ? "enable" : what === "remove" ? "remove" : "reset-failures" }, digest, given];
    } else return false;
    const cards = list();
    assertPlanChange(workspace, change, seen, cards);
    const id = change.kind === "put" ? change.schedule.id : change.id, card = cards.plans.find(one => one.id === id);
    if (change.kind === "put" || change.kind === "enable" || change.kind === "reset-failures") {
      const ask = change.kind === "put" ? { ownerUserId: owner.userId, agentId: change.schedule.runAs, provider: change.schedule.dispatch!.provider, toolsDigest: change.schedule.dispatch!.toolsDigest } : { ...card!, toolsDigest: card!.reads?.toolsDigest };
      const why = planRefusal(workspace, unfenced(native), ask) ?? (change.kind === "reset-failures" ? planLimit(workspace, ask.agentId) : null);
      if (why) throw new StepRefusal(409, "PLAN_STOPPED", `${why} ${NOTHING}`);
    }
    if (change.kind === "put" || change.kind === "enable") {
      if (!password) throw new StepRefusal(400, "PASSWORD_NEEDED", "Type your password, so that AMC knows who signs this plan.");
      await owner.confirm(password, { about: `plan ${id}`, nothing: NOTHING });
    }
    if (context.revalidateAuthority?.() === false) return true;
    if (change.kind === "reset-failures") {
      const start = native.service.startPlan;
      if (!start || !["on", "failed"].includes(card!.state)) throw new StepRefusal(409, "PLAN_NOT_ON", "This plan cannot ask now. Look at its state in the list.");
      return answer({ taskId: await record(workspace, owner, { plan: id, decision: "start", fingerprint: card!.fingerprint }, async () => {
        if (card!.state === "failed") await changePlans(workspace, change, seen);
        try { return await start(id, seen); } catch (error) {
          if (!(error instanceof NativeTaskServiceError)) throw error;
          throw new StepRefusal(409, "PLAN_NOT_STARTED", "AMC did not start this plan. It may have asked a moment ago. Open the page again and look at its answers.");
        }
      }) });
    }
    await record(workspace, owner, { plan: id, decision: change.kind, before: seen }, () => changePlans(workspace, change, seen));
    const now = list();
    return answer({ ...now, id });
  } catch (error) { answerRefusal(res, error); return true; }
};
