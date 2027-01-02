/**
 * A person's own list of chats: what is put away, the words that were said in them, a file with them, and deleting them. The person comes from the
 * sign-in at this computer and never from the request, and nothing here writes a record of work:
 * a deletion leaves a note (src/studio/nativeTaskLocalData.ts, nativeTaskSearch.ts, nativeTaskDelete.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { resolveAgentId } from "../fleet/paths.js";
import { directChatPerson } from "../studio/chatDraft.js";
import { assertDeletable, copiesOf, deleteChatWords, deleteQuestion, earlierParts, unlistedCopy, type ChatToDelete } from "../studio/nativeTaskDelete.js";
import { NativeTaskDescriptors, visible } from "../studio/nativeTaskDescriptors.js";
import { chatMarks, chatNumber, markChange, markChats } from "../studio/nativeTaskLocalData.js";
import { nativeTaskNames } from "../studio/nativeTaskNames.js";
import { chatFile } from "../studio/nativeTaskExport.js";
import { LONGEST_SEARCH, searchChats } from "../studio/nativeTaskSearch.js";
import { NativeTaskServiceError, type NativeTaskActor } from "../studio/nativeTaskTypes.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { takeOut } from "../you/takeOut.js";
import { listChats, NoChatList, terminalName, type ChatList, type ChatRow } from "../session/chatRows.js";
import { assertNativeExecutionIdentity } from "../studio/nativeAdmission.js";
import { readNativeTaskProjection } from "../studio/nativeTaskProjection.js";
import { lastFolderReads } from "../studio/refusedSteps.js";
import { bringOldChats, deleteOldChats, MOST_OLD_CHATS, oldChat, oldChatId, oldChats, oldChatShape, searchOldChats } from "../studio/oldChats.js";
import { apiError, apiSuccess } from "./apiHelpers.js";
import { bodyJsonSchema, sendFailure, type NativeTaskApiContext } from "./nativeTasksRouter.js";

const PREFIX = "/api/v1/chats";
const MOST_AT_ONCE = 200;
const changes = z.strictObject({ chats: z.record(chatNumber, markChange)
  .refine(chats => Object.keys(chats).length > 0 && Object.keys(chats).length <= MOST_AT_ONCE) });
const search = z.strictObject({ words: z.string().max(LONGEST_SEARCH * 2), after: chatNumber.optional() });
const yes = z.strictObject({ confirmed: z.literal(true) });
const TERMINAL = /^\/api\/v1\/chats\/terminal\/([a-zA-Z0-9_-]{8,128})$/, GO_ON = /^\/api\/v1\/chats\/terminal\/([a-zA-Z0-9_-]{8,128})\/go-on$/;
const goOn = z.strictObject({ clientRequestId: z.uuid() });
const BROUGHT = `${PREFIX}/brought`, ONE_BROUGHT = /^\/api\/v1\/chats\/brought\/([a-f0-9]{32})$/;
const brought = z.strictObject({ chats: z.array(oldChatShape).min(1).max(MOST_AT_ONCE) }), broughtWords = z.strictObject({ words: z.string().max(LONGEST_SEARCH * 2) });
const broughtGone = z.strictObject({ confirmed: z.literal(true), chats: z.array(oldChatId).min(1).max(MOST_OLD_CHATS) });
const DELETE = /^\/api\/v1\/chats\/([a-f0-9]{64})\/delete-words$/;
const PAGE = /^\/api\/v1\/chats\/([a-zA-Z0-9_-]{8,128})\/page$/;
const fileQuery = z.strictObject({ agentId: z.string(), as: z.enum(["html", "json"]) });
const agentQuery = z.strictObject({ agentId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/).optional() });

const forPage = ({ number, name, ai, at, messages, state }: ChatRow) => ({ number, name, ai, at, messages, state });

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
  const actor = (asked = Object.fromEntries(query)): NativeTaskActor => {
    const { agentId } = agentQuery.parse(asked);
    // The session of this computer sees plain chats only (`visible`).
    return { principalId: native.principalId, thisComputer: native.admissionActor?.thisComputer, demo: false, agentId: resolveAgentId(workspace, agentId) };
  };
  /** The chats of the terminal. One can have worked with a folder, so the session of this computer gets none (`visible`). */
  const ofTerminal = (me: NativeTaskActor): Pick<ChatList, "rows" | "notes"> & { history?: ChatList["history"]; listed?: readonly ChatRow[] } => {
    if (me.thisComputer) return { rows: [], notes: [] };
    try {
      const { rows, notes, history } = listChats(workspace, me.agentId, { signedIn: person });
      return { rows: rows.filter(row => row.begun === "terminal"), notes, history, listed: rows };
    } catch (error) {
      if (error instanceof NoChatList) throw new NativeTaskServiceError("TAMPERED", 409,
        "AMC cannot read the chats of the terminal, because the record of this folder does not check out. In a terminal, amc session check shows what is wrong and what you can do.");
      throw error;
    }
  };
  const oneOfTerminal = (me: NativeTaskActor, session: string): ChatRow => {
    const row = ofTerminal(me).rows.find(one => one.number === session);
    if (row === undefined) throw new NativeTaskServiceError("CHAT_NOT_FOUND", 404, "This chat of the terminal is not in your list. It may go on in the browser already.");
    return row;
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
      const { everyAgent, ...asked } = Object.fromEntries(query), { words, after } = await bodyJsonSchema(req, search);
      const me: NativeTaskActor = { ...actor(asked), ...(z.literal("true").optional().parse(everyAgent) && { everyAgent: true }) };
      if (context.revalidateAuthority?.() === false) return true;
      const descriptors = new NativeTaskDescriptors(workspace), names = nativeTaskNames(workspace, descriptors);
      const browser = descriptors.list(true).filter(chat => chat.continuedBy === undefined && visible(me, chat) && (!chat.trial || chat.agentId === me.agentId))
        .map(descriptor => ({ number: descriptor.taskId, sessionId: descriptor.sessionId, at: descriptor.updatedAt, chat: { descriptor } }));
      const { rows, history } = ofTerminal(me), mine = new Map([...browser, ...rows].sort((a, b) => b.at - a.at).map(chat => [chat.number, chat]));
      const found = await searchChats(workspace, [...mine.values()], words, { after }), chats = found.hits.map(({ number }) => mine.get(number)!);
      if (context.revalidateAuthority?.() === false) return true;
      names.look(chats.flatMap(one => "chat" in one ? [one.chat] : []));
      const folders = lastFolderReads(workspace, history?.events, chats.map(one => ({ ...one, agentId: "chat" in one ? one.chat.descriptor.agentId : me.agentId })));
      apiSuccess(res, { ...found, hits: found.hits.map((hit, index) => {
        const one = chats[index]!, readFolder = folders.get(hit.number);
        return { ...hit, name: "chat" in one ? names.title(one.chat) : one.name, at: one.at, agentId: "chat" in one ? one.chat.descriptor.agentId : me.agentId, ...(readFolder && { readFolder }) };
      }) });
    } else if (pathname === `${PREFIX}/terminal` && method === "GET") {
      const me = actor(), { rows, notes, history, listed = [] } = ofTerminal(me);
      const folders = lastFolderReads(workspace, history?.events, listed.map(row => ({ ...row, agentId: me.agentId })));
      const descriptors = new NativeTaskDescriptors(workspace);
      const named = listed.filter(row => {
        if (!folders.has(row.number)) return false;
        if (row.begun === "terminal") return true;
        try {
          const chat = descriptors.read(row.number);
          return chat && chat.sessionId === row.sessionId && visible(me, chat);
        } catch { return false; }
      });
      apiSuccess(res, { chats: rows.map(forPage), notes, ...(named.length && { readFolders: Object.fromEntries(named.map(row => [row.number, folders.get(row.number)])) }) });
    } else if (TERMINAL.test(pathname) && method === "GET") {
      const me = actor(), session = TERMINAL.exec(pathname)![1]!;
      const row = oneOfTerminal(me, session), { events, droppedEvents, memory: { answersLeftOut } } = readNativeTaskProjection(workspace, session, me.agentId);
      apiSuccess(res, { chat: forPage(row), events, droppedEvents, ...(answersLeftOut && { memory: { answersLeftOut } }) });
    } else if (GO_ON.test(pathname) && method === "POST") {
      const me = actor(), session = GO_ON.exec(pathname)![1]!, { clientRequestId } = await bodyJsonSchema(req, goOn);
      if (context.revalidateAuthority?.() === false) return true;
      if (!native.executionAllowed()) throw new NativeTaskServiceError("READ_ONLY", 403, "This workspace is read-only. AMC copied nothing. Ask the owner to check its signatures.");
      const task = await native.service.fromTerminal(me, session, clientRequestId, { chat: () => oneOfTerminal(me, session),
        admit: ({ provider, tools }) => assertNativeExecutionIdentity({ actor: native.admissionActor, provider, tools }) });
      const name = terminalName(workspace, person)(session);
      apiSuccess(res, name ? native.service.title(me, task.taskId, { title: name }) : task, 202);
    } else if (pathname === BROUGHT && method === "GET") {
      apiSuccess(res, oldChats(person));
    } else if (ONE_BROUGHT.test(pathname) && method === "GET") {
      apiSuccess(res, oldChat(person, ONE_BROUGHT.exec(pathname)![1]!));
    } else if (pathname === BROUGHT && method === "POST") {
      const input = await bodyJsonSchema(req, brought);
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, { brought: bringOldChats(person, input.chats).length });
    } else if (pathname === `${BROUGHT}/search` && method === "POST") {
      const { words } = await bodyJsonSchema(req, broughtWords);
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, { hits: searchOldChats(person, words) });
    } else if (pathname === `${BROUGHT}/delete` && method === "POST") {
      const input = await bodyJsonSchema(req, broughtGone);
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, { deleted: deleteOldChats(person, input.chats) });
    } else if (PAGE.test(pathname) && method === "GET") {
      const { agentId, as } = fileQuery.parse(Object.fromEntries(query)), me = actor({ agentId }), number = PAGE.exec(pathname)![1]!;
      const own = new NativeTaskDescriptors(workspace).list(true).find(chat => chat.taskId === number && visible(me, chat));
      const session = own ? own.sessionId : oneOfTerminal(me, number).sessionId;
      if (session === null) throw new NativeTaskServiceError("NO_SESSION", 409, "Nothing was said in this chat yet, so there is nothing to save.");
      apiSuccess(res, chatFile(workspace, session, as));
    } else if (pathname === `${PREFIX}/take-out` && method === "GET") {
      // The session of this computer sees plain chats only, and no lines and settings of an account.
      if (native.admissionActor?.thisComputer) throw new NativeTaskServiceError("CHAT_PRIVATE", 403, "Sign in with your account to save everything of yours.");
      let left = false;
      const still = (): void => { left ||= context.revalidateAuthority?.() === false; if (left) throw new Error("the person signed out"); };
      try {
        const { zip } = await takeOut({ workspace, person, signedIn: person, still });
        res.writeHead(200, { "content-type": "application/zip", "content-disposition": 'attachment; filename="amc-my-things.zip"' }).end(zip);
      } catch (error) { if (!left) throw error; } // the check has answered the request
    } else if (DELETE.test(pathname) && (method === "GET" || method === "POST")) {
      const me = actor(), number = DELETE.exec(pathname)![1]!, descriptors = new NativeTaskDescriptors(workspace), all = descriptors.list(true);
      const mine = all.filter(chat => visible(me, chat)), task = mine.find(chat => chat.taskId === number);
      if (task?.sessionId == null) throw new NativeTaskServiceError("TASK_NOT_FOUND", 404, "This chat was not found.");
      const chat: ChatToDelete = { number, agentId: task.agentId, sessionId: task.sessionId, earlier: earlierParts(mine, number) };
      if (method === "GET") {
        assertDeletable(workspace, chat);
        const copies = copiesOf(workspace, chat), names = nativeTaskNames(workspace, descriptors);
        const others = mine.filter(one => one.continuedBy === undefined && copies.has(one.sessionId ?? "")).map(descriptor => ({ descriptor }));
        names.look(others);
        const listed = others.map(one => ({ number: one.descriptor.taskId, name: names.title(one) })), unlisted = unlistedCopy(copies, others.map(one => one.descriptor.sessionId), all);
        apiSuccess(res, { question: deleteQuestion(listed.map(one => one.name), unlisted), copies: listed, unlisted });
      } else {
        await bodyJsonSchema(req, yes);
        let left = false;
        const still = (): void => { left ||= context.revalidateAuthority?.() === false; if (left) throw new Error("the person signed out"); };
        try { still(); apiSuccess(res, await deleteChatWords(workspace, chat, { account: person, descriptors, still })); }
        catch (error) { if (!left) throw error; } // the check has answered the request
      }
    } else apiError(res, 404, "AMC does not know this address.", "NOT_FOUND");
  } catch (error) { sendFailure(res, error); }
  return true;
}
