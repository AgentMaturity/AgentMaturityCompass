import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { resolveAgentId } from "../fleet/paths.js";
import { pathsDeniedByPolicy } from "../session/sessionRewind.js";
import { ChangesRefused } from "../session/sessionRewindChanges.js";
import { settingsOf } from "../settings/settingsStore.js";
import { directChatPerson, personalChat } from "../studio/chatDraft.js";
import { chatChanges, filesToPutBack, forPage, stillWorking } from "../studio/chatChanges.js";
import { addChecks, folderChecks, hasChecks, runCheck } from "../studio/folderChecks.js";
import { findFiles, folderFile, folderList } from "../studio/folderFiles.js";
import { StepRefusal, type LocalOwner } from "../studio/localOwner.js";
import { NativeTaskServiceError } from "../studio/nativeTaskTypes.js";
import { busy, putBackList, putFilesBack } from "../studio/putFilesBack.js";
import type { NativeTaskDescriptor } from "../studio/nativeTaskDescriptors.js";
import { commitChange, commitPlan, type CommitPlace } from "../toolhub/commitChange.js";
import { copyPlace, copyTop, nameInChat } from "../toolhub/copyPlaces.js";
import { GitRefused, SHOWN_ANYWAY } from "../toolhub/fencedGit.js";
import { baseOf, copyStands } from "../toolhub/folderCopy.js";
import { openGitChanges } from "../toolhub/gitChanges.js";
import { CheckRefused } from "../toolhub/personChecks.js";
import { openInEditor, OpenRefused } from "../toolhub/openInEditor.js";
import { LONGEST_MESSAGE, NO_COMMIT } from "../toolhub/personCommit.js";
import { NOTHING_SENT, pullRequest, sendBranch } from "../toolhub/sendBranch.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { apiSuccess, bodyJsonSchema } from "./apiHelpers.js";
import { answerRefusal, ownerInput, ownerOf, type OwnerRouteContext } from "./ownerRoute.js";

/**
 * What a chat changed in the files of this folder (docs/AGENT_LOOP_CONTINUITY.md). Only the person of the chat reads it, and
 * only at this computer, because the answer holds the text of files. An owner can also put the files back, make a commit of them, or send the branch.
 */
export const asked = z.strictObject({
  chat: z.string().regex(/^[a-f0-9]{64}$/),
  answer: z.string().regex(/^[1-9][0-9]{0,5}$/).transform(Number).optional(),
  agentId: z.string().max(128).regex(/^[a-z0-9][a-z0-9_-]*$/).optional()
});
const backTo = asked.extend({ onward: z.literal("1").optional() });
const putBack = z.strictObject({
  chat: asked.shape.chat, agentId: asked.shape.agentId, answer: z.number().int().min(1).max(999_999).optional(), onward: z.literal(true).optional(),
  files: z.array(z.string().min(1).max(4_096)).min(1).max(300), head: z.string().regex(/^[a-f0-9]{64}$/), password: z.string().min(1).max(1_024)
});
const commit = z.strictObject({
  chat: asked.shape.chat, agentId: asked.shape.agentId, message: z.string().min(1).max(LONGEST_MESSAGE), password: putBack.shape.password,
  files: z.array(z.strictObject({ path: z.string().min(1).max(4_096), mark: z.string().regex(/^[a-f0-9]{32}$/) })).min(1).max(300)
});
const branchOut = z.strictObject({
  chat: asked.shape.chat, agentId: asked.shape.agentId, password: putBack.shape.password, host: z.enum(["github.com", "gitlab.com"]),
  owner: z.string().min(1).max(1_024), repository: z.string().min(1).max(256), branch: z.string().min(1).max(1_024), commit: z.string().regex(/^[a-f0-9]{40}$/)
});
const files = z.strictObject({ chat: asked.shape.chat, agentId: asked.shape.agentId, in: z.string().max(4_096).optional(), find: z.string().max(200).optional(), hidden: z.literal("1").optional() });
const fileText = z.strictObject({ chat: asked.shape.chat, agentId: asked.shape.agentId, path: z.string().min(1).max(4_096) });
const opening = z.strictObject({ chat: asked.shape.chat, agentId: asked.shape.agentId, path: z.string().min(1).max(4_096), line: z.number().int().min(1).max(9_999_999).optional() });
const checkRun = z.strictObject({ chat: asked.shape.chat, agentId: asked.shape.agentId, check: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), rules: putBack.shape.head });
const checksAdded = z.strictObject({ chat: asked.shape.chat, agentId: asked.shape.agentId, ids: z.array(checkRun.shape.check).min(1).max(8), mark: putBack.shape.head, password: putBack.shape.password });
const STATUS = { UNKNOWN: 404, ANSWER_UNKNOWN: 404, UNREADABLE: 409, CHANGED: 409 } as const;

export function question<S extends z.ZodType>(req: IncomingMessage, schema: S): z.output<S> {
  const query = new URL(req.url ?? "/", "http://studio.invalid").searchParams, parsed = schema.safeParse(Object.fromEntries(query));
  if (!parsed.success || new Set(query.keys()).size !== [...query.keys()].length) throw new StepRefusal(400, "INPUT_INVALID", "AMC did not understand this address. Open the changes from the chat.");
  return parsed.data;
}

/** `alone`: only for looking, also a chat that went on working after its person left. */
export function chatOf(req: IncomingMessage, { workspace, nativeTasks }: OwnerRouteContext, { chat, agentId }: Pick<z.infer<typeof asked>, "chat" | "agentId">, alone = false): NativeTaskDescriptor {
  if (!nativeTasks || !directChatPerson(req, nativeTasks)) throw new StepRefusal(403, "CHAT_PRIVATE", "Open AMC on the computer where it runs.");
  const { principalId, demo, admissionActor } = nativeTasks;
  const found = personalChat(workspace, chat, { principalId, demo, agentId: resolveAgentId(workspace, agentId), ...(admissionActor.thisComputer ? { thisComputer: true } : {}) }, alone);
  if (found === null) throw new StepRefusal(404, "CHAT_UNKNOWN", "AMC could not find this chat. Open the chat list again.");
  return found;
}

/** Only a chat that works in the folder sees its files and opens them. */
function folderChatOf(...[req, context, which]: Parameters<typeof chatOf>): NativeTaskDescriptor {
  const chat = chatOf(req, context, which);
  if (chat.tools !== "workspace") throw new StepRefusal(409, "CHAT_NO_FOLDER", "This chat does not work in the folder.");
  return chat;
}

/** Where the files of this chat stand: in the folder itself, or in the copy of it that the chat works in. */
const topOf = (workspace: string, { folderCopy }: NativeTaskDescriptor): string => folderCopy === undefined ? workspace : copyTop(realpathSync.native(workspace), folderCopy);
/** The record names files from the top of the folder. A person in a copy reads the names that they have there, and gives them back. */
const here = ({ folderCopy }: NativeTaskDescriptor) => <T extends { readonly path: string }>(file: T): T => ({ ...file, path: nameInChat(folderCopy, file.path) });
const fromTop = ({ folderCopy }: NativeTaskDescriptor, path: string): string => folderCopy === undefined ? path : join(copyPlace(folderCopy), nameInChat(folderCopy, path));
/** Checks and a pull request belong to the folder itself. */
function notInCopy(chat: NativeTaskDescriptor): NativeTaskDescriptor {
  if (chat.folderCopy !== undefined) throw new StepRefusal(409, "CHANGES_IN_COPY", "This chat works in a copy of the folder. Take its changes over first, then do this in a chat of the folder itself.");
  return chat;
}

/** The folder of the chat, for a step with Git in the name of the person who runs this computer. */
function commitPlace(workspace: string, chat: NativeTaskDescriptor, owner: LocalOwner, nothing = NO_COMMIT): CommitPlace {
  if (chat.tools !== "workspace") throw new StepRefusal(409, "CHAT_NO_FOLDER", "This chat does not work in the folder.");
  if (chat.sessionId === null) throw new StepRefusal(409, "CHANGES_NONE", "This chat has no answer yet.");
  if (stillWorking(chat)) throw new StepRefusal(409, "CHANGES_WORKING", `The AI is still working. Stop it first. ${nothing}`);
  return { workspace, sessionId: chat.sessionId, person: owner.userId, folderCopy: chat.folderCopy };
}

/** One step with Git that an owner takes with the password: a commit, or a branch that goes out. */
async function gitStep<I extends Pick<z.infer<typeof commit>, "chat" | "agentId" | "password">, T>(req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext, schema: z.ZodType<I>,
  { about, nothing, of = chatOf }: { readonly about: string; readonly nothing: string; readonly of?: typeof chatOf }, step: (place: CommitPlace, input: I, owner: LocalOwner, yes: () => Promise<boolean>) => Promise<T | null>): Promise<true> {
  const owner = ownerOf(context), input = await ownerInput(req, context, schema, nothing);
  if (busy.has(context.workspace)) throw new StepRefusal(409, "CHANGES_BUSY", `AMC works on these files already. Wait a moment. ${nothing}`);
  busy.add(context.workspace);
  try {
    const place = (): CommitPlace => commitPlace(context.workspace, of(req, context, input), owner, nothing);
    const done = await step(place(), input, owner, async () => {
      await owner.confirm(input.password, { about, nothing });
      if (context.revalidateAuthority?.() === false) return false;
      place(); // an AI may have begun to work meanwhile
      return true;
    });
    if (done !== null) apiSuccess(res, done);
  } finally { input.password = ""; busy.delete(context.workspace); }
  return true;
}

export async function handleChangesRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse, context: OwnerRouteContext): Promise<boolean> {
  res.setHeader("cache-control", "no-store");
  try {
    if (pathname === "/api/v1/changes" && method === "GET") {
      const { answer, ...which } = question(req, asked), chat = chatOf(req, context, which, true);
      const changes = chatChanges(context.workspace, chat, answer);
      apiSuccess(res, { ...changes, files: changes.files.map(here(chat)), git: existsSync(join(context.workspace, ".git")), hasChecks: hasChecks(context.workspace), copyOf: chat.forkedFrom?.taskId ?? null, folderCopy: chat.folderCopy ?? null, copyGone: chat.folderCopy !== undefined && !copyStands(context.workspace, chat.folderCopy) });
      return true;
    }
    if (pathname === "/api/v1/changes/git" && method === "GET") {
      const which = question(req, asked), chat = chatOf(req, context, which, true);
      if (chat.tools !== "workspace" || which.answer !== undefined) throw new StepRefusal(409, "CHAT_NO_FOLDER", "This chat does not work in the folder.");
      // The Git folder holds more than this chat: a file that the signed rules close to the AI keeps its text here too.
      const { folderCopy: copy } = chat, denied = pathsDeniedByPolicy(context.workspace, copy), closed = (path: string): boolean => denied("fs.read", join(topOf(context.workspace, chat), path));
      const open = await (async () => openGitChanges(context.workspace, { lines: 5_000, closed, copy, ...(copy !== undefined && { base: baseOf(context.workspace, copy) }) }))().catch((error: unknown) => { throw new StepRefusal(409, "CHANGES_NO_GIT", error instanceof GitRefused ? error.message.replace(SHOWN_ANYWAY, "Press Whole chat to see what this chat changed.") : "AMC could not read the Git folder."); });
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, { files: forPage(open.files), more: open.more, hasChecks: hasChecks(context.workspace), folderCopy: copy ?? null });
      return true;
    }
    if (pathname === "/api/v1/changes/files" && method === "GET") {
      const { in: folder = "", find = "", hidden, ...which } = question(req, files), chat = folderChatOf(req, context, which);
      let changed = new Set<string>();
      try { changed = new Set(filesToPutBack(context.workspace, chat).files.map((file) => nameInChat(chat.folderCopy, file.path))); } catch (error) { if (!(error instanceof ChangesRefused)) throw error; } // without the marks the list still helps
      const top = topOf(context.workspace, chat), list = find.trim() === "" ? folderList(top, folder, hidden === "1", changed) : await findFiles(top, find, hidden === "1", changed);
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, { ...list, folderCopy: chat.folderCopy ?? null });
      return true;
    }
    if (pathname === "/api/v1/changes/files/text" && method === "GET") {
      const { path, ...which } = question(req, fileText);
      const chat = folderChatOf(req, context, which);
      apiSuccess(res, folderFile(topOf(context.workspace, chat), nameInChat(chat.folderCopy, path), pathsDeniedByPolicy(context.workspace, chat.folderCopy)));
      return true;
    }
    if (pathname === "/api/v1/changes/open" && method === "POST") {
      const input = await bodyJsonSchema(req, opening);
      const chat = folderChatOf(req, context, input);
      const opensIn = settingsOf(browserPerson(context.nativeTasks?.principalId), { workspace: context.workspace }).get("code.editor");
      await openInEditor(context.workspace, { path: fromTop(chat, input.path), line: input.line, opensIn });
      apiSuccess(res, { opensIn });
      return true;
    }
    if (pathname === "/api/v1/changes/put-back" && method === "GET") {
      ownerOf(context);
      const { answer, onward, ...which } = question(req, backTo);
      const chat = chatOf(req, context, which), list = putBackList(context.workspace, chat, answer, onward === "1");
      apiSuccess(res, { ...list, files: list.files.map(here(chat)), stays: list.stays.map(here(chat)) });
      return true;
    }
    if (pathname === "/api/v1/changes/put-back" && method === "POST") {
      const owner = ownerOf(context), input = await ownerInput(req, context, putBack, "No file was changed.");
      try {
        const chat = chatOf(req, context, input), choice = { ...input, files: input.files.map((path) => fromTop(chat, path)) };
        const done = await putFilesBack(context.workspace, () => chatOf(req, context, input), choice, owner, () => context.revalidateAuthority?.() !== false);
        if (done !== null) apiSuccess(res, { ...done, files: done.files.map(here(chat)) });
      } finally { input.password = ""; }
      return true;
    }
    if (pathname === "/api/v1/changes/commit" && method === "GET") {
      const owner = ownerOf(context), which = question(req, asked), plan = await commitPlan(commitPlace(context.workspace, chatOf(req, context, which), owner));
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, plan);
      return true;
    }
    if (pathname === "/api/v1/changes/commit" && method === "POST") return await gitStep(req, res, context, commit, { about: "a commit", nothing: NO_COMMIT }, commitChange);
    if (pathname === "/api/v1/changes/pull-request" && method === "GET") {
      ownerOf(context);
      const chat = notInCopy(folderChatOf(req, context, question(req, asked)));
      if (chat.sessionId === null) throw new StepRefusal(409, "CHANGES_NONE", "This chat has no answer yet.");
      const draft = await pullRequest(context.workspace, chat.sessionId);
      if (context.revalidateAuthority?.() !== false) apiSuccess(res, draft);
      return true;
    }
    if (pathname === "/api/v1/changes/pull-request" && method === "POST") return await gitStep(req, res, context, branchOut, { about: "sending a branch", nothing: NOTHING_SENT, of: (...which) => notInCopy(chatOf(...which)) }, sendBranch);
    if (pathname === "/api/v1/changes/checks" && method === "GET") {
      ownerOf(context);
      notInCopy(folderChatOf(req, context, question(req, asked)));
      apiSuccess(res, folderChecks(context.workspace));
      return true;
    }
    if (pathname === "/api/v1/changes/checks" && method === "POST") {
      const owner = ownerOf(context), input = await ownerInput(req, context, checkRun, "No check was started."), chat = notInCopy(folderChatOf(req, context, input)), stop = new AbortController();
      const left = (): void => stop.abort();
      res.once("close", left);
      try {
        const done = await runCheck(context.workspace, chat, input, owner, stop.signal);
        if (!stop.signal.aborted && context.revalidateAuthority?.() !== false) apiSuccess(res, done);
      } finally { res.off("close", left); }
      return true;
    }
    if (pathname === "/api/v1/changes/checks/add" && method === "POST") {
      const owner = ownerOf(context), input = await ownerInput(req, context, checksAdded, "Nothing was saved.");
      try {
        const now = await addChecks(context.workspace, () => notInCopy(folderChatOf(req, context, input)), input, owner, () => context.revalidateAuthority?.() !== false);
        if (now !== null) apiSuccess(res, now);
      } finally { input.password = ""; }
      return true;
    }
    return false;
  } catch (error) {
    answerRefusal(res, error instanceof ChangesRefused ? new StepRefusal(STATUS[error.code], `CHANGES_${error.code}`, error.message)
      : error instanceof CheckRefused ? new StepRefusal(409, `CHANGES_CHECK_${error.code}`, error.message)
      : error instanceof OpenRefused ? new StepRefusal(409, `CHANGES_OPEN_${error.code}`, error.message)
      : error instanceof GitRefused ? new StepRefusal(409, pathname.endsWith("/pull-request") && method === "POST" ? "CHANGES_NOT_SENT" : "CHANGES_NO_COMMIT", error.message)
      : error instanceof NativeTaskServiceError ? new StepRefusal(409, "CHAT_UNREADABLE", "AMC could not check this chat. Open the chat again.") : error);
    return true;
  }
}
