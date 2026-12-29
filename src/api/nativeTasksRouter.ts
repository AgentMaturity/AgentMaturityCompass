import { assertNativeTaskData, messageNumber, NATIVE_MESSAGE_BYTES, NATIVE_REQUEST_BYTES, wordsRefusal, nativeTaskForkSchema as forkSchema, nativeTaskStartSchema as startSchema, nativeTaskTurnSchema as turnSchema } from "../studio/nativeTaskInput.js";
import { endsOf, littleRoom } from "../llm/modelAbilities.js";
import { listedCosts } from "../llm/modelFacts.js";
import { pricedOlderWay } from "../budgets/answerRoom.js";
import { refusedChatRoutes } from "../studio/chatNext.js";
import { addressChanges } from "../residency/allowedAis.js";
import { loadDestinationRegistrySnapshot } from "../residency/destinationRegistry.js";
import { earlierRulesHere } from "../rules/workingNotice.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { resolveAgentId } from "../fleet/paths.js";
import { NativeTaskServiceError, type NativeTaskActor, type NativeTaskPrompt, type NativeTaskService } from "../studio/nativeTaskTypes.js";
import { assertNativeExecutionIdentity, NativeAdmissionError, type NativeAdmissionActor } from "../studio/nativeAdmission.js";
import type { LocalOwner } from "../studio/localOwner.js";
import { apiError, apiInternalError, apiSuccess, isRequestBodyError } from "./apiHelpers.js";
import { nativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { endYesesHere } from "../studio/chatSmallChanges.js";
import { openPage, openPageSchema, pageAccess } from "../studio/openPage.js";
import { pdfForPage, pdfWordsSchema } from "../documents/pdfForPage.js";
import { readsPdfHere } from "../documents/pdfWords.js";
import { assertSkillStarts } from "../studio/nativeTaskSkill.js";
import { streamLiveWords } from "./nativeTaskLiveStream.js";
import { isOwnerHere } from "./mcpServersRouter.js";

/** Supplied only by Studio's authenticated, origin-checked delegation boundary. */
export interface NativeTaskApiContext {
  readonly currentAuth?: () => import("../studio/apiDelegation.js").StudioApiAuthContext | null;
  readonly plan?: NativeTaskActor["plan"];
  readonly service: NativeTaskService;
  readonly projectSigner?: ReturnType<typeof import("../studio/studioEsignRoutes.js").projectSigner>;
  /** Only for the addresses of isOwnerPath and /api/v1/told, and only when an owner signed in at this computer. */
  readonly owner?: LocalOwner;
  /** Only for the addresses of isOwnAccountPath. */
  readonly passwords?: import("../studio/studioPassword.js").SigningRequest;
  readonly principalId: string;
  readonly demo: boolean;
  readonly nativeCsrfToken: string | null;
  readonly admissionActor: NativeAdmissionActor;
  readonly executionAllowed: () => boolean;
}

export const agentIdSchema = z.string().min(1).max(128).regex(/^[a-z0-9][a-z0-9_-]*$/, "Choose a valid agent ID.");
const controlSchema = z.object({ expectedRevision: messageNumber }).strict();
/** Without a word it is the pause of the person. `rest`: AMC itself makes room, or opens the chat anew. */
const releaseSchema = controlSchema.extend({ intent: z.enum(["end-permission", "rest"]).optional() });
const resumeSchema = controlSchema.extend({ byItself: z.literal(true).optional() });
const shortenSchema = controlSchema.extend({ message: z.number().int().min(1).max(1_000_000) });
const goPastSchema = controlSchema.extend({ how: z.enum(["more", "none"]) });
const steerSchema = controlSchema.extend({ text: z.string() });
const listQuerySchema = z.object({ agentId: agentIdSchema.optional(), includeArchived: z.enum(["true", "false"]).optional(), everyAgent: z.literal("true").optional() }).strict();

/** The first and the next message of a chat may carry pictures, and a PDF comes whole so that AMC can read its words. Any other request keeps the size of every route. */
export const chatMessageBytes = (pathname: string, method: string): number | undefined =>
  method === "POST" && /^\/api\/v1\/native-tasks(?:\/pdf-words|\/[a-zA-Z0-9_-]{8,128}\/turn)?$/.test(pathname) ? NATIVE_MESSAGE_BYTES : undefined;

/** Native admission hashes the exact supported body: never sanitize away unknown fields first. */
export async function bodyJsonSchema<T extends z.ZodTypeAny>(req: IncomingMessage, schema: T, maxBytes = NATIVE_REQUEST_BYTES): Promise<z.output<T>> {
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let length = 0, refused = false;
    const fail = (error: NativeTaskServiceError) => { refused = true; chunks.length = 0; reject(error); };
    req.on("data", (chunk: Buffer | string) => {
      if (refused) return; // Drain without retaining an oversized request.
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      length += bytes.length;
      if (length > maxBytes) { fail(new NativeTaskServiceError("INPUT_TOO_LARGE", 413, `This request is larger than ${maxBytes / NATIVE_REQUEST_BYTES} MB. Send less at once.`)); return; }
      chunks.push(bytes);
    });
    req.once("end", () => { if (!refused) resolve(Buffer.concat(chunks)); });
    req.once("error", () => fail(new NativeTaskServiceError("INPUT_INVALID", 400, "Native request body could not be read.")));
    req.once("aborted", () => fail(new NativeTaskServiceError("INPUT_INVALID", 400, "Native request body was interrupted.")));
  });
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new NativeTaskServiceError("INPUT_INVALID", 400, "Native JSON requires lossless UTF-8.");
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new NativeTaskServiceError("INPUT_INVALID", 400, "Native request body must be JSON."); }
  assertNativeTaskData(value, maxBytes);
  return schema.parse(value);
}

function query(req: IncomingMessage): URLSearchParams {
  return new URL(req.url ?? "/", "http://native.invalid").searchParams;
}

/** Never let proxies and the server select different identities from one URL. */
function assertQuery(params: URLSearchParams, allowed: readonly string[]): void {
  if ([...params.keys()].some(key => !allowed.includes(key) || params.getAll(key).length !== 1)) {
    throw new NativeTaskServiceError("QUERY_INVALID", 400,
      "AMC did not understand this chat address. Load the page again.");
  }
}

function actorFor(workspace: string, context: NativeTaskApiContext, rawAgent?: string | null): NativeTaskActor {
  const explicit = rawAgent === undefined || rawAgent === null ? undefined : agentIdSchema.parse(rawAgent);
  return { ...(context.plan ? { plan: context.plan } : {}), principalId: context.principalId, thisComputer: context.admissionActor?.thisComputer, demo: context.demo,
    agentId: resolveAgentId(workspace, explicit) };
}

export function sendFailure(res: ServerResponse, error: unknown): void {
  if (isRequestBodyError(error)) { apiError(res, error.statusCode, error.message); return; }
  if (error instanceof z.ZodError) error = wordsRefusal(error) ?? error;
  if (error instanceof z.ZodError) { apiError(res, 400, "AMC did not understand this request. Load the page again."); return; }
  // Native service errors are explicitly public, unlike provider/process/credential exceptions.
  if (error instanceof NativeTaskServiceError || error instanceof NativeAdmissionError) {
    res.statusCode = error.statusCode;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: false, error: error.message, code: error.code, ...(error instanceof NativeTaskServiceError && error.detail ? { detail: error.detail } : {}) }));
    return;
  }
  apiInternalError(res, error, "AMC could not finish this request. Check the chat before you try again.");
}

export async function handleNativeTasksRoute(
  pathname: string, method: string, req: IncomingMessage, res: ServerResponse,
  context: { workspace: string; nativeTasks?: NativeTaskApiContext; roles?: ReadonlySet<string>; revalidateAuthority?: () => boolean }
): Promise<boolean> {
  const prefix = "/api/v1/native-tasks";
  if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return false;
  res.setHeader("cache-control", "no-store");
  const native = context.nativeTasks;
  if (!native) { apiError(res, 503, "AMC could not open chats here. Sign in to Studio and try again."); return true; }
  try {
    const params = query(req);
    if (pathname === `${prefix}/options` && method === "GET") {
      assertQuery(params, ["agentId"]);
      const configuration = await native.service.configuration(actorFor(context.workspace, native, params.get("agentId")));
      // Studio's only opt-in is the service's, from its operator environment at start; `shell.reason` is the banner text (P0-06).
      const refused = refusedChatRoutes(context.workspace, configuration.providers.map(row => row.id));
      const snapshot = refused.size ? loadDestinationRegistrySnapshot(context.workspace) : null;
      const moved = snapshot?.state === "verified" ? addressChanges(context.workspace, snapshot.registry) : null;
      const olderOnly = pricedOlderWay(context.workspace, configuration.agentId);
      const providers = configuration.providers.map(row => {
        const costs = row.address === undefined ? listedCosts(row.id) : {}, ends = endsOf(row.id); // another address has its own prices
        return { ...row, ...(refused.has(row.id) && { refused: "rules", addressChange: moved?.get(row.id) }),
          ...(Object.keys(costs).length > 0 && { costs }), ...(Object.keys(ends).length > 0 && { ends }), ...(row.id === "openai" && olderOnly.length > 0 && { olderOnly }) };
      });
      apiSuccess(res, { ...configuration, providers, nativeCsrfToken: native.nativeCsrfToken, executionBlocked: !native.executionAllowed(),
        ...(!configuration.demo && earlierRulesHere(context.workspace, configuration.agentId)),
        pages: pageAccess(context.workspace, actorFor(context.workspace, native, params.get("agentId"))), shell: nativeShellReadiness(context.workspace, native.service.shellOptIn ?? undefined), pdfWords: readsPdfHere() });
      return true;
    }
    if (pathname === `${prefix}/open-page` && method === "POST") {
      assertQuery(params, []);
      const asked = await bodyJsonSchema(req, openPageSchema);
      if (context.revalidateAuthority?.() === false) return true;
      if (!native.executionAllowed()) throw new NativeTaskServiceError("READ_ONLY", 403, "This workspace is read-only, so AMC opens no page. Ask the owner to check its signatures.");
      apiSuccess(res, await openPage(context.workspace, actorFor(context.workspace, native, asked.agentId), asked));
      return true;
    }
    if (pathname === `${prefix}/pdf-words` && method === "POST") {
      assertQuery(params, []);
      const asked = await bodyJsonSchema(req, pdfWordsSchema, NATIVE_MESSAGE_BYTES);
      actorFor(context.workspace, native, asked.agentId);
      if (context.revalidateAuthority?.() === false) return true;
      if (!native.executionAllowed()) throw new NativeTaskServiceError("READ_ONLY", 403, "This workspace is read-only, so AMC reads no file for a message. Ask the owner to check its signatures.");
      apiSuccess(res, await pdfForPage(asked));
      return true;
    }
    if (pathname === `${prefix}/files` && method === "GET") {
      assertQuery(params, ["agentId", "copy"]);
      actorFor(context.workspace, native, params.get("agentId"));
      const { directChatPerson } = await import("../studio/chatDraft.js");
      if (context.revalidateAuthority?.() === false) return true;
      if (!directChatPerson(req, native)) { apiError(res, 403, "Sign in on this computer to see the files of this folder.", "CHAT_PRIVATE"); return true; }
      const copy = params.get("copy") ?? undefined;
      if (copy !== undefined && !(await import("../toolhub/folderCopy.js")).copyStands(context.workspace, copy)) { apiError(res, 409, "This copy of the folder is gone. Start a new chat.", "COPY_GONE"); return true; }
      const { folderFiles } = await import("../studio/chatReads.js");
      const found = await folderFiles(context.workspace, undefined, copy);
      if (context.revalidateAuthority?.() === false) return true;
      if (found) apiSuccess(res, found);
      else apiError(res, 503, "AMC could not read the names of the files. Try again.", "FILES_UNREADABLE");
      return true;
    }
    if (pathname === prefix && method === "GET") {
      assertQuery(params, ["agentId", "includeArchived", "everyAgent"]);
      const selection = listQuerySchema.parse(Object.fromEntries(params));
      apiSuccess(res, { tasks: await native.service.list({ ...actorFor(context.workspace, native, selection.agentId), ...(selection.everyAgent && { everyAgent: true }) }, selection.includeArchived === "true") });
      return true;
    }
    if (pathname === prefix && method === "POST") {
      assertQuery(params, []);
      const input = await bodyJsonSchema(req, startSchema, NATIVE_MESSAGE_BYTES);
      if (context.revalidateAuthority && !context.revalidateAuthority()) return true;
      if (!native.executionAllowed()) throw new NativeTaskServiceError("READ_ONLY", 403, "This workspace is read-only. Ask the owner to check its signatures before starting a chat.");
      if (input.settings?.["chat.private"]) {
        const { directChatSession } = await import("../studio/chatDraft.js");
        if (context.revalidateAuthority?.() === false) return true;
        if (!directChatSession(req, native)) { apiError(res, 403, "Sign in on this computer to start a private chat. Only there AMC can end it.", "CHAT_PRIVATE"); return true; }
      }
      const actor = actorFor(context.workspace, native, input.agentId);
      assertNativeExecutionIdentity({ actor: native.admissionActor, provider: input.provider, tools: input.tools, detached: input.detached });
      if (input.mcp && !isOwnerHere(req, native, context.roles)) throw new NativeTaskServiceError("MCP_OWNER", 403, "Only the owner of this workspace can use tool programs in a chat, at this computer.");
      if (!input.detached) assertSkillStarts(context.workspace, input as NativeTaskPrompt);
      apiSuccess(res, await native.service.start({ ...actor, pageChat: true }, input), 202);
      return true;
    }
    const helpersAt = async (taskId: string, helperId?: string, stop = false): Promise<boolean> => {
      assertQuery(params, ["agentId"]);
      const { handleChatHelpers } = await import("./chatHelpersRouter.js"), actor = actorFor(context.workspace, native, params.get("agentId"));
      await handleChatHelpers({ actor, taskId, helperId, stop }, req, res, { ...context, nativeTasks: native });
      return true;
    };
    const helpers = pathname.slice(prefix.length).match(/^\/([a-zA-Z0-9_-]{8,128})\/helpers$/);
    if (helpers && method === "GET") return await helpersAt(helpers[1]!);
    const helper = pathname.slice(prefix.length).match(/^\/([a-zA-Z0-9_-]{8,128})\/helpers\/([a-zA-Z0-9_-]{1,128})$/);
    if (helper && method === "GET") return await helpersAt(helper[1]!, helper[2]);
    const background = pathname.slice(prefix.length).match(/^\/([a-zA-Z0-9_-]{8,128})\/background(\/stop)?$/);
    if (background) {
      assertQuery(params, ["agentId"]);
      if (method !== (background[2] ? "POST" : "GET")) { apiError(res, 405, "The background commands of a chat can be read here, and one can be stopped."); return true; }
      const stop = background[2] ? (await bodyJsonSchema(req, z.object({ command: z.string().min(1).max(256) }).strict())).command : undefined;
      if (context.revalidateAuthority?.() === false) return true;
      const found = await native.service.background(actorFor(context.workspace, native, params.get("agentId")), background[1]!, stop);
      if (stop !== undefined && !found?.stopped) throw new NativeTaskServiceError("COMMAND_FINISHED", 409, "This command does not run any more.");
      apiSuccess(res, { commands: found?.commands ?? [], ...(found?.gaveWay && { gaveWay: found.gaveWay }) });
      return true;
    }
    const helperStop = pathname.slice(prefix.length).match(/^\/([a-zA-Z0-9_-]{8,128})\/helpers\/([a-zA-Z0-9_-]{1,128})\/stop$/);
    if (helperStop && method === "POST") return await helpersAt(helperStop[1]!, helperStop[2], true);
    if (helpers || helper || helperStop) { apiError(res, 405, helperStop ? "Stopping a helper needs its button." : "The helpers of a chat can only be read here."); return true; }
    const match = pathname.slice(prefix.length).match(/^\/([a-zA-Z0-9_-]{8,128})(?:\/(turn|steer|cancel|release|resume|verify|archive|fork|title|timeline|memory|shorten|go-past|live|output|draft|next))?$/);
    if (!match) { apiError(res, 404, "AMC could not find this chat. Open the chat list again."); return true; }
    const taskId = match[1]!;
    const action = match[2];
    assertQuery(params, action === undefined && method === "GET" ? ["agentId", "cursor", "pageCursor", "limit", "before"] : action === "memory" ? ["agentId", "short"]
      : action === "timeline" ? ["agentId", "answer"] : action === "output" ? ["agentId", "locator"] : ["agentId"]);
    const actor = actorFor(context.workspace, native, params.get("agentId"));
    const readChat = async (offerNext: boolean): Promise<boolean> => {
      const { directChatPerson, personalChat, chatDraft } = await import("../studio/chatDraft.js");
      if (context.revalidateAuthority?.() === false) return true;
      if (!directChatPerson(req, native)) { apiError(res, 403, "Sign in on this computer to use this chat.", "CHAT_PRIVATE"); return true; }
      const next = offerNext ? await import("../studio/chatNext.js") : null;
      try {
        const config = next && native.executionAllowed() ? await native.service.configuration(actor) : null;
        if (context.revalidateAuthority?.() === false) return true;
        const chat = personalChat(context.workspace, taskId, actor);
        if (!chat) { apiError(res, 404, "AMC could not find this chat.", "CHAT_UNKNOWN"); return true; }
        if (next) {
          apiSuccess(res, config && next.nextAi(context.workspace, chat, actor, config));
          return true;
        }
        const draft = chatDraft(context.workspace, chat);
        if (draft) { apiSuccess(res, draft); return true; }
      } catch { if (next) { apiSuccess(res, null); return true; } }
      apiError(res, 409, "AMC could not check a finished answer. Open the chat again.", "CHAT_UNREADABLE");
      return true;
    };
    if (action === "draft") {
      if (method !== "GET") { apiError(res, 405, "Open the chat again."); return true; }
      return await readChat(false);
    }
    if (action === "next") {
      if (method !== "GET") { apiError(res, 405, "Open the chat again."); return true; }
      return await readChat(true);
    }
    if (action === "timeline") {
      if (method !== "GET") { apiError(res, 405, "Timeline is read-only."); return true; }
      const answer = params.get("answer") ?? undefined; // the end of one answer, to read what the AI was thinking before it
      if (answer !== undefined && !/^[a-f0-9]{64}$/.test(answer)) { apiError(res, 400, "AMC did not understand this chat address. Load the page again."); return true; }
      // Always authenticate the task descriptor through poll. Session IDs are never supplied by the caller.
      const { task } = native.service.poll(actor, taskId);
      if (task.sessionId === null) {
        apiSuccess(res, { taskId, eventCount: 0, events: [], headEventHash: null, truncated: false, review: "not-started" });
      } else {
        try {
          const { readNativeTimeline } = await import("../studio/nativeTaskProjection.js");
          if (context.revalidateAuthority && !context.revalidateAuthority()) return true;
          const timeline = readNativeTimeline(context.workspace, task.sessionId, actor.agentId, answer);
          if (timeline.thoughts === null) apiError(res, 404, "This answer does not belong to this chat.", "ANSWER_UNKNOWN");
          else apiSuccess(res, { taskId, ...timeline });
        } catch { apiError(res, 409, "AMC could not check this chat. Restore the original record and open the chat again."); }
      }
      return true;
    }
    if (action === "memory") {
      if (method !== "GET") { apiError(res, 405, "The memory of a chat can only be read."); return true; }
      const short = params.get("short"), { task } = native.service.poll(actor, taskId); // it checks whose chat this is
      if (short !== null && !/^[a-zA-Z0-9_-]{8,128}$/.test(short)) throw new NativeTaskServiceError("QUERY_INVALID", 400, "AMC did not understand this chat address. Load the page again.");
      if (task.sessionId === null) throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "This chat has no record yet.");
      const { readChatMemory } = await import("../studio/nativeTaskMemory.js");
      if (context.revalidateAuthority?.() === false) return true;
      const memory = readChatMemory(context.workspace, task.sessionId, actor.agentId, short);
      const advice = short === null && task.model && littleRoom(task.provider, task.model);
      apiSuccess(res, advice ? { ...memory, littleRoom: advice } : memory);
      return true;
    }
    if (action === "output") {
      if (method !== "GET") { apiError(res, 405, "A result can only be read."); return true; }
      const locator = params.get("locator") ?? "";
      const { parseSpillLocator } = await import("../session/spill/spillTypes.js");
      if (parseSpillLocator(locator) === null) { apiError(res, 400, "AMC did not understand this address. Load the page again."); return true; }
      const { task } = native.service.poll(actor, taskId); // the session comes from the chat of this person, never from the caller
      try {
        const { restOfResult } = await import("../studio/chatReads.js");
        if (context.revalidateAuthority?.() === false) return true;
        const result = task.sessionId === null ? { status: "unknown" as const } : restOfResult(context.workspace, task.sessionId, locator);
        if (result.status === "ok") apiSuccess(res, { text: result.text, bytes: result.bytes });
        else if (result.status === "unknown") apiError(res, 404, "This result does not belong to this chat.", "OUTPUT_UNKNOWN");
        else if (result.status === "gone") apiError(res, 410, "AMC does not keep the rest of this result any more.", "OUTPUT_GONE");
        else if (result.status === "large") apiError(res, 413, "This result is too large for the page. Read it in the terminal.", "OUTPUT_LARGE");
        else apiError(res, 415, "This result is not text. Read it in the terminal.", "OUTPUT_BINARY");
      } catch { apiError(res, 409, "AMC could not check the rest of this result, so it does not show it.", "OUTPUT_UNREADABLE"); }
      return true;
    }
    if (action === "live") {
      if (method !== "GET") { apiError(res, 405, "The live words of a chat can only be read."); return true; }
      streamLiveWords(res, reader => native.service.live(actor, taskId, reader), context.revalidateAuthority ?? (() => true));
      return true;
    }
    if (action === undefined && method === "GET") {
      const before = params.get("before");
      if (before !== null) {
        if (["cursor", "pageCursor", "limit"].some(name => params.has(name)) || !/^[1-9][0-9]{0,14}$/.test(before))
          throw new NativeTaskServiceError("CURSOR_INVALID", 400, "Load the page again to see the earlier answers.");
        apiSuccess(res, native.service.poll(actor, taskId, { before: Number(before) }));
        return true;
      }
      if (params.has("pageCursor") || params.has("limit")) {
        const pageCursor = params.get("pageCursor"), rawLimit = params.get("limit");
        if (params.has("cursor") || (pageCursor !== null && (pageCursor.length < 1 || pageCursor.length > 2048))
          || (rawLimit !== null && (!/^[1-9][0-9]{0,2}$/.test(rawLimit) || Number(rawLimit) > 256))) {
          throw new NativeTaskServiceError("CURSOR_INVALID", 400, "Choose one native history cursor mode and a page limit from 1 to 256.");
        }
        apiSuccess(res, await native.service.poll(actor, taskId, {
          ...(pageCursor === null ? {} : { cursor: pageCursor }), ...(rawLimit === null ? {} : { limit: Number(rawLimit) }) }));
        return true;
      }
      const raw = params.get("cursor") ?? "0";
      if (!/^(0|[1-9][0-9]{0,14})$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
        apiError(res, 400, "Choose a nonnegative event cursor."); return true;
      }
      apiSuccess(res, await native.service.poll(actor, taskId, Number(raw)));
      return true;
    }
    if (method !== "POST" || action === undefined) {
      apiError(res, 405, "AMC did not understand this request. Load the page again."); return true;
    }
    if (action === "turn") {
      const input = await bodyJsonSchema(req, turnSchema, NATIVE_MESSAGE_BYTES);
      if (context.revalidateAuthority && !context.revalidateAuthority()) return true;
      if (!native.executionAllowed()) throw new NativeTaskServiceError("READ_ONLY", 403, "This workspace is read-only. Your message was not sent. Ask the owner to check its signatures.");
      const current = await native.service.poll(actor, taskId);
      assertNativeExecutionIdentity({ actor: native.admissionActor, provider: current.task.provider, tools: current.task.tools });
      assertSkillStarts(context.workspace, input as NativeTaskPrompt);
      apiSuccess(res, await native.service.turn(actor, taskId, input), 202);
      return true;
    }
    if (action === "steer") {
      const input = await bodyJsonSchema(req, steerSchema);
      if (context.revalidateAuthority && !context.revalidateAuthority()) return true;
      if (!native.executionAllowed()) throw new NativeTaskServiceError("READ_ONLY", 403, "This workspace is read-only. Your instruction was not sent. Ask the owner to check its signatures.");
      const { task } = native.service.poll(actor, taskId);
      assertNativeExecutionIdentity({ actor: native.admissionActor, provider: task.provider, tools: task.tools });
      apiSuccess(res, await native.service.steer(actor, taskId, input));
      return true;
    }
    if (action === "fork") {
      const input = await bodyJsonSchema(req, forkSchema);
      if (context.revalidateAuthority && !context.revalidateAuthority()) return true;
      if (!native.executionAllowed()) throw new NativeTaskServiceError("READ_ONLY", 403, "This workspace is read-only. AMC copied nothing. Ask the owner to check its signatures.");
      const current = await native.service.poll(actor, taskId);
      assertNativeExecutionIdentity({ actor: native.admissionActor, provider: input.provider ?? current.task.provider, tools: current.task.tools });
      if (input.replaces || input.newTools || (input.words && input.provider && input.provider !== current.task.provider)) {
        const { directChatSession } = await import("../studio/chatDraft.js");
        if (context.revalidateAuthority?.() === false) return true;
        if (!directChatSession(req, native)) { apiError(res, 403, "Sign in on this computer to copy this chat.", "CHAT_PRIVATE"); return true; }
      }
      apiSuccess(res, await native.service.fork(actor, taskId, input), 202);
      return true;
    }
    if (action === "title") {
      const input = await bodyJsonSchema(req, z.unknown()); // the service says in words what a name may be
      if (context.revalidateAuthority && !context.revalidateAuthority()) return true;
      apiSuccess(res, native.service.title(actor, taskId, input));
      return true;
    }
    if (action === "go-past") {
      const input = await bodyJsonSchema(req, goPastSchema);
      if (context.revalidateAuthority && !context.revalidateAuthority()) return true;
      if (!native.executionAllowed()) throw new NativeTaskServiceError("READ_ONLY", 403, "This workspace is read-only. AMC changed no limit. Ask the owner to check its signatures.");
      apiSuccess(res, await native.service.goPast(actor, taskId, input));
      return true;
    }
    if (action === "shorten") {
      const input = await bodyJsonSchema(req, shortenSchema);
      if (context.revalidateAuthority && !context.revalidateAuthority()) return true;
      if (!native.executionAllowed()) throw new NativeTaskServiceError("READ_ONLY", 403, "This workspace is read-only. AMC shortened nothing. Ask the owner to check its signatures.");
      apiSuccess(res, await native.service.shorten(actor, taskId, input));
      return true;
    }
    const { expectedRevision, intent, byItself } = action === "release" ? { ...await bodyJsonSchema(req, releaseSchema), byItself: undefined }
      : action === "resume" ? { ...await bodyJsonSchema(req, resumeSchema), intent: undefined }
      : { ...await bodyJsonSchema(req, controlSchema), intent: undefined, byItself: undefined };
    if (context.revalidateAuthority && !context.revalidateAuthority()) return true;
    if (action === "resume") {
      if (!native.executionAllowed()) throw new NativeTaskServiceError("READ_ONLY", 403, "This workspace is read-only. Ask the owner to check its signatures before opening the chat again.");
      const current = await native.service.poll(actor, taskId);
      assertNativeExecutionIdentity({ actor: native.admissionActor, provider: current.task.provider, tools: current.task.tools });
    }
    const result = action === "cancel" ? await native.service.cancel(actor, taskId, expectedRevision)
      : action === "release" ? await native.service.release(actor, taskId, expectedRevision, intent ?? "pause")
      : action === "resume" && byItself ? await native.service.resume(actor, taskId, expectedRevision, byItself)
      : action === "resume" ? await native.service.resume(actor, taskId, expectedRevision)
      : action === "archive" ? await native.service.archive(actor, taskId, expectedRevision)
      : await native.service.verify(actor, taskId, expectedRevision);
    // The chat can have been closed somewhere else, for example by the repair of a broken record. It is put away by now, whatever comes of this.
    if (action === "archive") await endYesesHere(context.workspace, { sessionId: result.sessionId, principalId: actor.principalId }).catch(() => undefined);
    apiSuccess(res, result, action === "cancel" ? 202 : 200);
    return true;
  } catch (error) { sendFailure(res, error); return true; }
}
