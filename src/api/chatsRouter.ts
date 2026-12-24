/**
 * A person's own list of chats: what is put away, and the words that were said in them. The person comes from the
 * sign-in at this computer and never from the request, and nothing here writes a record of work
 * (src/studio/nativeTaskLocalData.ts, src/studio/nativeTaskSearch.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { resolveAgentId } from "../fleet/paths.js";
import { directChatPerson } from "../studio/chatDraft.js";
import { NativeTaskDescriptors, visible } from "../studio/nativeTaskDescriptors.js";
import { chatMarks, chatNumber, markChange, markChats } from "../studio/nativeTaskLocalData.js";
import { nativeTaskNames } from "../studio/nativeTaskNames.js";
import { LONGEST_SEARCH, searchChats } from "../studio/nativeTaskSearch.js";
import { NativeTaskServiceError, type NativeTaskActor } from "../studio/nativeTaskTypes.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import { bodyJsonSchema, sendFailure, type NativeTaskApiContext } from "./nativeTasksRouter.js";

const PREFIX = "/api/v1/chats";
const MOST_AT_ONCE = 200;
const changes = z.strictObject({ chats: z.record(chatNumber, markChange)
  .refine(chats => Object.keys(chats).length > 0 && Object.keys(chats).length <= MOST_AT_ONCE) });
const search = z.strictObject({ words: z.string().max(LONGEST_SEARCH * 2), after: chatNumber.optional() });
const agentQuery = z.strictObject({ agentId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/).optional() });

export async function handleChatsRoute(
  pathname: string, method: string, req: IncomingMessage, res: ServerResponse,
  context: { readonly workspace: string; readonly nativeTasks?: NativeTaskApiContext; readonly revalidateAuthority?: () => boolean }
): Promise<boolean> {
  if (pathname !== PREFIX && !pathname.startsWith(`${PREFIX}/`)) return false;
  res.setHeader("cache-control", "no-store");
  const { workspace, nativeTasks: native } = context;
  if (!native) { apiError(res, 503, "Open AMC in the browser and sign in."); return true; }
  const person = directChatPerson(req, native) ? browserPerson(native.principalId) : null;
  if (person === null) { apiError(res, 403, "Sign in on this computer to use this chat.", "CHAT_PRIVATE"); return true; }

  const query = [...new URL(req.url ?? "/", "http://amc.invalid").searchParams];
  /** The person with the agent whose chats the page shows. */
  const actor = (): NativeTaskActor => {
    const { agentId } = agentQuery.parse(Object.fromEntries(query));
    // The session of this computer sees plain chats only (`visible`).
    return { principalId: native.principalId, thisComputer: native.admissionActor?.thisComputer, demo: false, agentId: resolveAgentId(workspace, agentId) };
  };
  try {
    if (pathname === `${PREFIX}/marks` && method === "GET") {
      const me = actor(), closed = new NativeTaskDescriptors(workspace).list(true)
        .filter(chat => chat.archivedAt !== undefined && chat.continuedBy === undefined && visible(me, chat)).length;
      apiSuccess(res, { ...chatMarks(person), closed });
    } else if (pathname === `${PREFIX}/marks` && method === "POST") {
      if (query.length > 0) throw new NativeTaskServiceError("QUERY_INVALID", 400, "AMC did not understand this chat address. Load the page again.");
      const input = await bodyJsonSchema(req, changes);
      if (context.revalidateAuthority?.() === false) return true;
      apiSuccess(res, { marks: markChats(person, input.chats) });
    } else if (pathname === `${PREFIX}/search` && method === "POST") {
      const me = actor(), { words, after } = await bodyJsonSchema(req, search);
      if (context.revalidateAuthority?.() === false) return true;
      const descriptors = new NativeTaskDescriptors(workspace), mine = new Map(descriptors.list(true).filter(chat => chat.continuedBy === undefined && visible(me, chat))
        .sort((a, b) => b.updatedAt - a.updatedAt).map(descriptor => [descriptor.taskId, { descriptor }]));
      const found = await searchChats(workspace, [...mine.values()].map(({ descriptor }) => ({ number: descriptor.taskId, sessionId: descriptor.sessionId })), words, { after });
      const names = nativeTaskNames(workspace, descriptors), chats = found.hits.map(({ number }) => mine.get(number)!);
      names.look(chats);
      apiSuccess(res, { ...found, hits: found.hits.map((hit, index) => ({ ...hit, name: names.title(chats[index]!), at: chats[index]!.descriptor.updatedAt })) });
    } else apiError(res, 404, "AMC does not know this address.", "NOT_FOUND");
  } catch (error) { sendFailure(res, error); }
  return true;
}
