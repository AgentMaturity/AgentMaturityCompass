import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { copyFolder, listCopies, makeCopy } from "../ops/backup/copyDesk.js";
import { StepRefusal } from "../studio/localOwner.js";
import { apiSuccess } from "./apiHelpers.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/** Settings, "Records and copies": what an owner does there beyond changing a value. Only for the owner who signed in here. */
const password = z.string().min(1).max(1_024), newCopy = z.strictObject({ password });
const NO_COPY = "AMC made no copy.";

export async function handleKeepingRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  const { workspace } = context, at = `${method} ${pathname}`;
  const copies = () => ({ folder: copyFolder(), copies: listCopies(workspace) });
  try {
    ownerOf(context);
    // Asked again right before something happens. When the sign-in ended, it has answered already.
    const still = (nothing: string): void => { if (context.revalidateAuthority?.() === false) throw new StepRefusal(403, "SESSION_REQUIRED", `Your sign-in ended. ${nothing}`); };
    if (at === "GET /api/v1/keeping/copies") { apiSuccess(res, copies()); return true; }
    if (at === "POST /api/v1/keeping/copies") {
      const body = await ownerInput(req, context, newCopy, NO_COPY);
      still(NO_COPY);
      const made = await makeCopy(workspace, body.password);
      apiSuccess(res, { made, ...copies() });
      return true;
    }
    return false;
  } catch (error) {
    if (!res.headersSent) answerRefusal(res, error);
    return true;
  }
}
