import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { PersonCommandRefused } from "../sandbox/personCommand.js";
import { tryFence } from "../sandbox/fenceTry.js";
import { StepRefusal } from "../studio/localOwner.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import { answerRefusal, ownerInput, type OwnerRouteContext } from "./ownerRoute.js";

const TRY = "/api/v1/fence/try";
const NOTHING_RAN = "Nothing ran.";
let busy = false;

/**
 * "Try the fence" on the page Settings. It takes nothing from outside: the three commands stand in fenceTry.ts. A page
 * that could send a command would be a new power for a page, so a command of one's own stays in the terminal.
 */
export async function handleFenceRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  if (pathname !== TRY || method !== "POST") return false;
  res.setHeader("cache-control", "no-store");
  try {
    const person = browserPerson(context.nativeTasks?.principalId);
    if (person === null) throw new StepRefusal(403, "ACCOUNT_NEEDED", "Sign in with your own account, so that the record of the try has a name.");
    await ownerInput(req, context, z.strictObject({}), NOTHING_RAN);
    if (context.revalidateAuthority?.() === false) return true;
    if (busy) throw new StepRefusal(409, "BUSY", "Somebody tries the fence right now. Wait a moment, then try again.");
    busy = true;
    try { apiSuccess(res, await tryFence({ workspace: context.workspace, person, via: "page" })); }
    catch (error) {
      if (!(error instanceof PersonCommandRefused)) throw error;
      apiError(res, 409, error.message, "NOT_NOW");
    } finally { busy = false; }
  } catch (error) { answerRefusal(res, error); }
  return true;
}
