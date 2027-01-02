import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { copyFolder, listCopies, makeCopy, tryCopy } from "../ops/backup/copyDesk.js";
import { endPlan, planSchema, planState, setPlan } from "../ops/backup/copyPlan.js";
import { assertMayEnd, endHold, holdsFor, placeHold } from "../ops/holds/holdDesk.js";
import { locksOf, newWordsKey } from "../ops/locksDesk.js";
import { RegimeRetentionRefused, retentionFloorOf } from "../ops/retention/regimeRetention.js";
import { StepRefusal } from "../studio/localOwner.js";
import { listDsarForCli, summarizeDsarRequests } from "../vault/dsarCli.js";
import { listSubjectRequests } from "../vault/dsarRequestList.js";
import { apiSuccess } from "./apiHelpers.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/** Settings, "Records and copies": what an owner does there beyond changing a value. Only for the owner who signed in here. */
const password = z.string().min(1).max(1_024), newCopy = z.strictObject({ password }), oldCopy = z.strictObject({ file: z.string().max(200), password });
const oneLine = z.string().trim().min(3).max(500).regex(/^[^\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]*$/u);
const newHold = z.strictObject({ reason: oneLine, chat: z.string().regex(/^[a-f0-9]{64}$/).optional() });
const oldHold = z.strictObject({ id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/), password });
const NOTHING = "Nothing was changed.";
const NO_COPY = "AMC made no copy.";

/** The smallest numbers that a law or the organisation asks for in this workspace. */
function floors(workspace: string) {
  try { return { words: retentionFloorOf(workspace, "prunePayloadsAfterDays"), checks: retentionFloorOf(workspace, "pruneGuardEventsAfterDays") }; }
  catch (error) {
    if (!(error instanceof RegimeRetentionRefused)) throw error;
    throw new StepRefusal(409, "RULES_UNREADABLE", "AMC cannot read which rules count for this workspace, so it does not know how long records have to stay. Until then it tidies up nothing.");
  }
}

export async function handleKeepingRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  const { workspace } = context;
  const copies = () => ({ folder: copyFolder(), copies: listCopies(workspace), plan: planState(workspace) });
  try {
    const owner = ownerOf(context);
    // Asked again right before something happens. When the sign-in ended, it has answered already.
    const still = (nothing: string): void => { if (context.revalidateAuthority?.() === false) throw new StepRefusal(403, "SESSION_REQUIRED", `Your sign-in ended. ${nothing}`); };
    if (pathname === "/api/v1/keeping/copies" && method === "GET") { apiSuccess(res, copies()); return true; }
    if (pathname === "/api/v1/keeping/copies" && method === "POST") {
      const body = await ownerInput(req, context, newCopy, NO_COPY);
      still(NO_COPY);
      const made = await makeCopy(workspace, body.password);
      apiSuccess(res, { made, ...copies() });
      return true;
    }
    if (pathname === "/api/v1/keeping/copies/try" && method === "POST") {
      const { file, password: word } = await ownerInput(req, context, oldCopy, NOTHING);
      apiSuccess(res, await tryCopy(workspace, file, word));
      return true;
    }
    if (pathname === "/api/v1/keeping/copies/plan" && method === "POST") {
      const plan = await ownerInput(req, context, planSchema, NOTHING);
      still(NOTHING);
      setPlan(workspace, plan, owner.userId);
      apiSuccess(res, copies());
      return true;
    }
    if (pathname === "/api/v1/keeping/copies/plan/end" && method === "POST") {
      await ownerInput(req, context, z.strictObject({}), NOTHING);
      still(NOTHING);
      endPlan(workspace, owner.userId);
      apiSuccess(res, copies());
      return true;
    }
    if (pathname === "/api/v1/keeping/times" && method === "GET") { apiSuccess(res, floors(workspace)); return true; }
    if (pathname === "/api/v1/keeping/locks" && method === "GET") { apiSuccess(res, locksOf(workspace)); return true; }
    if (pathname === "/api/v1/keeping/locks/key" && method === "POST") {
      await ownerInput(req, context, z.strictObject({}), NOTHING);
      still(NOTHING);
      await newWordsKey(workspace);
      apiSuccess(res, locksOf(workspace));
      return true;
    }
    if (pathname === "/api/v1/keeping/requests" && method === "GET") {
      const simple = summarizeDsarRequests(listDsarForCli({ workspace }).requests).pending;
      apiSuccess(res, { requests: listSubjectRequests(workspace), simple });
      return true;
    }
    if (pathname === "/api/v1/keeping/holds" && method === "GET") { apiSuccess(res, holdsFor(workspace, owner)); return true; }
    if (pathname === "/api/v1/keeping/holds" && method === "POST") {
      const wish = await ownerInput(req, context, newHold, NOTHING);
      still(NOTHING);
      placeHold(workspace, owner, wish);
      apiSuccess(res, holdsFor(workspace, owner));
      return true;
    }
    if (pathname === "/api/v1/keeping/holds/end" && method === "POST") {
      const { id, password: word } = await ownerInput(req, context, oldHold, NOTHING);
      assertMayEnd(workspace, owner, id);
      await owner.confirm(word, { about: "ending a hold on deleting", nothing: NOTHING });
      still(NOTHING);
      endHold(workspace, owner, id);
      apiSuccess(res, holdsFor(workspace, owner));
      return true;
    }
    return false;
  } catch (error) {
    if (!res.headersSent) answerRefusal(res, error);
    return true;
  }
}
