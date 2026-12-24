import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import { resolveAgentId } from "../fleet/paths.js";
import { pathsDeniedByPolicy } from "../session/sessionRewind.js";
import { ChangesRefused } from "../session/sessionRewindChanges.js";
import { directChatPerson, personalChat } from "../studio/chatDraft.js";
import { chatChanges, forPage } from "../studio/chatChanges.js";
import { StepRefusal } from "../studio/localOwner.js";
import { NativeTaskServiceError } from "../studio/nativeTaskTypes.js";
import { putBackList, putFilesBack } from "../studio/putFilesBack.js";
import type { NativeTaskDescriptor } from "../studio/nativeTaskDescriptors.js";
import { GitRefused, SHOWN_ANYWAY } from "../toolhub/fencedGit.js";
import { openGitChanges } from "../toolhub/gitChanges.js";
import { apiSuccess } from "./apiHelpers.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/**
 * What a chat changed in the files of this folder (docs/AGENT_LOOP_CONTINUITY.md). Only the person of the chat reads it, and
 * only at this computer, because the answer holds the text of files. An owner can also put the files back.
 */
const asked = z.strictObject({
  chat: z.string().regex(/^[a-f0-9]{64}$/),
  answer: z.string().regex(/^[1-9][0-9]{0,5}$/).transform(Number).optional(),
  agentId: z.string().max(128).regex(/^[a-z0-9][a-z0-9_-]*$/).optional()
});
const putBack = z.strictObject({
  chat: asked.shape.chat, agentId: asked.shape.agentId, answer: z.number().int().min(1).max(999_999).optional(),
  files: z.array(z.string().min(1).max(4_096)).min(1).max(300), head: z.string().regex(/^[a-f0-9]{64}$/), password: z.string().min(1).max(1_024)
});
const STATUS = { UNKNOWN: 404, ANSWER_UNKNOWN: 404, UNREADABLE: 409, CHANGED: 409 } as const;

function question(req: IncomingMessage): z.infer<typeof asked> {
  const query = new URL(req.url ?? "/", "http://studio.invalid").searchParams, parsed = asked.safeParse(Object.fromEntries(query));
  if (!parsed.success || new Set(query.keys()).size !== [...query.keys()].length) throw new StepRefusal(400, "INPUT_INVALID", "AMC did not understand this address. Open the changes from the chat.");
  return parsed.data;
}

function chatOf(req: IncomingMessage, { workspace, nativeTasks }: OwnerRouteContext, { chat, agentId }: Pick<z.infer<typeof asked>, "chat" | "agentId">): NativeTaskDescriptor {
  if (!nativeTasks || !directChatPerson(req, nativeTasks)) throw new StepRefusal(403, "CHAT_PRIVATE", "Open AMC on the computer where it runs.");
  const { principalId, demo, admissionActor } = nativeTasks;
  const found = personalChat(workspace, chat, { principalId, demo, agentId: resolveAgentId(workspace, agentId), ...(admissionActor.thisComputer ? { thisComputer: true } : {}) });
  if (found === null) throw new StepRefusal(404, "CHAT_UNKNOWN", "AMC could not find this chat. Open the chat list again.");
  return found;
}

export async function handleChangesRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  try {
    if (pathname === "/api/v1/changes" && method === "GET") {
      const { answer, ...which } = question(req), chat = chatOf(req, context, which);
      apiSuccess(res, chatChanges(context.workspace, chat, answer));
      return true;
    }
    if (pathname === "/api/v1/changes/git" && method === "GET") {
      const which = question(req), chat = chatOf(req, context, which);
      if (chat.tools !== "workspace" || which.answer !== undefined) throw new StepRefusal(409, "CHAT_NO_FOLDER", "This chat does not work in the folder.");
      // The Git folder holds more than this chat: a file that the signed rules close to the AI keeps its text here too.
      const denied = pathsDeniedByPolicy(context.workspace), closed = (path: string): boolean => denied("fs.read", join(context.workspace, path));
      const open = await openGitChanges(context.workspace, { lines: 5_000, closed }).catch((error: unknown) => { throw new StepRefusal(409, "CHANGES_NO_GIT", error instanceof GitRefused ? error.message.replace(SHOWN_ANYWAY, "Press Whole chat to see what this chat changed.") : "AMC could not read the Git folder."); });
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, { files: forPage(open.files), more: open.more });
      return true;
    }
    if (pathname === "/api/v1/changes/put-back" && method === "GET") {
      ownerOf(context);
      const { answer, ...which } = question(req);
      apiSuccess(res, putBackList(context.workspace, chatOf(req, context, which), answer));
      return true;
    }
    if (pathname === "/api/v1/changes/put-back" && method === "POST") {
      const owner = ownerOf(context), input = await ownerInput(req, context, putBack, "No file was changed.");
      try {
        const done = await putFilesBack(context.workspace, () => chatOf(req, context, input), input, owner, () => context.revalidateAuthority?.() !== false);
        if (done !== null) apiSuccess(res, done);
      } finally { input.password = ""; }
      return true;
    }
    return false;
  } catch (error) {
    answerRefusal(res, error instanceof ChangesRefused ? new StepRefusal(STATUS[error.code], `CHANGES_${error.code}`, error.message)
      : error instanceof NativeTaskServiceError ? new StepRefusal(409, "CHAT_UNREADABLE", "AMC could not check this chat. Open the chat again.") : error);
    return true;
  }
}
