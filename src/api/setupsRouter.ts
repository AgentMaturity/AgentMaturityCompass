import { z } from "zod";
import { EFFORT_LEVELS } from "../llm/reasoningParams.js";
import { SETUP_ASKING } from "../presets/agentPresets.js";
import { listSetups, planSetup, planSetupRemoval, type SetupOffer, type SetupStep } from "../presets/presetForm.js";
import { StepRefusal } from "../studio/localOwner.js";
import { writeStudioAuditEventAsync } from "../studio/studioAudit.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import type { ApiRouteHandler } from "./index.js";
import { answerRefusal, ownerInput, ownerOf } from "./ownerRoute.js";
import type { NativeTaskApiContext } from "./nativeTasksRouter.js";

/**
 * Whole set-ups for chats under one name (docs/HELPERS.md). Everybody who signed in with an account reads what a chat can
 * start with. The words of a set-up, a look at a new or changed one, the signature and one less are for an owner.
 */
const digest = z.string().regex(/^[a-f0-9]{64}$/), seen = z.union([digest, z.literal("")]), name = z.string().max(200);
const saveBody = z.strictObject({ seen, approve: digest.optional(), setup: z.strictObject({ name, about: z.string().max(240), words: z.string().max(20_000), provider: z.string().max(64), model: z.string().min(1).max(200).nullable(),
  folder: z.boolean(), tools: z.array(z.string().max(128)).max(64).nullable(), asking: z.enum(SETUP_ASKING), steps: z.number().int().min(1).max(100).nullable(), effort: z.enum(EFFORT_LEVELS).nullable(),
  helpers: z.strictObject({ atOnce: z.number().int().min(1).max(8), minutes: z.number().int().min(1).max(59), may: z.enum(["read", "chat"]) }).nullable(), replaces: name.nullable() }) });
const removeBody = z.strictObject({ seen, name });
const NOTHING = "Nothing was saved.";

/** The AIs and the tools that a chat of this person could start with now. */
async function offerOf(native: NativeTaskApiContext): Promise<SetupOffer> {
  const { providers, scope } = await native.service.configuration({ ...(native.plan ? { plan: native.plan } : {}), principalId: native.principalId, agentId: "default", demo: native.demo });
  return { usesFolder: provider => providers.find(({ id }) => id === provider)?.tools !== false, chatAi: ai => native.service.chatAi?.(ai) ?? ai, tools: { ready: scope.ready && scope.digest !== null, digest: scope.digest ?? "", names: scope.tools.map(tool => tool.name) },
    connected: ({ provider, model }) => {
      const one = providers.find(({ id }) => id === provider);
      return one !== undefined && (one.credential === null || one.credential.configured) && (provider === "stub") === (model === null) && (!one.models || one.models.some(({ id }) => id === model));
    } };
}

export const handleSetupsRoute: ApiRouteHandler = async (pathname, method, req, res, context) => {
  res.setHeader("cache-control", "no-store");
  try {
    const { workspace, nativeTasks: native } = context;
    if (!native) { apiError(res, 503, "Open AMC in the browser and sign in."); return true; }
    if (pathname === "/api/v1/setups" && method === "GET") {
      const { seen, damaged, setups, terminal } = listSetups(workspace, native.owner !== undefined);
      // Without an account nobody starts a chat with one (src/studio/chatSetup.ts), so there is nothing to choose.
      apiSuccess(res, native.admissionActor.thisComputer || native.demo ? { seen: "", damaged: null, setups: [], terminal: [] } : { seen, damaged, setups, terminal });
      return true;
    }
    if (method !== "POST" || pathname !== "/api/v1/setups" && pathname !== "/api/v1/setups/remove") return false;
    const owner = ownerOf(context);
    const answer = (data: unknown): true => { if (context.revalidateAuthority?.() !== false) apiSuccess(res, data); return true; };
    /** First the signed row about who did it, then the change, and a row of its own when it did not work out. */
    const save = async (what: "SAVED" | "REMOVED", { name: setup, fingerprint, sign }: SetupStep): Promise<true> => {
      const row = (auditType: string): Promise<unknown> => writeStudioAuditEventAsync({ workspace, auditType, severity: "MEDIUM", payload: { by: "page", user: owner.userId, username: owner.username, setup, fingerprint } });
      await row(`CHAT_SETUP_${what}`);
      try { await sign(() => { if (context.revalidateAuthority?.() === false) throw new StepRefusal(403, "NO_ACCESS", "The sign-in ended."); }); }
      catch (error) { await row("CHAT_SETUP_FAILED"); throw error; }
      return answer(listSetups(workspace, true));
    };
    if (pathname === "/api/v1/setups/remove") {
      const input = await ownerInput(req, context, removeBody, "Nothing changed.");
      return await save("REMOVED", planSetupRemoval(workspace, input.name, input.seen));
    }
    const input = await ownerInput(req, context, saveBody, NOTHING);
    const { sign, ...look } = planSetup(workspace, input.setup, input.seen, await offerOf(native));
    if (input.approve === undefined) return answer(look);
    if (input.approve !== look.fingerprint) throw new StepRefusal(409, "SETUPS_CHANGED", "The set-up or the list changed while you were reading. Look at it again.");
    return await save("SAVED", { ...look, sign });
  } catch (error) { answerRefusal(res, error); return true; }
};
