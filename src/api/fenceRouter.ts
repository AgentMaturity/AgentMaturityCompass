import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { wantedSites } from "../rules/commandSites.js";
import { FenceStop } from "../sandbox/writeGrant.js";
import { commandDownloads, emptyCommandDownloads } from "../sandbox/commandDownloads.js";
import { NoSuchChat, reachedList } from "../sandbox/egress/reachedList.js";
import { tryFence } from "../sandbox/fenceTry.js";
import { StepRefusal } from "../studio/localOwner.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { SESSION_ID } from "../evidence/sessionAudit.js";
import { apiError, apiRequestError, apiSuccess, queryParam } from "./apiHelpers.js";
import { answerRefusal, ownerInput, type OwnerRouteContext } from "./ownerRoute.js";

const TRY = "/api/v1/fence/try", DOWNLOADS = "/api/v1/fence/downloads", EMPTY = "/api/v1/fence/downloads/empty", REACHED = "/api/v1/fence/reached";
let busy = false;

/** "What commands reached", for everybody who may read the records. */
function reached(req: IncomingMessage, res: ServerResponse, workspace: string): void {
  const sessionId = queryParam(req.url ?? "", "session");
  if (sessionId !== undefined && !SESSION_ID.test(sessionId)) { apiError(res, 400, "This is no number of a chat."); return; }
  try { const list = reachedList(workspace, { sessionId }); apiSuccess(res, { ...list, wanted: list.checked ? wantedSites(workspace, list.sites) : [] }); }
  catch (error) {
    if (error instanceof NoSuchChat) apiError(res, 404, error.message, "NO_SUCH_CHAT");
    else apiRequestError(res, error, "AMC cannot read its records now. Try again. When it stays so, run amc verify all in a terminal.", 409);
  }
}

/**
 * "Try the fence" and "Downloads of commands" on the page Settings. A post takes nothing from outside: the three commands stand in fenceTry.ts. A page
 * that could send a command would be a new power for a page, so a command of one's own stays in the terminal.
 */
export async function handleFenceRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  if (pathname === REACHED && method === "GET") {
    res.setHeader("cache-control", "no-store");
    reached(req, res, context.workspace);
    return true;
  }
  const looks = pathname === DOWNLOADS && method === "GET", tries = pathname === TRY && method === "POST", empties = pathname === EMPTY && method === "POST";
  if (!looks && !tries && !empties) return false;
  res.setHeader("cache-control", "no-store");
  try {
    if (looks) {
      const { bytes, sentence } = await commandDownloads(context.workspace);
      apiSuccess(res, { bytes, sentence });
      return true;
    }
    const person = browserPerson(context.nativeTasks?.principalId);
    if (person === null) throw new StepRefusal(403, "ACCOUNT_NEEDED", "Sign in with your own account, so that the record of it has a name.");
    await ownerInput(req, context, z.strictObject({}), tries ? "Nothing ran." : "Nothing changed.");
    if (context.revalidateAuthority?.() === false) return true;
    if (busy) throw new StepRefusal(409, "BUSY", "AMC is still busy with the last request of this kind. Wait a moment, then try again.");
    busy = true;
    try {
      if (tries) apiSuccess(res, await tryFence({ workspace: context.workspace, person, via: "page" }));
      else { const { bytes, sentence } = await emptyCommandDownloads(context.workspace, person); apiSuccess(res, { bytes, sentence }); }
    }
    catch (error) {
      if (!(error instanceof FenceStop)) throw error;
      apiError(res, 409, error.message, "NOT_NOW");
    } finally { busy = false; }
  } catch (error) { answerRefusal(res, error); }
  return true;
}
