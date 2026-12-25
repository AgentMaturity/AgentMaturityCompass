import type { IncomingMessage, ServerResponse } from "node:http";
import { ToldError, withoutOwnersWords } from "../prompt/told/toldInTurn.js";
import { holdsAboutYou, partNotes, toldFileName, toldMarkdown, toldSentences } from "../prompt/told/toldText.js";
import { toldInChat } from "../you/toldChat.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import type { NativeTaskApiContext } from "./nativeTasksRouter.js";

/** What the AI was told for one answer (docs/WHAT_AN_AI_WAS_TOLD.md). The person comes from the sign-in: somebody else's chat looks like no chat. Words that only an owner at this computer opens (src/api/ownerRoute.ts) go to nobody else here either. It reads the signed record and writes nothing. */
export async function handleToldRoute(
  pathname: string, method: string, req: IncomingMessage, res: ServerResponse, { workspace, nativeTasks }: { readonly workspace: string; readonly nativeTasks?: NativeTaskApiContext }
): Promise<boolean> {
  if (!pathname.startsWith("/api/v1/told")) return false;
  res.setHeader("cache-control", "no-store");
  if (pathname !== "/api/v1/told" || method !== "GET") { apiError(res, 404, "AMC does not know this address.", "NOT_FOUND"); return true; }
  if (!nativeTasks) { apiError(res, 503, "Open AMC in the browser and sign in."); return true; }
  const query = new URL(req.url ?? "/", "http://studio.invalid").searchParams, chat = query.get("chat"), question = query.get("question");
  if (chat === null || question === null || !/^[1-9]\d{0,5}$/.test(question) || [...query.keys()].length !== 2) {
    apiError(res, 400, "AMC did not understand this request. Open the chat again.", "INPUT_INVALID");
    return true;
  }
  try {
    const all = await toldInChat(workspace, nativeTasks.principalId, chat, Number(question)), told = nativeTasks.owner ? all : withoutOwnersWords(all);
    apiSuccess(res, { ...told, parts: told.parts.map(part => ({ ...part, notes: partNotes(told, part) })), says: toldSentences(told), aboutYou: holdsAboutYou(told), file: { name: toldFileName(told), text: toldMarkdown(told) } });
  } catch (error) {
    if (!(error instanceof ToldError)) throw error;
    apiError(res, error.statusCode, error.message, error.code);
  }
  return true;
}
