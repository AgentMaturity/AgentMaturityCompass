import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { PersonCommandRefused } from "../sandbox/personCommand.js";
import { commandDownloads, emptyCommandDownloads } from "../sandbox/commandDownloads.js";
import { tryFence } from "../sandbox/fenceTry.js";
import { StepRefusal } from "../studio/localOwner.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import { answerRefusal, ownerInput, type OwnerRouteContext } from "./ownerRoute.js";

const TRY = "/api/v1/fence/try", DOWNLOADS = "/api/v1/fence/downloads", EMPTY = "/api/v1/fence/downloads/empty";
let busy = false;

/**
 * "Try the fence" and "Downloads of commands" on the page Settings. A post takes nothing from outside: the three commands stand in fenceTry.ts. A page
 * that could send a command would be a new power for a page, so a command of one's own stays in the terminal.
 */
export async function handleFenceRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  if (method === "GET" ? pathname !== DOWNLOADS : method !== "POST" || (pathname !== TRY && pathname !== EMPTY)) return false;
  res.setHeader("cache-control", "no-store");
  try {
    if (method === "GET") {
      const { bytes, sentence } = await commandDownloads(context.workspace);
      apiSuccess(res, { bytes, sentence });
      return true;
    }
    const person = browserPerson(context.nativeTasks?.principalId);
    if (person === null) throw new StepRefusal(403, "ACCOUNT_NEEDED", "Sign in with your own account, so that the record of it has a name.");
    await ownerInput(req, context, z.strictObject({}), pathname === TRY ? "Nothing ran." : "Nothing changed.");
    if (context.revalidateAuthority?.() === false) return true;
    if (busy) throw new StepRefusal(409, "BUSY", "AMC is still busy with the last request of this kind. Wait a moment, then try again.");
    busy = true;
    try {
      if (pathname === TRY) apiSuccess(res, await tryFence({ workspace: context.workspace, person, via: "page" }));
      else { const { bytes, sentence } = await emptyCommandDownloads(context.workspace, person); apiSuccess(res, { bytes, sentence }); }
    }
    catch (error) {
      if (!(error instanceof PersonCommandRefused)) throw error;
      apiError(res, 409, error.message, "NOT_NOW");
    } finally { busy = false; }
  } catch (error) { answerRefusal(res, error); }
  return true;
}
