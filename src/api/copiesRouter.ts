import type { IncomingMessage, ServerResponse } from "node:http";
import { hostname } from "node:os";
import { z } from "zod";
import { resolveAgentId } from "../fleet/paths.js";
import { whyNotInCopy } from "../studio/chatCopyFolder.js";
import { directChatPerson } from "../studio/chatDraft.js";
import { stillWorking } from "../studio/chatChanges.js";
import { StepRefusal } from "../studio/localOwner.js";
import type { NativeTaskDescriptor } from "../studio/nativeTaskDescriptors.js";
import { NativeTaskServiceError } from "../studio/nativeTaskTypes.js";
import { busy } from "../studio/putFilesBack.js";
import { NOT_REMOVED, NOT_TAKEN, onlyInCopy, removeCopy, takeOver, workInCopy, type CopyPlace } from "../toolhub/copyResult.js";
import { GitRefused, SHOWN_ANYWAY } from "../toolhub/fencedGit.js";
import { listCopies, makeCopy, NO_COPY, whyNoCopy } from "../toolhub/folderCopy.js";
import { apiSuccess } from "./apiHelpers.js";
import { asked, chatOf, question } from "./changesRouter.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/**
 * Copies of the folder, so that two chats work side by side (docs/WORK_IN_A_FOLDER.md). Who may start a chat in the folder
 * can also make a copy for it. What becomes of the work in a copy decides an owner, with the password.
 */
const which = asked.pick({ agentId: true });
const made = z.strictObject({ agentId: asked.shape.agentId, name: z.string().min(1).max(40).optional() });
const remove = z.strictObject({ chat: asked.shape.chat, agentId: asked.shape.agentId, password: z.string().min(1).max(1_024) });
const removal = remove.extend({ removeMark: z.string().regex(/^[a-f0-9]{64}$/).optional() });
// openGitChanges lists tracked and new files separately. Each list fits in 64,000 bytes, at least two per name and separator.
const MOST_LEFT = 64_000;
const leave = z.preprocess(paths => {
  if (Array.isArray(paths) && paths.length > MOST_LEFT) {
    throw new StepRefusal(400, "COPY_TOO_MANY", `Leave at most ${MOST_LEFT.toLocaleString("en-US")} files in the copy at a time.`);
  }
  return paths;
}, z.array(z.string().min(1).max(4_096)));
const take = remove.extend({ mark: z.string().regex(/^[a-f0-9]{64}$/), leave: leave.optional() });

/** The copy that this chat works in, while its AI does not work. */
function placeOf(workspace: string, chat: NativeTaskDescriptor, nothing: string): CopyPlace {
  if (chat.folderCopy === undefined) throw new StepRefusal(409, "COPY_NONE", `This chat works in the folder itself, not in a copy. ${nothing}`);
  if (stillWorking(chat)) throw new StepRefusal(409, "COPY_WORKING", `The AI is still working. Stop it first. ${nothing}`);
  return { workspace, name: chat.folderCopy };
}

/** Why this folder cannot be copied for a chat of this agent, or null. Its own rules come first: Git would not help then. */
const whyNot = (workspace: string, agentId: string | undefined): string | null => whyNotInCopy(workspace, resolveAgentId(workspace, agentId)) ?? whyNoCopy(workspace);

export async function handleCopiesRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  const { workspace, nativeTasks } = context, current = (): boolean => context.revalidateAuthority?.() !== false;
  /** One step at a time in a folder, and the chat is looked up again after the password, because an AI may have begun to work. */
  const decided = async <T>(input: z.infer<typeof remove>, about: string, nothing: string, step: (place: CopyPlace, yes: () => Promise<boolean>) => Promise<T | null>): Promise<void> => {
    const owner = ownerOf(context), place = (): CopyPlace => placeOf(workspace, chatOf(req, context, input), nothing);
    if (busy.has(workspace)) throw new StepRefusal(409, "COPY_BUSY", `AMC works on these files already. Wait a moment. ${nothing}`);
    busy.add(workspace);
    try {
      const done = await step(place(), async () => {
        await owner.confirm(input.password, { about, nothing });
        if (!current()) return false;
        place();
        return true;
      });
      if (done !== null) apiSuccess(res, done);
    } finally { input.password = ""; busy.delete(workspace); }
  };
  try {
    if (pathname === "/api/v1/copies" && method === "GET" || pathname === "/api/v1/copies" && method === "POST") {
      const person = nativeTasks?.currentAuth?.();
      if (!directChatPerson(req, nativeTasks) || !person?.userId || !person.username) throw new StepRefusal(403, "COPY_PRIVATE", "Open AMC on the computer where it runs.");
      if (method === "GET") {
        const { agentId } = question(req, which), why = whyNot(workspace, agentId), copies = why === null ? await listCopies(workspace) : [];
        if (current()) apiSuccess(res, { why, copies: copies.map(({ name, branch }) => ({ name, branch })) });
        return true;
      }
      const { agentId, name } = await ownerInput(req, context, made, NO_COPY), why = whyNot(workspace, agentId);
      if (why !== null) throw new StepRefusal(409, "COPY_REFUSED", `${why} ${NO_COPY}`);
      const copy = await makeCopy(workspace, { user: person.username, userId: person.userId, host: hostname(), how: "signed-in-person" }, name);
      if (current()) apiSuccess(res, { name: copy.name, branch: copy.branch }, 201);
      return true;
    }
    if (pathname === "/api/v1/copies/work" && method === "GET") {
      ownerOf(context);
      const place = placeOf(workspace, chatOf(req, context, question(req, asked.omit({ answer: true }))), ""), work = await workInCopy(place), only = await onlyInCopy(place, work);
      if (current()) apiSuccess(res, { ...work, ...only });
      return true;
    }
    if (pathname === "/api/v1/copies/take-over" && method === "POST") {
      const input = await ownerInput(req, context, take, NOT_TAKEN);
      await decided(input, "taking over the work of a copy", NOT_TAKEN, (place, yes) => takeOver(place, input.mark, ownerOf(context), yes, input.leave));
      return true;
    }
    if (pathname === "/api/v1/copies/remove" && method === "POST") {
      const input = await ownerInput(req, context, removal, NOT_REMOVED);
      await decided(input, "removing a copy", NOT_REMOVED, (place, yes) => removeCopy(place, ownerOf(context), yes, input.removeMark ?? ""));
      return true;
    }
    return false;
  } catch (error) {
    answerRefusal(res, error instanceof GitRefused ? new StepRefusal(409, "COPY_REFUSED", error.message.replace(` ${SHOWN_ANYWAY}`, ""))
      : error instanceof NativeTaskServiceError ? new StepRefusal(409, "CHAT_UNREADABLE", "AMC could not check this chat. Open the chat again.") : error);
    return true;
  }
}
