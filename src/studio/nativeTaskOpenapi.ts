import { NATIVE_TASK_WAYS } from "../acp/acpRuntimeContracts.js";
import { aiCodes } from "../llm/aiFailures.js";
import { CAREFUL_STEPS, MOST_STEPS, USUAL_STEPS } from "../agent/answerSteps.js";
import { completionStatuses, completionReasons } from "../agent/taskCompletion.js";
import { CHAT_MAX_TOKENS } from "../llm/chatOutputLimit.js";
import { STUDIO_TRIAL_CONNECTIONS } from "../llm/studioProviders.js";
import { NATIVE_TASK_MAX_MESSAGES, STUDIO_QUEUE_STATES, STUDIO_NATIVE_PROVIDERS, STUDIO_TRIAL_PROVIDERS } from "./nativeTaskTypes.js";
import { MAX_NATIVE_PDF_BYTES } from "../attachments/nativeImageInput.js";
import { MAX_NATIVE_AUDIO_BYTES } from "../attachments/nativeAudioInput.js";
import { MOST_EVENTS } from "./nativeTaskProjection.js";
import { answersLeftOutSchema } from "./chatsOpenapi.js";
import { CHAT_MAX_TEXT_BYTES } from "../utils/nativeTaskText.js";
import { WORK_KINDS } from "../you/aboutYouStore.js";
import { WAITING_REASONS } from "./nativeTaskWaiting.js";
import type { OpenApiOperation } from "./openapiTypes.js";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const string = { type: "string" };
const nullableString = { type: ["string", "null"] };
const integer = { type: "integer", minimum: 0 };
/** A copy starts at revision 1 regardless of the number of messages it carries. */
const revision = { type: "integer", minimum: 1, maximum: NATIVE_TASK_MAX_MESSAGES };
const bool = { type: "boolean" };
const strings = { type: "array", items: string };
const uuid = { type: "string", format: "uuid" };
const digest = { type: "string", pattern: "^[a-f0-9]{64}$" };
const provider = { type: "string", enum: [...STUDIO_NATIVE_PROVIDERS, "chatgpt", "ondevice"] };
const tools = { type: "string", enum: ["none", "workspace", "web"] };
const way = { type: "string", enum: [...NATIVE_TASK_WAYS], description: "How the AI works for this one message of a chat with a folder. plan: the answer only reads and ends with a plan. read: it only reads. ask-all: it asks before every step, also before it reads. Without it the AI works as usual." };
const wayBefore = { const: "ask-all", description: "Only beside way: plan. The chat asked before every step before it planned, so the work after the plan asks again." };
const folderCopy = { type: "string", pattern: "^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$", description: "The copy of the folder that this chat works in for good. It changes files only there and runs no commands. Without it the chat works in the folder itself." };
const toolNames = { type: "array", items: { type: "string", pattern: "^[a-z][a-z0-9_.-]{0,127}$" },
  minItems: 1, maxItems: 64, uniqueItems: true, description: "Limit an interactive workspace task to these exact names within the signed toolsDigest. Omitting this list keeps the full signed scope." };
const mcp = { type: "string", pattern: "^(user|project):[a-zA-Z0-9_-]{1,32}$" };
const chatSettings = { type: "object", maxProperties: 64, additionalProperties: { description: "A yes or no, a number, words, a list of words, or words by name." } };
const agent = { type: "string", minLength: 1, maxLength: 128, pattern: "^[a-z0-9][a-z0-9_-]*$" };
const words = (most: number, about: string) => ({ type: "string", minLength: 1, maxLength: most,
  description: `${about}, at most ${most / 1024} KB in UTF-8. Control characters other than tabs and line breaks are refused.` });
const prompt = words(CHAT_MAX_TEXT_BYTES, "The words of the message. A detached task takes 16 KB");
const object = (properties: Record<string, unknown>, required = Object.keys(properties), optional: readonly string[] = []) =>
  ({ type: "object", additionalProperties: false, required: required.filter(key => !optional.includes(key)), properties });
const ENDED = object({ words: string, fine: bool });
const readFolder = { ...string, description: "The name of another folder the agent read, while it is still open to this agent." };
const envelope = (data: Record<string, unknown>) => object({ ok: { type: "boolean", const: true }, data });
const json = (description: string, schema: Record<string, unknown>) =>
  ({ description, content: { "application/json": { schema } } });
const body = (schema: string) => ({ required: true, content: { "application/json": { schema: ref(schema) } } });

const agentParameter = { name: "agentId", in: "query", required: false, schema: agent,
  description: "Selected agent; defaults to the workspace selection. A task remains pinned to its original owner and agent." };
const helperParameter = { name: "helperId", in: "path", required: true, schema: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,128}$" }, description: "The number of the helper's own record, as the list gives it." };
const taskParameter = { name: "taskId", in: "path", required: true, schema: digest };
export const mutationHeaders = [
  { name: "x-amc-native-intent", in: "header", required: true,
    schema: { type: "string", const: "task-workspace-v1" }, description: "Explicit native task/approval mutation intent." },
  { name: "x-amc-native-csrf", in: "header", required: false, schema: string,
    description: "Required with a human session cookie; obtain from options or /auth/me. Never use in a URL." },
  { name: "Origin", in: "header", required: false, schema: string,
    description: "Required for cookie mutations; must match a configured browser origin and the request Host. Admin-token clients may omit it." }
];

function operation(summary: string, responseSchema: string, write = false, requestSchema?: string,
  status = "200", parameters: Array<Record<string, unknown>> = []): OpenApiOperation {
  return {
    summary, tags: ["Studio", "Native Tasks"], security: [{ adminToken: [] }, { sessionCookie: [] }],
    parameters: [...parameters, ...(write ? mutationHeaders : [])],
    ...(requestSchema ? { requestBody: body(requestSchema) } : {}),
    responses: {
      [status]: json(status === "202" ? "Admission recorded; inspect the task for its actual outcome." : "Current owned task state or operation outcome; no-store.", ref(responseSchema)),
      "400": json("Invalid request, unknown or repeated query fields, or bounds exceeded.", ref("NativeTaskError")),
      "401": json("A verified human session or bootstrap admin token is required.", ref("NativeTaskError")),
      "403": json("Identity, role, origin, CSRF, demo or read-only policy refused the operation.", ref("NativeTaskError")),
      "404": json("Unknown task or task belongs to another owner/agent.", ref("NativeTaskError")),
      "409": json("Revision, request ID, signed scope or task state conflict. Refresh; do not automatically replay.", ref("NativeTaskError")),
      "413": json("Request body exceeds the server's JSON limit.", ref("NativeTaskError")),
      "429": json("Active task or retained task capacity reached.", ref("NativeTaskError")),
      "500": json("Task status is uncertain. Inspect recorded state before another submission.", ref("NativeTaskError")),
      "503": json("Native task service is unavailable.", ref("NativeTaskError"))
    }
  };
}

/** The statuses that this request has beside the ones of every request here. */
const alsoAnswers = (request: OpenApiOperation, more: Record<string, string>): OpenApiOperation =>
  ({ ...request, responses: { ...request.responses, ...Object.fromEntries(Object.entries(more).map(([status, about]) => [status, json(about, ref("NativeTaskError"))])) } });
/** A request of a signed-in person only, never of an admin token. The browser then always sends its proof and its origin. */
const onlySignedIn = (request: OpenApiOperation): OpenApiOperation =>
  ({ ...request, security: [{ sessionCookie: [] }], parameters: mutationHeaders.map(header => ({ ...header, required: true })) });

/** The one route here that answers with an event stream; what it refuses, it refuses as JSON before the stream begins. */
function liveWords(): OpenApiOperation {
  const { responses, ...rest } = operation("Follow the words of an answer while it is written", "NativeTaskError", false, undefined, "200", [taskParameter, agentParameter]);
  return { ...rest,
    description: "Server-sent events. idle {}: nothing is being written. words {turn, from, text}: new text from offset from. The turn is the chat revision. A higher turn ends the preceding answer. An offset of zero replaces the displayed answer. again {turn}: the words so far do not count. held {turn}: more than 400 characters wait, because they may be part of a secret; the next event ends that. end {turn, matches}: the answer is over, so read the task once. The words are provisional; the task's record holds the answer. The stream stays open for the next message and ends when the caller may no longer read the task.",
    responses: { ...responses,
      "200": { description: "The event stream; a comment line every 15 seconds keeps it open.", content: { "text/event-stream": { schema: string } } },
      "409": json("A reviewed example or a background task does not show its answer word by word. Read the task.", ref("NativeTaskError")),
      "503": json("A fifth stream for one person or a 65th overall returns NATIVE_LIVE_BUSY. Existing streams stay open. Read the chat instead.", ref("NativeTaskError")) } };
}

export function nativeTaskEndpoints(): Record<string, Record<string, OpenApiOperation>> {
  const prefix = "/api/v1/native-tasks";
  const personal = (summary: string, response: string) => ({
    get: { ...operation(summary, response, false, undefined, "200", [taskParameter, agentParameter]), security: [{ sessionCookie: [] }] }
  });
  const paths: Record<string, Record<string, OpenApiOperation>> = {
    [`${prefix}/{taskId}/draft`]: personal("Read your verified question and last finished answer on this computer. CHAT_UNREADABLE if incomplete.", "NativeTaskDraftResponse"),
    [`${prefix}/{taskId}/next`]: personal("Suggest the next permitted AI after a failure. Sends nothing. Null if unavailable.", "NativeTaskNextResponse"),
    [`${prefix}/{taskId}/output`]: { get: alsoAnswers(operation("Read all of a step's result of which the chat holds the beginning and the end, at most 1 MiB of text with secrets hidden. OUTPUT_UNKNOWN, OUTPUT_GONE, OUTPUT_LARGE, OUTPUT_BINARY or OUTPUT_UNREADABLE if AMC cannot show it.",
      "NativeTaskOutputResponse", false, undefined, "200", [taskParameter, agentParameter,
        { name: "locator", in: "query", required: true, schema: string, description: "The locator in the shortened result." }]),
    { "410": "OUTPUT_GONE: AMC does not keep the rest any more.", "415": "OUTPUT_BINARY: the result is not text." }) },
    [`${prefix}/open-page`]: { post: alsoAnswers(onlySignedIn(operation("Read one page that this person pasted, and return its words marked as untrusted. AMC opens only http(s) addresses by name on the open net, without scripts, up to 5 MB and 20 seconds. NATIVE_PAGE_OFF until an owner sets web.open-pages. NATIVE_PAGE_MOVED with detail.to if the page is on another site now.",
      "NativeTaskPageResponse", true, "NativeTaskPageRequest")),
    { "422": "The page is too large, moved, empty or not text, or its site is unknown. The code says which.", "502": "AMC could not reach the page or check its certificate.", "504": "NATIVE_PAGE_SLOW: the page did not answer in time." }) },
    [`${prefix}/pdf-words`]: { post: alsoAnswers(onlySignedIn(operation("Read the words of one PDF for an AI that takes no PDF: at most 7 MB, 200 pages and 10 seconds. A program of this computer reads it inside a fence without network, and AMC keeps nothing of the file. With pictures the pages of a scan come back as JPEG. NATIVE_PDF_NO_WORDS, NATIVE_PDF_UNREADABLE or NATIVE_PDF_NO_READER says why it did not work.",
      "NativeTaskPdfResponse", true, "NativeTaskPdfRequest")), { "422": "NATIVE_PDF_NO_WORDS or NATIVE_PDF_UNREADABLE. NATIVE_PDF_NO_READER is a 409." }) },
    [`${prefix}/files`]: { get: { ...operation("List the names of the files in the folder of this workspace, newest first, at most 5,000. Leaves out files that can hold keys or passwords. FILES_UNREADABLE if the search failed, COPY_GONE if the copy is not there any more.",
      "NativeTaskFilesResponse", false, undefined, "200", [agentParameter,
        { name: "copy", in: "query", required: false, schema: string, description: "The copy of the folder that the chat works in. Without it the names are those of the folder itself." }]), security: [{ sessionCookie: [] }] } },
    "/api/v1/triggers/{workflowId}": { post: {
      summary: "Signal one approved Studio workflow",
      description: "Owner-enabled preview. Send no body, query, browser credentials or other authorization. A dedicated event lease can admit one occurrence of its exact signed task. Repeat delivery returns the same ID while the permission is current.",
      tags: ["Studio", "Native Tasks"], security: [{ workflowLease: [] }],
      parameters: [{ name: "workflowId", in: "path", required: true, schema: agent }],
      responses: {
        "202": json("Admission only. Inspect the signed result separately.", envelope(object({ taskId: digest }))),
        "400": { description: "Unexpected query or request body." }, "401": { description: "Missing event permission." },
        "403": { description: "Permission, workflow, budget or schedule did not allow admission." },
        "405": { description: "Only POST is available." }, "429": { description: "Too many requests." }
      }
    } },
    [`${prefix}/{taskId}/timeline`]: { get: operation("Read the latest 256 authenticated task milestones and check for interrupted effects",
      "NativeTaskTimelineResponse", false, undefined, "200", [taskParameter, agentParameter,
        { name: "answer", in: "query", required: false, schema: digest, description: "The eventHash of a turn/end with thinking. The answer then has thoughts." }]) },
    [`${prefix}/{taskId}/memory`]: { get: operation("Read what fills the memory of the AI in this chat, or the words of one short form",
      "NativeTaskMemoryResponse", false, undefined, "200", [taskParameter, agentParameter,
        { name: "short", in: "query", required: false, schema: { type: "string", pattern: "^[a-zA-Z0-9_-]{8,128}$" },
          description: "The summaryEventId of a short form, from memory.shortened of the chat. The answer then holds its words, which the AI wrote." }]) },
    [`${prefix}/{taskId}/live`]: { get: liveWords() },
    [`${prefix}/{taskId}/helpers`]: { get: operation("List the helpers of the last answer of a chat, with what each one does now", "ChatHelpersResponse", false, undefined, "200", [taskParameter, agentParameter]) },
    [`${prefix}/{taskId}/helpers/{helperId}`]: { get: operation("Read the steps of one helper of this chat", "ChatHelperStepsResponse", false, undefined, "200", [taskParameter, helperParameter, agentParameter]) },
    [`${prefix}/{taskId}/helpers/{helperId}/stop`]: { post: operation("Stop one helper of the running answer. The answer goes on. NATIVE_HELPER_FINISHED if it is not at work any more", "ChatHelperStopResponse", true, "NativeTaskControl", "200", [taskParameter, helperParameter, agentParameter]) },
    [`${prefix}/{taskId}/background`]: { get: operation("List the commands of a chat that run on in the background, with the end of what each one printed. For a chat that rests: what became of them, until its next message", "ChatBackgroundResponse", false, undefined, "200", [taskParameter, agentParameter]) },
    [`${prefix}/{taskId}/background/stop`]: { post: operation("Stop one command in the background. The chat and its answer go on. NATIVE_COMMAND_FINISHED if it does not run any more", "ChatBackgroundResponse", true, "ChatBackgroundStop", "200", [taskParameter, agentParameter]) },
    [`${prefix}/options`]: { get: operation("Inspect native task setup without executing a model or tool", "NativeTaskOptionsResponse", false, undefined, "200", [agentParameter]) },
    [prefix]: {
      get: operation("List native tasks owned by the caller and selected agent", "NativeTaskListResponse", false, undefined, "200", [agentParameter,
        { name: "includeArchived", in: "query", required: false, schema: { type: "boolean", default: false },
          description: "Set to true to include archived closed tasks and stopped approved examples without an attached session, which keep their request identities and cannot resume, and chats that go on in a new one. Use only the literal true or false." },
        { name: "everyAgent", in: "query", required: false, schema: { type: "string", enum: ["true"] },
          description: "The caller's chats with every agent. Each one opens under its own agentId." }]),
      post: operation("Admit a bounded native AMC task using an owner-scoped request ID", "NativeTaskResponse", true, "NativeTaskStart", "202")
    },
    [`${prefix}/{taskId}`]: { get: operation("Read committed native updates and actual task state", "NativeTaskPollResponse", false, undefined, "200", [
      taskParameter, agentParameter, { name: "cursor", in: "query", required: false, schema: { ...integer, maximum: 999999999999999 },
        description: "Legacy exclusive projected-update cursor. Do not combine with pageCursor or limit. Retention may truncate this legacy view." },
      { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 256, default: 64 },
        description: "Negotiate verified native history pages on this route. Bounds delivered source rows, not total verification work." },
      { name: "pageCursor", in: "query", required: false, schema: { type: "string", minLength: 1, maxLength: 2048 },
        description: "Opaque verified-store position bound to session, agent and authenticated owner. nextCursor continues the fixed snapshot; resumeCursor follows after delivered rows. Omit for the first page. Cursor forgery, a chain gap or tampering fails the whole page. No control or tool is replayed." },
      { name: "before", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 999999999999999 },
        description: "Return the newest parts that stand before this position of the usual reading. truncated says that older parts remain. Do not combine with the other three." }
    ]) },
    [`${prefix}/{taskId}/turn`]: { post: operation("Send the next message of a chat, with the revision you have read and a new request ID. A chat that is not running starts again first.", "NativeTaskResponse", true, "NativeTaskTurn", "202", [taskParameter, agentParameter]) },
    [`${prefix}/{taskId}/title`]: { post: operation("Give a chat a name, or its first words back", "NativeTaskResponse", true, "NativeTaskTitle", "200", [taskParameter, agentParameter]) },
    [`${prefix}/{taskId}/shorten`]: { post: operation("Put a short form in the place of the older part of the AI's memory. message is the number of the last message, whose finished answer is the short form. The person's own words stay, and the record keeps everything.", "NativeTaskResponse", true, "NativeTaskShorten", "200", [taskParameter, agentParameter]) },
    [`${prefix}/{taskId}/go-past`]: { post: operation("Let a chat go on that stopped at a price or a number of tokens (stop.holds). more adds stop.more to the limit, none takes it away. Send the next message after it.", "NativeTaskResponse", true, "NativeTaskGoPast", "200", [taskParameter, agentParameter]) },
    [`${prefix}/{taskId}/steer`]: { post: operation("Steer an owned running turn at its next safe point and return the disposition", "NativeTaskSteerResponse", true, "NativeTaskSteer", "200", [taskParameter, agentParameter]) },
    [`${prefix}/{taskId}/fork`]: { post: operation("Start a new chat that comes from this one, empty, with the words so far or with all of it. Its signed record names this one (P2-13). Copying words to another AI company, taking the tools of today or replacing the chat requires a direct local session.", "NativeTaskResponse", true, "NativeTaskFork", "202", [taskParameter, agentParameter]) }
  };
  for (const [action, summary] of [
    ["cancel", "Request cancellation of this task revision. Cancelling a pending local example before session attachment prevents it from starting."],
    ["release", "Release the native writer or end a temporary permission left by an interrupted start"],
    ["resume", "Resume an owned signed session without replaying a pending prompt"],
    ["verify", "Close an active idle writer and verify native evidence; a sealed session cannot resume"],
    ["archive", "Studio-only housekeeping, not an execution verb: archive an owned closed task after authenticating its sealed history; retain evidence and request identities"]
  ]) {
    paths[`${prefix}/{taskId}/${action}`] = { post: operation(summary!, "NativeTaskResponse", true, action === "release" ? "NativeTaskRelease" : action === "resume" ? "NativeTaskResume" : "NativeTaskControl",
      action === "cancel" ? "202" : "200", [taskParameter, agentParameter]) };
  }
  return { ...paths, ...programEndpoints() };
}

export function nativeTaskSchemas(): Record<string, unknown> {
  return {
    NativeTaskDraftResponse: envelope(object({ revision, firstQuestion: string, lastAnswer: string, answerSha256: digest,
      folder: { ...object({ label: string, toolsDigest: digest }), type: ["object", "null"] },
      skills: { type: "array", items: object({ name: string, digest, review: { ...bool, const: true } }, ["name", "digest"]) }
    })),
    NativeTaskOutputResponse: envelope(object({ text: string, bytes: { type: "integer", minimum: 0, maximum: 1_048_576 } })),
    NativeTaskFilesResponse: envelope(object({ files: { type: "array", maxItems: 5_000, items: string }, more: bool })),
    NativeTaskNextResponse: envelope({ ...object({ provider, model: string, name: string, online: bool, sentence: string,
      takesOver: { ...integer, minimum: 1, description: "The number of the message that this AI may answer without a question, because the person allowed it in the setting ai.fallback." } }), type: ["object", "null"] }),
    NativeTaskError: { type: "object", required: ["error"], properties: {
      ok: { type: "boolean", const: false }, error: string, code: string
    } },
    NativeTaskStart: { ...object({ clientRequestId: uuid, agentId: agent, provider, model: { ...string, minLength: 1, maxLength: 200 },
      tools, toolsDigest: digest, toolNames, validation: ref("NativeTaskValidationSelection"),
      mcp: { type: "array", minItems: 1, maxItems: 16, uniqueItems: true, items: mcp, description: "Tool programs (MCP servers) for this chat, by name, such as user:notes. Only for the owner at this computer, with workspace tools and without detached. Each one needs a review in this folder. AMC writes name, fingerprint and tools of each into the signed record of the chat." },
      detached: { type: "boolean", const: true, description: "Preview. A local owner can queue one text prompt on an enabled, confined SQLite Studio. After a committed prompt, automatic recovery can only summarize with tools disabled." },
      acceptanceChecks: { ...ref("NativeTaskValidationSelection"), description: "For detached work with workspace tools. Choose these signed checks or validation, never both." },
      way, wayBefore, folderCopy, smallChanges: { type: "boolean", const: true, description: "Let small changes to files run without a question in this chat from the first message on. Only for a signed-in person who may say yes to such a change alone, once an owner allowed it for the folder (scope.smallChanges). It ends with the chat, with a stop, when the signed rules change, and after 8 hours." },
      prompt, input: ref("NativeTaskStructuredInput"), maxSteps: { type: "integer", minimum: 1, maximum: MOST_STEPS, description: `The most steps for one answer. Without a chosen limit, a chat on the page gets ${USUAL_STEPS} steps and other tasks get ${CAREFUL_STEPS}.` },
      maxTokens: { type: "integer", minimum: 1, maximum: CHAT_MAX_TOKENS, description: "The most tokens the model may write in one answer. Without it AMC chooses a limit that fits the model." },
      settings: { ...chatSettings, description: "Choices for this chat by the name of the setting, from GET /settings/chat. They win over the ones the person keeps." },
      fast: { type: "boolean", const: true, description: "The faster way of this AI for this one chat, at a higher price. GET /settings/chat says whether the AI has it and what it costs. Not with the web and not for detached work." },
      setup: { ...object({ name: { ...string, minLength: 1, maxLength: 200 }, fingerprint: digest }), description: "Start with this signed set-up from GET /setups. Its values count, and the others of this request can only be stricter." }
    }, ["clientRequestId", "agentId", "provider", "tools"]), oneOf: [{ required: ["prompt"], not: { required: ["input"] } }, { required: ["input"], not: { required: ["prompt"] } }],
      anyOf: [{ properties: { tools: { enum: ["none", "workspace"] } } }, {
        properties: { tools: { const: "web" }, provider: { enum: ["anthropic", "openai-responses"] } }, required: ["model"],
        not: { anyOf: ["toolsDigest", "toolNames", "folderCopy", "mcp", "validation", "acceptanceChecks", "detached"].map(key => ({ required: [key] })) }
      }],
      description: "Supply exactly one of prompt or ordered input. Only workspace tools take the reviewed toolsDigest. Web allows hosted search only for signed-in people using a key. Real providers require an explicit model and an operator credential. Retry the identical request ID and body, including original attachment bytes, order and format; a conflicting reuse is refused. No input is automatically replayed." },
    NativeTaskTurn: { ...object({ clientRequestId: uuid, expectedRevision: revision, prompt, way, wayBefore,
      byItself: { const: true, description: "Nobody pressed for this message now. It waited until the AI was free, or it is one that the open page sends for the person. The chat says so. A chat that its person paused refuses it with NATIVE_CHAT_PAUSED." },
      input: ref("NativeTaskStructuredInput") }, ["clientRequestId", "expectedRevision"]),
      oneOf: [{ required: ["prompt"], not: { required: ["input"] } }, { required: ["input"], not: { required: ["prompt"] } }] },
    NativeTaskStructuredInput: { ...object({ format: { type: "string", enum: ["amc-image-input@2", "amc-audio-input@1"] },
      parts: { type: "array", minItems: 1, maxItems: 256, items: { oneOf: [
        object({ type: { type: "string", const: "text" }, text: { type: "string", maxLength: CHAT_MAX_TEXT_BYTES } }),
        object({ type: { type: "string", const: "image" }, mimeType: { type: "string", enum: ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"] }, data: { type: "string", minLength: 1, maxLength: Math.ceil(MAX_NATIVE_PDF_BYTES / 3) * 4, contentEncoding: "base64" } }),
        object({ type: { type: "string", const: "audio" }, mimeType: { type: "string", const: "audio/wav" }, data: { type: "string", minLength: 1, maxLength: Math.ceil(MAX_NATIVE_AUDIO_BYTES / 3) * 4, contentEncoding: "base64" } })
      ] } } }),
      description: "Exact ordered text/original canonical-base64 parts; empty and adjacent text are preserved. At most twenty images and PDFs, 7 MB together, each image 5 MB, and eight audio parts. A PDF goes as a part of type image with the MIME application/pdf, to Claude, Gemini and OpenAI Responses only. Text of all parts together 256 KB, serialized parts 12580864 bytes and complete ACP frame 12582912 bytes. Image format requires an image and forbids audio; audio format requires audio and literal gemini-audio. Gemini refuses GIF. No URLs, filenames, paths, annotations, transcoding or client commitments. Native header checks and runtime negotiation still apply; no remote model support is claimed." },
    NativeTaskControl: object({ expectedRevision: revision }),
    NativeTaskGoPast: object({ expectedRevision: revision, how: { type: "string", enum: ["more", "none"] } }),
    NativeTaskShorten: object({ expectedRevision: revision, message: { type: "integer", minimum: 1, maximum: 1_000_000, description: "The number of the last message of the chat, the one that asked for the short form." } }),
    NativeTaskRelease: { ...object({ expectedRevision: revision,
      intent: { type: "string", enum: ["end-permission", "rest"], description: "end-permission: refuse if the task gained a session or no permission awaits retirement. rest: the caller makes room by itself, so this is no pause of the person." } }, ["expectedRevision"]),
      description: "Without an intent the person pauses the chat. The task then has pausedByPerson, and refuses what comes with byItself, until the person sends a message or resumes it." },
    NativeTaskResume: { ...object({ expectedRevision: revision,
      byItself: { const: true, description: "Nobody pressed for it. A chat that its person paused refuses it with NATIVE_CHAT_PAUSED." } }, ["expectedRevision"]),
      description: "Without byItself it also ends the pause of the person, when the chat runs again." },
    NativeTaskSteer: { ...object({ expectedRevision: revision, text: words(16_384, "A short word into the running answer") }),
      description: "Text only, up to four submissions per turn. The current task revision identifies the turn and steering does not advance it." },
    NativeTaskTitle: { ...object({ title: { type: "string", description: "One line of at most 80 visible characters (grapheme clusters), without direction controls. An empty text brings back the first words of the chat." } }),
      description: "The name is no message: revision and updatedAt stay. A closed or archived chat can get one too." },
    NativeTaskSteerResponse: envelope({ oneOf: [
      object({ status: { type: "string", const: "consumed" }, turn: { ...integer, minimum: 1 }, requestEventId: string }),
      object({ status: { type: "string", enum: ["not-consumed", "refused"] }, turn: { type: ["integer", "null"], minimum: 1 }, reason: string }),
      { ...object({ status: { type: "string", const: "pending" }, turn: { type: ["integer", "null"], enum: [null] }, reason: string }),
        description: "Sent, and not read by the agent within Studio's 10 s answer window (it is on a tool call or an approval wait). The session record shows when it is read." }
    ] }),
    NativeTaskFork: { ...object({ clientRequestId: uuid, expectedRevision: revision,
      words: { type: "boolean", const: true, description: "Copy the messages of the person and the finished answers into the new chat, as text that any AI can read. A copied part with a tool, a picture, a sound or a file is refused." },
      upTo: { ...integer, maximum: 1_000_000, description: "The number of the last message to copy, as in the message field of an event. Without it all messages are copied; 0 copies none." },
      provider: { ...provider, description: "The AI company that goes on. Without it, it is the one of the old chat." },
      model: { ...string, minLength: 1, maxLength: 200, description: "Needed with another provider, except stub." },
      maxTokens: { type: "integer", minimum: 1, maximum: CHAT_MAX_TOKENS },
      settings: { ...chatSettings, description: "Choices that change with the new chat. The others stay as they are in the old one." },
      replaces: { type: "boolean", const: true, description: "The new chat takes the place of the old one, which ends, names the new one in continuedBy and leaves the list." },
      tools: { type: "string", enum: ["none", "web"], description: "Switches the web on or off in the new chat. A chat that works in a folder refuses it." },
      takeOver: { type: "boolean", const: true, description: "Nobody pressed a button: the next AI answers because the person allowed it in the setting ai.fallback. AMC checks that again and refuses with NATIVE_FORK_TAKE_OVER. A chat that its person paused refuses it as it refuses byItself." },
      byItself: { type: "boolean", const: true, description: "The copy is for a message that nobody pressed for. A chat that its person paused refuses it with NATIVE_CHAT_PAUSED." },
      whole: { type: "boolean", const: true, description: "Copy the whole conversation with its steps, for the same AI or another one. Of a very long result the copy has the short form that the AI saw. When AMC cannot copy the steps, the questions and the finished answers go along, and the steps stay in the old chat." },
      stepsStay: { type: "boolean", const: true, description: "With words: copy the words of a chat that holds steps or pictures too. Those stay in the old chat. The text of an attached file is a part of the words." },
      again: { type: "boolean", const: true, description: "With words: the next message is the question after upTo once more, for example for another AI. The copy keeps the name of the old chat. Without it that message names the copy." },
      newTools: { type: "boolean", const: true, description: "With whole: the copy begins under the signed list of tools of today, with the tools of the old chat that are still in it. Its record names the old list too." },
      asked: { type: "boolean", const: true, description: "With whole and newTools: the last answer of the old chat asked for commands or for a web page while they were closed in the folder, and the signed list has them now. The copy gets them too." }
    }, ["clientRequestId", "expectedRevision"]),
      anyOf: [{ required: ["words"] }, { required: ["whole"] }, { not: { anyOf: ["upTo", "provider", "model", "maxTokens", "settings", "tools", "takeOver", "replaces", "newTools", "asked", "stepsStay", "again"].map(key => ({ required: [key] })) } }],
      description: "A new owner-scoped request ID for the child task, and the parent's current revision. The other fields need words: true, or whole: true for replaces, newTools, provider, model, maxTokens and settings. Without tools the child keeps the parent's tools, and always its pinned tools digest, checks and step limit, with its own lease. Without words it also keeps the provider and model. Without words and whole it starts with no inherited model context. A parent that does not verify is refused with code NATIVE_FORK_<reason>." },
    ExecutionStatus: { ...object({ sessionId: string, receiptStates: strings, recheckFailures: strings,
      phases: object(Object.fromEntries(["admission", "model-completion", "side-effect-completion", "evidence-verification"].map(phase =>
        [phase, { type: "string", enum: ["pending", "succeeded", "failed", "refused", "unknown"] }]))) }),
      description: "The four execution phases (P2-13, docs/sdk/EXECUTION_API.md). Each has one source and none implies another: a finished turn whose evidence nobody verified reads model-completion succeeded, evidence-verification pending." },
    NativeTaskQueue: object({ state: { type: "string", enum: STUDIO_QUEUE_STATES }, attempt: { ...integer, maximum: 3 },
      teardown: { type: ["string", "null"], enum: ["sealed", "released", "not-started", "unconfirmed", null] },
      reason: nullableString, ts: integer, epoch: { type: ["integer", "null"], minimum: 0 }, eventId: string,
      plan: { const: true, description: "A signed plan of the person asked this at its time (docs/NATIVE_SCHEDULES.md)." },
      verdict: object({ role: { const: "verifier" }, scope: { const: "file-digests" }, claimed: bool, fingerprint: digest,
        status: { type: "string", enum: ["passed", "did-not-pass"] }, count: { type: "integer", minimum: 1, maximum: 8 } })
    }, undefined, ["verdict", "plan"]),
    NativeTask: object({ taskId: digest, sessionId: nullableString, agentId: agent, revision: integer,
      title: { ...string, description: "The name that the person gave, or the first words of the first message." },
      named: { const: true, description: "The person gave the title. Without this field the title holds words of the chat." },
      forkedFrom: { ...digest, description: "The chat that this one comes from." }, continuedBy: { ...digest, description: "The chat that goes on in place of this one. This one takes no more messages." },
      stepsStayed: { const: true, description: "Only the questions and the finished answers of the chat in forkedFrom went along. Its steps and pictures stayed there." },
      tookOver: { ...object({ provider, message: { ...integer, minimum: 1 } }), description: "This AI did not answer the message, so the AI of this chat answered it without a question. The person allowed that in the setting ai.fallback." },
      wentByItself: { type: "array", minItems: 1, items: { ...integer, minimum: 1 }, description: "The numbers of the messages that went out by themselves, as the page said when it sent them: nobody pressed for them then." },
      pausedByPerson: { const: true, description: "Its person paused this chat. It refuses what comes with byItself until they send a message or resume it. A chat that AMC let rest does not have this field." },
      queue: ref("NativeTaskQueue"),
      trial: object({ projectId: string, headSeq: integer, headDigest: digest, answersDigest: digest, contextDigest: digest,
        packDigest: { ...digest, type: ["string", "null"] }, reviewDigest: digest, connectionId: uuid,
        approvedPlan: object({ approvalRequestId: { type: "string", pattern: "^apprreq_[a-f0-9]{32}$" },
          entrySha256: digest, registrySha256: digest, planDigest: { type: "string", pattern: "^sha256:[a-f0-9]{64}$" },
          model: { type: "string", minLength: 1, maxLength: 200 }, aspireRevision: { type: "integer", minimum: 1 } }),
        checksDigest: digest, priceDigest: digest, practice: { type: "string", pattern: "^[a-f0-9]{24}$" }, repeatOf: digest,
        connection: { type: "string", enum: STUDIO_TRIAL_CONNECTIONS } }, undefined, ["connectionId", "checksDigest", "priceDigest", "practice", "repeatOf", "approvedPlan"]),
      clientRequestId: uuid, lastClientRequestId: uuid, provider: { type: "string", enum: STUDIO_TRIAL_PROVIDERS }, model: nullableString, tools,
      toolsDigest: { ...digest, type: ["string", "null"] }, toolNames, folderCopy,
      copyGone: { ...bool, const: true, description: "The copy that this chat worked in is gone. A person can still read the chat, but it does not go on." },
      mcp: { type: "array", maxItems: 16, description: "The tool programs the chat began with. out: it did not start, and the chat goes on without it.",
        items: object({ id: mcp, sha256: digest, must: bool, out: { type: "boolean", const: true }, tools: { type: "array", maxItems: 128, items: object({ name: string, as: string, kind: string }) } }, undefined, ["out"]) },
      completion: object({ status: { type: "string", enum: [...completionStatuses] },
        reason: { type: "string", enum: [...completionReasons] }, turn: { type: ["integer", "null"], minimum: 0 },
        check: { ...object({ status: { type: "string", enum: ["no-changes", "changed-and-checked-pass", "changed-and-checked-fail", "changed-unchecked"] }, reason: nullableString,
          testsChanged: { type: "boolean", const: true, description: "The answer changed files that the checks use." } }, undefined, ["testsChanged"]), description: "What the checks of the folder said after the last answer." } }, undefined, ["check"]),
      validationSelection: { oneOf: [{ type: "null" }, ref("NativeTaskValidationSelection")] }, validation: ref("NativeTaskValidationResult"),
      validationOutputs: { type: "array", maxItems: 8, items: ref("NativeTaskValidationOutput") },
      plans: { type: "array", maxItems: 2, items: ref("NativeTaskPlan") }, way, wayBefore,
      handed: { ...object({ turn: integer, kind: { type: "string", enum: ["plan", "question"] }, text: string, sha256: digest,
        questions: { type: "array", maxItems: 4, description: "The questions of the AI, as plain text. The reply of the person is the next message.",
          items: object({ question: string, choices: { type: ["array", "null"], items: string }, allowOther: { type: "boolean" }, multiSelect: { type: "boolean" },
            command: { ...string, description: "The AI needs this command, and commands were off in the folder. question says why." },
            page: { ...string, description: "The AI needs this web page, and its site was closed in the folder. question says why." },
            folder: { ...string, description: "The AI needs to read in this folder outside this one, which was closed. question says why." } }, ["question", "choices", "allowOther", "multiSelect"]) },
        unconfirmed: { type: "boolean", const: true, description: "The answer was asked to plan, and its record does not say that it only read." },
        answered: { type: "boolean", const: true, description: "A message came after it." } }, ["kind"]), description: "The plan or the questions that the last answer put in front of the person. In the list of chats it only has the kind." },
      kept: { ...object({ line: string, named: strings, outside: strings, before: strings, commands: integer }), description: "The files that the work after a plan changed: the ones that the plan names, the ones that it does not name, and the ones that were changed before there was a plan. It compares names and does not judge the work. Commands are only counted." },
      usage: { type: "object", description: "Bounded NativeRunUsage recorded-session aggregates with issueCount and optional apiCost for one complete request, without per-request reports or issue arrays. Missing usage stays unavailable; it is never filled from configured limits." },
      memory: { ...object({ used: { type: ["integer", "null"] }, size: { type: ["integer", "null"] },
        shortened: { type: "array", maxItems: 200, items: object({ at: integer, summaryEventId: string, message: { type: ["integer", "null"] } }) },
        placed: { type: ["integer", "null"], description: "The message whose short form a person put in the place of the older part, the last one." },
        answersLeftOut: answersLeftOutSchema,
        long: { type: "array", maxItems: 200, items: object({ message: integer, steps: integer }), description: "The steps of the answers that took more than eight." } }, undefined, ["answersLeftOut"]),
        description: "Tokens of the last request as the company counted them, tokens that the AI can hold, and where a short form took the place of an older part. Null where nobody said a number." },
      stop: { ...object({ condition: { type: "string", enum: ["max-turns", "max-tokens", "deadline", "max-cost-usd", "repeated-call", "malformed-responses", "denials", "month"] }, at: { type: "number" }, holds: { type: "boolean" }, more: { type: "number" }, unmeasured: { type: "boolean", const: true }, about: { type: "boolean", const: true }, fixed: { type: "boolean", const: true } }, undefined, ["more", "unmeasured", "about", "fixed"]),
        description: "The limit that the last answer reached. While holds is true, the chat takes no message before go-past." },
      near: { ...object({ what: { type: "string", enum: ["requests", "tokens", "dollars", "actions", "chat", "month"] }, percent: integer }), description: "After an answer: the limit of the day, the price of this chat, or the person's own limit for a month, that is nearly used up. From the percent that the person chose (limit.notice)." },
      cleanup: { type: "array", maxItems: 3, items: string, description: "What did not end cleanly when the program behind the chat was stopped, each in a sentence: the writer of its record, the program itself, or its temporary permission." },
      maxSteps: integer, maxTokens: integer, settings: { ...chatSettings, description: "The settings the chat started with. One that has its default is not here." },
      fast: { type: "boolean", const: true, description: "The chat asks for the faster way, at a higher price. The record of each answer says which speed ran." },
      setup: { ...string, description: "The name of the set-up the chat started with." },
      asking: { type: "string", enum: ["untrusted", "plan"], description: "The set-up asks before every step, or only reads and plans. Left out: the chat asks as usual." },
      state: { type: "string", enum: ["starting", "idle", "running", "cancel-requested", "releasing", "released", "failed", "verifying", "closed"] },
      pendingLeaseRetirement: { type: "boolean", const: true, description: "Release can end a provisional permission after an interrupted start without sending the prompt." },
      pendingExampleStart: { type: "boolean", const: true, description: "This approved example is pending with no model session attached." },
      createdAt: integer, updatedAt: integer, archived: bool, turnEndReason: nullableString, error: nullableString,
      verification: { type: "string", enum: ["not-verified", "workspace-key-consistency", "externally-anchored", "anchored-prefix", "failed"],
        description: "Evidence integrity result, separate from task success. anchored-prefix: anchored to the operator's monitor pin over a verified prefix (verificationScope names the unfinalized sessions); it is not a complete verification." },
      verificationReason: { type: "string", enum: ["MONITOR_PIN_REQUIRED"],
        description: "The only missing check at this head is admission of the recorder key. The evidence remains unverified." },
      verificationScope: { oneOf: [{ type: "null" }, ref("NativeTaskVerificationScope")] },
      approvals: { type: "array", items: ref("NativeTaskApproval") }, approvalError: nullableString,
      nextCursor: integer, firstCursor: integer, droppedEvents: integer, canResume: bool,
      failure: object({ code: { type: "string", enum: aiCodes }, returnsAt: integer }, ["code"]),
      waiting: { description: "Only while an answer is being written: since when AMC waits for the AI, or when it asks again.", oneOf: [object({ since: integer, thinks: { ...bool, const: true, description: "The AI may think before it answers." } }, ["since"]),
        object({ again: integer, reason: { type: "string", enum: [...WAITING_REASONS] }, words: { ...string, description: "Why AMC asks again, as a sentence for a person." }, attempt: integer, of: { type: ["integer", "null"] } })] },
      leftOut: { type: "integer", minimum: 1, description: "Messages omitted from the latest request to the small AI." },
      rulesOut: { ...bool, const: true, description: "The program of this chat started without signed instructions of its agent, because AMC could not use them." },
      hosts: { type: "array", items: string, description: "Every host that got a question of this chat, from its signed record." },
      resumeBlockedReason: nullableString, runtimeStopsAt: { type: ["integer", "null"] }, history: ref("NativeTaskHistory"),
      recovery: { oneOf: [{ type: "null" }, ref("NativeTaskRecovery")] },
      execution: { oneOf: [{ type: "null" }, ref("ExecutionStatus")] },
      delegation: { oneOf: [{ type: "null" }, ref("DelegationChain")] }
    }, undefined, ["cleanup", "settings", "setup", "fast", "asking", "failure", "waiting", "leftOut", "rulesOut", "hosts", "plans", "way", "wayBefore", "folderCopy", "copyGone", "handed", "kept", "usage", "memory", "trial", "toolNames", "mcp", "pendingExampleStart", "pendingLeaseRetirement", "queue", "completion", "verificationReason", "named", "forkedFrom", "continuedBy", "stepsStayed", "tookOver", "wentByItself", "pausedByPerson", "stop", "near"]),
    DelegationChain: { ...object({ chainDigest: digest, status: { type: "string", enum: ["verified", "refused", "unavailable"] }, reason: nullableString,
      links: { type: "array", items: object({ linkId: string, depth: integer, principal: string, delegate: string, scopes: strings, notAfter: integer }) } }),
      description: "The signed delegation chain the task runtime's v2 lease binds (P2-25, docs/AGENT_IDENTITY.md), from the human or declared service that authorized it to the runtime, re-verified on every read. Experimental." },
    NativeTaskVerificationScope: { ...object({ scope: { type: "string", enum: ["complete-ledger", "verified-prefix"] },
      unfinalizedSessions: { type: "array", items: string } }),
      description: "What an anchored verdict covers. verified-prefix (verification anchored-prefix): the task's session closed and sealed, every recorded row and every sealed session verified, while the listed unended, unsealed legacy sessions (a running gateway's) were named instead of failed; nothing is claimed about how they end." },
    NativeTaskRecovery: { ...object({ eligible: bool, state: { type: "string", enum: ["ready", "interrupted", "blocked"] }, message: string }),
      description: "Read-only native JSONL recovery eligibility, not a writer grant. Resume rechecks original history, identity, settings, accounting and actual abandoned ownership under the writer mutex. An interrupted turn is acknowledged without replaying its effects; submit a new explicit turn. Closed or archived sessions remain non-resumable." },
    NativeTaskHistory: { ...object({ status: { type: "string", enum: ["not-started", "authenticated", "unavailable", "not-read"], description: "not-read: a row of the list, whose record was not checked. Read the task to check it." },
      backend: { type: ["string", "null"], enum: ["sqlite", "jsonl", "postgres", null] },
      headEventHash: { ...digest, type: ["string", "null"] }, eventCount: integer, message: string,
      retryable: { ...bool, description: "The record changed during this read. Retry the read only." },
      tooLong: { ...bool, description: "The record is whole, and it is longer than AMC can open." },
      long: { ...bool, description: "The record has more than half of the length that AMC can open. Go on in a copy before it is full." } }, undefined, ["retryable", "tooLong", "long"]),
      description: "Actual selected-backend session metadata status; never a private payload access grant or JSONL writer-resume capability. When unavailable, withhold previous transcript/validation/verifier displays. eventCount zero then means unknown, not verified empty history." },
    NativeTaskApproval: object({ approvalRequestId: string, requestDigestSha256: digest, toolName: string,
      actionClass: string, riskTier: string, status: string, required: integer, received: integer, expiresTs: integer,
      rolesAllowed: { type: "array", items: string }, helper: { ...string, description: "The name of the helper that asks, when it is not the AI of the chat itself." } }, undefined, ["helper"]),
    NativeTaskValidationSelection: { ...object({ configSha256: digest, checkIds: { type: "array", minItems: 1, maxItems: 8, uniqueItems: true,
      items: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,64}$" } } }),
      description: "Creation-only selection from the operator's public check catalogue. The digest and ordered IDs stay pinned across follow-up and resume; no commands, paths or grants are accepted." },
    NativeTaskValidationResult: object({ status: { type: "string", enum: ["not-requested", "pending", "passed", "failed", "unavailable"] },
      turn: { type: ["integer", "null"], minimum: 0 }, configSha256: { ...digest, type: ["string", "null"] },
      checks: { type: "array", maxItems: 8, items: object({ id: string, title: string,
        status: { type: "string", enum: ["pending", "passed", "failed", "unavailable"] }, callId: nullableString,
        exitCode: { type: ["integer", "null"] }, timedOut: bool, reason: nullableString, outputEventId: nullableString }) } }),
    NativeTaskValidationConfiguration: object({ ready: bool, configSha256: { ...digest, type: ["string", "null"] },
      checks: { type: "array", maxItems: 8, items: object({ id: string, title: string, requiredTool: { type: "string", enum: ["fs.read", "bash"] } }) }, message: string }),
    NativeTaskValidationOutput: { ...object({ checkId: string, outputEventId: string, payloadSha256: digest,
      status: { type: "string", enum: ["available", "unavailable", "pruned"] }, text: nullableString,
      truncated: bool, redacted: bool, bytes: { type: ["integer", "null"], minimum: 0 } }),
      description: "Text from the exact authenticated check-result payload after its complete bytes match payloadSha256. The display is redacted and capped at 16 KiB; payloadSha256 describes the original bytes, not transformed display text. Reads over 2 MiB are withheld." },
    NativeTaskPlan: { ...object({ kind: { type: "string", enum: ["todo", "plan"] }, revision: { type: "integer", minimum: 1 },
      recordSha256: digest, text: string, evidence: { type: "string", const: "committed" }, scope: { type: "string", const: "current-record" } }),
      description: "Latest authenticated list state for the current turn, separate from durable transcript replay and approval authority. Model-written text must be HTML-escaped." },
    NativeTaskPage: { ...object({ format: { type: "string", const: "amc-session-event-page-v1" }, sessionId: string, agentId: agent,
      committed: { type: "boolean", const: true }, backend: { type: "string", enum: ["sqlite", "jsonl", "postgres"] },
      headEventHash: digest, headSeq: integer, storeHeadEventHash: digest, firstSeq: integer, nextSeq: integer,
      nextCursor: { ...nullableString, minLength: 1, maxLength: 2048 }, resumeCursor: { ...string, minLength: 1, maxLength: 2048 }, sealed: bool,
      verification: { type: "object" }, state: { type: "object" } }),
      description: "Shared verified-session snapshot metadata. Sequences are zero-based raw session rows, including rows without visible updates. nextSeq is exclusive. nextCursor null means this snapshot is exhausted. The complete success response, including current task state and page, is bounded to 2 MiB; oversized state refuses with 409 instead of truncating fields. The same-store page state carries validation, recorded usage, approvals, ending and unknown tool outcomes. Verification reads the complete selected store before slicing; it does not grant payload access or a writer." },
    NativeTaskWeb: object({
      company: { type: "string", enum: ["Anthropic", "OpenAI"] }, searches: { ...integer, maximum: 3 }, estimated: bool,
      searchCostUsd: { type: "number", minimum: 0 }, status: { type: "string", enum: ["searched", "unused", "failed", "partial"] },
      notice: { ...string, maxLength: 300 }, label: { ...string, maxLength: 100 }, more: integer, listSha256: digest,
      pages: { type: "array", maxItems: 40, items: object({
        title: { ...string, maxLength: 200 }, url: { ...string, maxLength: 2000, format: "uri" }, cited: bool,
        citations: { type: "array", maxItems: 256, description: "Zero-based assistant text block and Unicode code point offsets, end exclusive.",
          items: object({ block: integer, start: integer, end: integer }) }
      }) }
    }),
    NativeTaskEvent: object({ cursor: { ...integer, description: "Raw source sequence in page mode; legacy projected-update position otherwise. Read page.nextSeq to advance over source rows without visible updates." }, kind: { type: "string", enum: ["user", "assistant", "tool", "tool-update", "plan"] },
      web: ref("NativeTaskWeb"), text: string, recordId: string,
      provider: { ...string, description: "Who wrote this answer. In a copied chat it is the AI that wrote it, not the AI of the copy." }, model: string,
      answered: { type: ["string", "null"], description: "The model that the provider says it answered with. Null: it gave no name." },
      at: { ...integer, description: "When this answer was written." }, toolCallId: string, status: string, evidence: { type: "string", const: "committed" },
      file: { ...string, description: "The file that this step names, as a path from the workspace." },
      readFolder,
      refused: { ...object({ by: { type: "string", enum: ["person", "nobody", "rule"] }, words: string, again: string }, ["by"]), description: "On the result of a step that AMC did not let run: a person said no, with the words when there are some, nobody answered, or a rule stopped it. again: the message that asks the AI to send the step once more; it is no yes." },
      allowed: { ...object({ by: string, since: integer }, ["by", "since"]), description: "On the result of a step that ran without a question: who said yes for the whole chat, and when." },
      ended: { ...ENDED, description: "On the result of a command that ended with another number than 0, when AMC knows what that means: words for a person. fine: the command did what it can do here, for example a search that found nothing. The status stays failed." },
      message: { ...integer, minimum: 1, description: "The number of the person's message that begins here. The fork route takes it as upTo." },
      skill: { ...object({ name: string, alone: { type: "boolean", const: true } }, ["name"]), description: "The skill that the person started with this message. alone: only its name was typed, and text is its description." },
      attachment: object({ type: { type: "string", enum: ["image", "audio"] }, mimeType: string, byteLength: integer, sha256: digest })
    }, ["cursor", "kind", "text", "evidence"]),
    NativeTaskInputCapabilities: { ...object({ formats: { type: "array", items: { type: "string", enum: ["text", "amc-image-input@2", "amc-audio-input@1"] } },
      imageMimeTypes: strings, audioMimeTypes: strings, maxParts: integer, maxImages: integer, maxAudios: integer,
      maxTextBytes: integer, maxFileBytes: integer, maxAudioFileBytes: integer, maxImagesBytes: integer, maxSerializedPartsBytes: integer, maxPromptFrameBytes: integer, modelSupport: { type: "string", const: "not-probed" } }),
      description: "Native input bindings and local admission bounds, not live model qualification. Dispatch separately requires the running client's exact input contract." },
    NativeTaskToolScope: object({ ready: bool, digest: { ...digest, type: ["string", "null"] }, approvalRequired: { type: "boolean", const: true },
      tools: { type: "array", items: object({ name: string, actionClass: string, paths: strings, deniedPaths: strings, hosts: strings, binaries: strings,
        nativeSandbox: { oneOf: [{ type: "null" }, object({ kind: { type: "string", enum: ["linux-bwrap", "os-native"] }, writableDirectories: strings,
          egress: object({ allowHosts: strings }), readDeny: strings, hiddenNames: strings, maxProcesses: integer }, ["kind", "writableDirectories"])] },
        folders: { ...strings, description: "Only for folder_read: the folders outside this one that are open for this agent." }
      }, ["name", "actionClass", "paths", "deniedPaths", "hosts", "binaries", "nativeSandbox"]) }, message: string, ways: { type: "array", items: way, description: "The ways that a message in a chat with this folder and agent may have." },
      questions: { type: "boolean", const: true, description: "In a new chat of the console with this folder the AI may ask the person questions." },
      smallChanges: { type: "boolean", const: true, description: "This person can let small changes run without a question before the AI asks." }, noSmallChanges: { ...string, description: "Why not, when they cannot." },
      chatTools: { ...strings, description: "Every tool that a new chat of the console has with this folder. A chat with fewer tools names the ones that it keeps as toolNames." },
      planned: { ...object({ tools: strings, message: string }), description: "The tools that the finished Setup of this agent names. A chat with this agent gets no other tool." } }, undefined, ["ways", "questions", "chatTools", "smallChanges", "noSmallChanges", "planned"]),
    NativeTaskOptions: object({ schemaVersion: { type: "string", const: "2026-09-08" }, agentId: agent, demo: bool,
      providers: { type: "array", items: object({ id: provider, local: bool, refused: { const: "rules" }, addressChange: string,
        olderOnly: { ...strings, description: "The models whose signed price names only the older of OpenAI's two ways. A new chat with one of them takes openai and not openai-responses." },
        web: object({ available: bool, message: string, cost: string, most: { ...integer, description: "The most searches for one answer that an owner allows here." }, closed: { ...integer, description: "How many sites an owner closed for every search." }, service: { ...bool, description: "The search service of the workspace finds the pages. Start such a chat with tools \"workspace\", the digest of the scope and toolNames [\"web_search\"]." } }, ["available", "message"]),
        plan: { type: "boolean", const: true }, tools: { type: "boolean", const: false },
        models: { type: "array", items: object({ id: string, name: string }) }, model: { type: "string", enum: ["fixed", "required"] }, credential: { oneOf: [
        { type: "null" }, object({ ref: string, configured: bool, source: { type: ["string", "null"], enum: ["env", "file", null] },
          problem: { ...string, description: "Why this agent cannot use the key that an owner gave it alone." } }, ["ref", "configured", "source"])
      ] }, input: ref("NativeTaskInputCapabilities"),
        address: { ...string, description: "The host that an owner of this workspace named for this AI. Absent: the usual one." },
        costs: { type: "object", additionalProperties: true, description: "What AMC's own dated price list says about the AIs of this company, by model. Absent: AMC knows none." },
        ends: { type: "object", additionalProperties: { oneOf: [string, { ...bool, const: true }] }, description: "The AIs of this company that it switches off, by model: the day, or true without a day. Absent: AMC knows none." } }, ["id", "local", "model", "credential"]) }, scope: ref("NativeTaskToolScope"), validation: ref("NativeTaskValidationConfiguration"),
      limits: object(Object.fromEntries(["maxActive", "maxMessages", "maxSteps", "steps", "maxTokens", "turnTimeoutMs", "idleTimeoutMs", "lifetimeMs", "maxEvents", "maxEventBytes", "maxPromptBytes"].map(key => [key, integer]))),
      boundary: string, nativeCsrfToken: nullableString, executionBlocked: bool, shell: ref("NativeTaskShell"), detachedAvailable: bool,
      earlier: { ...string, description: "What the AI may do under the earlier rules when an owner can review working rules." },
      earlierPaths: { ...bool, const: true, description: "Reviewing the working rules offers a new list of file paths." },
      stricter: { ...string, description: "What the AI may do with files where the signed rules are strict on purpose. AMC offers no review there." },
      start: { ...object({ ais: { type: "array", items: object({ provider: string, model: string, called: string }, ["provider", "model"]) }, work: object(Object.fromEntries(WORK_KINDS.map(kind => [kind, object({ provider: string, model: string })])), []),
        damaged: { type: "boolean", const: true } }, ["ais"]), description: "The AIs of this person, the first one to answer first, with the names the person gave them, and the AI for each kind of work." },
      pages: { ...object({ available: bool, message: string, askOwner: { type: "boolean", const: true } }, ["available", "message"]), description: "Whether AMC may open pages that people paste. askOwner: only the yes of an owner is missing." },
      pdfWords: { ...bool, description: "Whether a program of this computer can read the words of a PDF for an AI that takes no PDF." },
      proxy: { ...object({ through: nullableString, words: string }), description: "How questions leave this computer when its environment names a proxy or a certificate." }
    }, undefined, ["detachedAvailable", "start", "proxy", "pages", "pdfWords", "earlier", "earlierPaths", "stricter"]),
    NativeTaskPageRequest: object({ address: string, agentId: agent, most: { ...integer, description: "The most bytes of words to return, 1000 to 64000." } }, ["address"]),
    NativeTaskPageResponse: envelope(object({ address: string, host: string, title: string, text: string, cut: bool, hidden: { ...integer, description: "How many keys or passwords AMC took out." } })),
    NativeTaskPdfRequest: object({ data: { ...string, description: "The bytes of the PDF in base64." }, agentId: agent, pictures: { type: "boolean", const: true, description: "The AI sees pictures: the pages of a PDF without words may come back as pictures." } }, ["data"]),
    NativeTaskPdfResponse: envelope(object({ pages: integer, read: { ...integer, description: "How many of the pages AMC read." }, text: string,
      pictures: { type: "array", maxItems: 20, items: string, description: "The first pages as JPEG in base64, only for a PDF without words." } }, ["pages", "read"])),
    NativeTaskShell: { ...object({ offered: bool, decision: { type: "string", enum: ["confined", "unconfined-opt-in", "refused"] },
      enforcement: { type: "string", enum: ["enforced", "none"] }, boundary: { type: ["string", "null"], enum: ["linux-bwrap", "macos-seatbelt", null] },
      reason: nullableString, optInSource: { type: ["string", "null"], enum: ["cli-flag", "sdk-option", null] } }),
      description: "Whether native tasks are offered bash. Show reason as a banner: the refusal, or the warning for an UNCONFINED macOS shell enabled by the operator's environment when Studio started." },
    NativeTaskResponse: envelope(ref("NativeTask")),
    NativeTaskMemoryResponse: envelope(object({ parts: { ...object({ told: integer, mine: integer, answers: integer, tools: integer, pictures: integer }),
      description: "Sizes in bytes of text, for shares and not for tokens. A picture counts as a fixed size." }, words: string,
      littleRoom: { ...string, description: "Advice when a local AI reports too little room for a chat." } }, [])),
    NativeTaskTimelineResponse: envelope(object({ taskId: string, eventCount: integer, headEventHash: nullableString, truncated: bool,
      review: { type: "string", enum: ["not-started", "check-effects", "none-flagged"] },
      cost: { ...object({ usd: { type: ["number", "null"], minimum: 0 }, estimate: bool, unpriced: integer }),
        description: "The cost of all requests of this chat with a known price. estimate: at least one price comes from a price list. unpriced: requests without a known price, which are not in usd." },
      events: { type: "array", maxItems: 256, items: object({ index: integer, type: string, ts: integer, eventHash: digest,
        cost: { ...object({ usd: { type: "number", minimum: 0 }, estimate: bool }), description: "At a turn/end when each request of that answer has a known price." },
        thinking: { ...bool, const: true, description: "At a turn/end when the record holds what the AI was thinking before that answer." },
        thought: { ...integer, description: "With thinking: milliseconds from each request in which the AI was thinking to its first word or its first step, added up. Left out when the record does not tell." } }, undefined, ["cost", "thinking", "thought"]) },
      thoughts: { ...object({ text: string, cut: bool, gone: bool }), description: "Only with answer. Secrets are hidden. cut: longer than 256 KB. gone: a part is not kept any more." } }, undefined, ["cost", "thoughts"])),
    NativeTaskOptionsResponse: envelope(ref("NativeTaskOptions")),
    ChatHelper: { ...object({ id: string, name: string, task: string, state: { type: "string", enum: ["working", "done", "stopped", "failed"] }, note: string, startedAt: integer,
      endedAt: { type: ["integer", "null"], minimum: 0 }, lastStep: { oneOf: [object({ text: string, status: string, ended: ENDED, readFolder }, ["text", "status"]), { type: "null" }] }, tokens: { type: ["integer", "null"], minimum: 0 },
      thinks: { type: "string", description: "How hard it thinks, in the words of the setting. Left out when the AI decides." }, unchecked: string },
      ["id", "name", "task", "state", "startedAt", "endedAt", "lastStep", "tokens"]), description: "Name and task are words of an AI. unchecked: AMC could not check the record of this helper, so nothing from it is shown." },
    ChatBackgroundStop: object({ command: { type: "string", maxLength: 256, description: "The id from the list." } }),
    ChatBackgroundResponse: envelope(object({ commands: { type: "array", items: object({ id: string, command: string, state: { type: "string", enum: ["asks", "runs", "ended"] }, startedAt: integer,
      endedAt: { type: ["integer", "null"], minimum: 0 }, ended: { type: ["string", "null"], enum: ["done", "failed", "stopped", null] }, output: { ...string, description: "The end of what it printed, with keys hidden." }, cut: bool }) },
      gaveWay: { type: "array", items: string, description: "Only for a chat that AMC ended because another one needed the place: the commands that ran until then." } }, ["commands"])),
    ChatHelpersResponse: envelope(object({ helpers: { type: "array", items: ref("ChatHelper") } })),
    ChatHelperStepsResponse: envelope(object({ helper: ref("ChatHelper"), events: { type: "array", maxItems: 512, items: ref("NativeTaskEvent") } })),
    ChatHelperStopResponse: envelope(object({ status: { type: "string", const: "stopped" } })),
    NativeTaskListResponse: envelope(object({ tasks: { type: "array", items: ref("NativeTask") } })),
    NativeTaskPollResponse: envelope(object({ task: ref("NativeTask"), events: { type: "array", maxItems: MOST_EVENTS, items: ref("NativeTaskEvent") }, truncated: bool,
      page: ref("NativeTaskPage") }, ["task", "events", "truncated"]))
  };
}

function programEndpoints(): Record<string,Record<string,OpenApiOperation>> {
  const root = "/api/v1/program-chats", chat = root+"/{taskId}", helper = root+"/helpers/{id}";
  const helperParameter = {name:"id",in:"path",required:true,schema:string};
  const owner = {security:[{sessionCookie:[]}],"x-amc-roles":["OWNER","OPERATOR"],tags:["Studio","Chat"]};
  const oneOf = (...values:string[]) => ({type:"string",enum:values});
  const signIn = oneOf("unknown","in","out"), payment = oneOf("unknown","plan","key");
  const state = oneOf("running","ready","stopped","closed");
  const summary = {taskId:digest,helperId:string,revision,state,updatedAt:integer};
  const accepted = {taskId:digest,revision,state:oneOf("running")};
  const status = {signIn,payment,next:oneOf("open-program","browser","ready","unknown")};
  const decision = {reviewId:uuid,digest};
  const control = {expectedRevision:revision};
  const question = {clientRequestId:uuid,prompt};
  const words = object({group:string,scope:string,payer:string,warning:string,history:string,answer:string,signIn:string});
  const helperRow = object({id:string,name:string,company:string,path:nullableString,version:nullableString,digest:nullableString,
    enabled:bool,reason:nullableString,signIn,payment});
  function describe(summary:string,data:Record<string,unknown>,parameters:Record<string,unknown>[]=[],input?:Record<string,unknown>,code="200"):OpenApiOperation {
    const errors = Object.fromEntries(["400","401","403","404","409","413","429","503"].map(n=>
      [n,json("Check the request, account, reviewed program and saved chat before continuing.",ref("NativeTaskError"))]));
    return {summary,...owner,parameters:[...parameters,...(input ? mutationHeaders.map(h=>({...h,required:true})) : [])],
      description:"Direct local accounts only. With multiple active accounts only an owner may use a helper. A review lasts five minutes and covers one action. No automatic retry.",
      ...(input ? {requestBody:{required:true,content:{"application/json":{schema:object(input)}}}} : {}),
      responses:{...errors,[code]:json("Personal helper chat. No caching.",envelope(object(data)))}};
  }
  const stream = describe("Follow a recorded helper answer",{},[taskParameter]);
  const paths:Record<string,Record<string,OpenApiOperation>> = {
    [root+"/helpers"]:{get:describe("Check installed programs without starting them",{words,helpers:{type:"array",items:helperRow}})},
    [helper+"/review"]:{post:describe("Review this copy of the program",{...decision,expiresTs:integer},[helperParameter],{digest})},
    [helper+"/status"]:{post:describe("Ask the reviewed program for its sign-in method",status,[helperParameter],decision)},
    [helper+"/login"]:{post:describe("Start sign-in in the reviewed program",status,[helperParameter],decision)},
    [root]:{get:describe("List your helper chats",{tasks:{type:"array",items:object(summary)}}),
      post:describe("Ask the reviewed program a question",accepted,[],{...decision,...question,helperId:string},"202")},
    [chat]:{get:describe("Read the signed exchange",{task:object({...summary,version:string}),nextCursor:integer,
      events:{type:"array",items:object({cursor:integer,turn:revision,kind:oneOf("question","answer","refusal","failure"),text:string,recordId:string})}},
      [taskParameter,{name:"cursor",in:"query",schema:integer}])},
    [chat+"/live"]:{get:{...stream,responses:{...stream.responses,"200":{description:"Words after recording, then end. Read history again on end or idle.",
      content:{"text/event-stream":{schema:string}}}}}},
    [chat+"/turn"]:{post:describe("Ask another question",accepted,[taskParameter],{...question,...control},"202")}
  };
  for (const [verb,result] of [["stop","stopped"],["resume","ready"],["close","closed"]] as const)
    paths[chat+"/"+verb] = {post:describe(verb === "resume" ? "Resume after review without sending a question" : verb === "stop" ? "Stop this answer" : "Close and seal this chat",
      {taskId:digest,revision,state:oneOf(result)},[taskParameter],verb === "resume" ? {...control,...decision} : control)};
  return paths;
}
