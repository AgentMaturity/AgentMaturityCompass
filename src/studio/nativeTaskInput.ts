import { deviceQuestionProblem } from "../llm/request/onDeviceChatEncoder.js";
import { z } from "zod";
import { chatWaySchema } from "./chatWay.js";
import { toolNamesSchema } from "../agent/nativeToolSelection.js";
import { chatMcpNames } from "../mcp/chatMcpRecord.js";
import { MAX_CHAT_LINE_BYTES } from "../wire/ndjsonFraming.js";
import { materializeAcpImages } from "../acp/acpPromptInput.js";
import { advertisesNativeAudio, materializeAcpAudio } from "../acp/acpAudioInput.js";
import { MAX_NATIVE_IMAGE_BYTES, MAX_NATIVE_IMAGES, MAX_NATIVE_PDF_BYTES, NativeImageInputError, PDF_MEDIA_TYPE } from "../attachments/nativeImageInput.js";
import { encodeNativeOrderedInput, materializeNativeInputParts, snapshotNativeInputParts, NATIVE_ORDERED_INPUT_FORMAT,
  type NativeInputPart, type QueuedNativeInputPart } from "../attachments/nativeOrderedInput.js";
import { encodeNativeAudioInput, materializeNativeAudioParts, snapshotNativeAudioParts, MAX_NATIVE_AUDIO_BYTES, NativeAudioInputError, NATIVE_AUDIO_INPUT_FORMAT,
  type NativeAudioPart, type QueuedNativeAudioPart } from "../attachments/nativeAudioInput.js";
import type { AMCNativeSession, AMCNativeTurn } from "../sdk/nativeAgentClient.js";
import { folderCopyName, setupPin } from "./nativeTaskDescriptors.js";
import { nativeTaskValidationSelectionSchema } from "./nativeTaskValidation.js";
import { isPersonOnlyProvider, NATIVE_TASK_MAX_MESSAGES, STUDIO_TRIAL_PROVIDERS, NativeTaskServiceError, type NativeTaskInputCapabilities, type NativeTaskPrompt, type NativeTaskProvider,
  type NativeTaskStartRequest, type NativeTaskTurn } from "./nativeTaskTypes.js";

import { CHAT_MAX_TOKENS } from "../llm/chatOutputLimit.js";
import { openaiCompatibleRouteFor } from "../llm/providers/openaiCompatibleRoutes.js";
import { MOST_STEPS } from "../agent/answerSteps.js";
import { chosenForChat } from "../settings/settingTypes.js";
import { forkWordsSchema } from "../session/forkWords.js";
import { CHAT_MAX_TEXT_BYTES, chatText as text, NATIVE_TASK_MAX_TEXT_BYTES } from "../utils/nativeTaskText.js";
export { CHAT_MAX_TEXT_BYTES, NATIVE_TASK_MAX_TEXT_BYTES };
// Reserve more than the worst escaped 200-character descriptor session ID plus RPC metadata.
export const NATIVE_TASK_MAX_PARTS_BYTES = MAX_CHAT_LINE_BYTES - 2048;
/** All pictures and PDFs of one message. It is one piece in the store, a piece may have 10,485,760 bytes, and a picture grows by a third as text. */
const MAX_CHAT_PICTURES_BYTES = 7 * 1024 * 1024;
const fileText = (most: number) => z.string().min(1).max(Math.ceil(most / 3) * 4);
const megabytes = (bytes: number): string => `${Math.ceil(bytes / 1024 / 1024 * 10) / 10} MB`;
const kilobytes = (bytes: number): string => `${Math.ceil(bytes / 1024)} KB`;
/** Refuses words above their size, and says both sizes. `wordsRefusal` finds the sentence again. */
function wordsFit(bytes: number, most: number, rest: string, context: z.RefinementCtx): void {
  if (bytes > most) context.addIssue({ code: "custom", params: { tooLarge: true },
    message: `This message has ${kilobytes(bytes)} of words. Up to ${kilobytes(most)} fit${rest}. Send the rest in a second message.` });
}
/** The sentence for a message with too many words, or null when a request was refused for something else. */
export function wordsRefusal(error: z.ZodError): NativeTaskServiceError | null {
  const issue = error.issues.find(item => item.code === "custom" && item.params?.tooLarge === true);
  return issue ? new NativeTaskServiceError("INPUT_TOO_LARGE", 413, issue.message) : null;
}
const image = z.object({ type: z.literal("image"), mimeType: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp", PDF_MEDIA_TYPE]),
  data: fileText(MAX_NATIVE_PDF_BYTES) }).strict();
const audio = z.object({ type: z.literal("audio"), mimeType: z.literal("audio/wav"),
  data: fileText(MAX_NATIVE_AUDIO_BYTES) }).strict();
export const nativeTaskStructuredInputSchema = z.object({
  format: z.enum([NATIVE_ORDERED_INPUT_FORMAT, NATIVE_AUDIO_INPUT_FORMAT]),
  parts: z.array(z.discriminatedUnion("type", [z.object({ type: z.literal("text"), text }).strict(), image, audio])).min(1).max(256)
}).strict().superRefine((value, context) => {
  const images = value.parts.filter(part => part.type === "image").length;
  const audios = value.parts.filter(part => part.type === "audio").length;
  if (images > MAX_NATIVE_IMAGES) context.addIssue({ code: "custom", params: { tooLarge: true }, message: "Twenty pictures and PDFs are the most for one message." });
  const pictures = value.parts.reduce((sum, part) => sum + (part.type === "image" ? Buffer.byteLength(part.data, "base64") : 0), 0);
  if (pictures > MAX_CHAT_PICTURES_BYTES) context.addIssue({ code: "custom", params: { tooLarge: true },
    message: `${value.parts.some(part => part.type === "image" && part.mimeType === PDF_MEDIA_TYPE) ? "These files" : "These pictures"} have ${megabytes(pictures)} together. 7 MB fit into one message. Send the others in a second one.` });
  if (audios > 8 || (value.format === NATIVE_ORDERED_INPUT_FORMAT ? !images || audios > 0 : !audios))
    context.addIssue({ code: "custom", message: "Choose the exact image-bearing or audio-bearing input format, with at most eight sound files." });
  wordsFit(value.parts.reduce((sum, part) => sum + (part.type === "text" ? Buffer.byteLength(part.text, "utf8") : 0), 0), CHAT_MAX_TEXT_BYTES, "", context);
});
const payload = { prompt: text.refine(value => value.trim().length > 0, "Enter a task.")
  .superRefine((value, context) => wordsFit(Buffer.byteLength(value, "utf8"), CHAT_MAX_TEXT_BYTES, "", context)).optional(),
  input: nativeTaskStructuredInputSchema.optional() };
function exactlyOne(value: { prompt?: string; input?: unknown }, context: z.RefinementCtx): void {
  if ((value.prompt !== undefined) === (value.input !== undefined))
    context.addIssue({ code: "custom", message: "Supply exactly one of prompt or input; text is never prepended to an ordered sequence." });
}
const providerName = z.enum(STUDIO_TRIAL_PROVIDERS), modelName = z.string().min(1).max(200).refine(value => !/[\x00-\x1f\x7f]/.test(value));
const answerTokens = z.number().int().min(1).max(CHAT_MAX_TOKENS);
export const nativeTaskStartSchema = z.object({ clientRequestId: z.string().uuid(),
  agentId: z.string().min(1).max(128).regex(/^[a-z0-9][a-z0-9_-]*$/),
  provider: providerName, model: modelName.optional(),
  tools: z.enum(["none", "workspace", "web"]), toolsDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  toolNames: toolNamesSchema.optional(), mcp: chatMcpNames.optional(),
  validation: nativeTaskValidationSelectionSchema.optional(), acceptanceChecks: nativeTaskValidationSelectionSchema.optional(),
  detached: z.literal(true).optional(), way: chatWaySchema.optional(), wayBefore: z.literal("ask-all").optional(), smallChanges: z.literal(true).optional(), folderCopy: folderCopyName.optional(), ...payload,
  maxSteps: z.number().int().min(1).max(MOST_STEPS).optional(), maxTokens: answerTokens.optional(), settings: chosenForChat.optional(), fast: z.literal(true).optional(), setup: setupPin.optional()
}).strict().superRefine((value, context) => {
  exactlyOne(value, context);
  if (value.fast && (value.tools === "web" || value.detached)) context.addIssue({ code: "custom", message: "Only a chat without the web can use the faster way." });
  if (value.tools === "web" && value.detached) context.addIssue({ code: "custom", message: "Only a chat can use the web." });
  if ((value.tools === "workspace") !== (value.toolsDigest !== undefined))
    context.addIssue({ code: "custom", message: "Workspace tools require the displayed scope digest; no-tools tasks must omit it." });
  if (value.smallChanges && (value.tools !== "workspace" || value.detached || value.way)) context.addIssue({ code: "custom", message: "Small changes run without a question only in a chat with a folder that works as usual." });
  if (value.toolNames && (value.tools !== "workspace" || value.detached))
    context.addIssue({ code: "custom", message: "Choose individual tools only for an interactive workspace task." });
  if ((value.validation || value.acceptanceChecks) && value.tools !== "workspace") context.addIssue({ code: "custom", message: "Public checks require signed workspace tools." });
  if (value.acceptanceChecks && (!value.detached || value.validation)) context.addIssue({ code: "custom", message: "Choose one signed set of checks for a detached task." });
  if (value.detached && (value.input || isPersonOnlyProvider(value.provider))) context.addIssue({ code: "custom", message: "Detached tasks require text and an operator connection." });
  if (value.detached) wordsFit(Buffer.byteLength(value.prompt ?? "", "utf8"), NATIVE_TASK_MAX_TEXT_BYTES, " when a chat goes on after you leave", context);
}).transform(({ acceptanceChecks, ...value }) => ({ ...value, ...(acceptanceChecks ? { validation: acceptanceChecks } : {}) }) as NativeTaskStartRequest);
/** Messages are counted from 1, so this is also the number of the last one a caller has seen (`expectedRevision`). */
export const messageNumber = z.number().int().min(1).max(NATIVE_TASK_MAX_MESSAGES);
/** `whole` copies all of the chat with its steps, `newTools` lets the copy begin under today's signed list of tools, with those of its own that are still in it.
 * `asked`: the old chat asked for commands or a web page while they were closed, and somebody opened them, so the copy gets them.
 * `stepsStay` copies the words of a chat that holds steps or files too, without those.
 * Without `words` or `whole` the new chat only names the old one. The other fields say what to copy, and who goes on.
 * `byItself`: the copy is for a message that nobody pressed for. */
export const nativeTaskForkSchema = z.object({ clientRequestId: z.string().uuid(), expectedRevision: messageNumber, words: z.literal(true).optional(),
  upTo: forkWordsSchema.shape.upTo, provider: providerName.optional(), model: modelName.optional(), maxTokens: answerTokens.optional(), settings: chosenForChat.optional(),
  tools: z.enum(["none", "web"]).optional(), takeOver: z.literal(true).optional(), byItself: z.literal(true).optional(),
  replaces: z.literal(true).optional(), whole: z.literal(true).optional(), newTools: z.literal(true).optional(), asked: z.literal(true).optional(), stepsStay: z.literal(true).optional() })
  .strict().refine(({ clientRequestId: _id, expectedRevision: _revision, byItself: _byItself, words, whole, newTools, asked, replaces, provider, model, maxTokens, settings, ...part }) => {
    if (asked && !(whole && newTools)) return false;
    if (words) return !whole && !newTools;
    const next = provider !== undefined || model !== undefined || maxTokens !== undefined || settings !== undefined; // another AI, or other choices
    return Object.keys(part).length === 0 && (whole ? !(newTools && next) : !newTools && !replaces && !next);
  }, "The other fields need words: true or whole: true.");
export const nativeTaskTurnSchema = z.object({ clientRequestId: z.string().uuid(),
  expectedRevision: messageNumber, way: chatWaySchema.optional(), wayBefore: z.literal("ask-all").optional(), byItself: z.literal(true).optional(), ...payload
}).strict().superRefine(exactlyOne).transform(value => value as NativeTaskTurn);

/** Any request to the chats, and the ones that carry a message with its pictures. */
export const NATIVE_REQUEST_BYTES = 1024 * 1024, NATIVE_MESSAGE_BYTES = MAX_CHAT_LINE_BYTES;

/** Inspect data descriptors before a schema can invoke caller accessors or erase unknown authority fields. */
export function assertNativeTaskData(value: unknown, maxBytes = NATIVE_REQUEST_BYTES): void {
  let nodes = 0, bytes = 0;
  const refuse = (): never => { throw new NativeTaskServiceError("INPUT_INVALID", 400, "Native requests require bounded plain data, without accessors, sparse arrays or hidden fields."); };
  const visit = (item: unknown, depth: number): void => {
    if (++nodes > 4096 || depth > 8) refuse();
    if (typeof item === "string") { bytes += Buffer.byteLength(item, "utf8"); if (bytes > maxBytes) refuse(); return; }
    if (item === null || item === undefined || typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item))) return;
    if (typeof item !== "object") return refuse();
    const array = Array.isArray(item), prototype = Object.getPrototypeOf(item);
    if (array ? prototype !== Array.prototype || item.length > 256 : prototype !== Object.prototype && prototype !== null) refuse();
    const keys = Reflect.ownKeys(item);
    if (array && keys.length !== item.length + 1) refuse();
    for (const key of keys) {
      if (typeof key !== "string" || ["__proto__", "constructor", "prototype"].includes(key)) refuse();
      if (array && key === "length") continue;
      if (array && (!/^(0|[1-9][0-9]*)$/.test(key as string) || Number(key) >= item.length)) refuse();
      const property = Object.getOwnPropertyDescriptor(item, key)!;
      if (!("value" in property) || !property.enumerable) refuse();
      visit(property.value, depth + 1);
    }
  };
  visit(value, 0);
}

export function nativeTaskInputCapabilities(provider: NativeTaskProvider): NativeTaskInputCapabilities {
  // The companies with the Chat dialect name PNG and JPEG alike, so the page turns the other kinds into JPEG for them.
  const alike = openaiCompatibleRouteFor(provider) !== null, audio = provider === "gemini-audio";
  const images = alike || ["openai", "openai-responses", "chatgpt", "anthropic", "gemini", "gemini-audio", "ollama", "deepseek"].includes(provider);
  // Claude, Gemini and OpenAI's newer interface read a PDF. AMC sends it as it is, and never reads one itself.
  const pdf = ["openai-responses", "anthropic", "gemini", "gemini-audio"].includes(provider) ? [PDF_MEDIA_TYPE] : [];
  return { formats: ["text", ...(images ? [NATIVE_ORDERED_INPUT_FORMAT] as const : []), ...(audio ? [NATIVE_AUDIO_INPUT_FORMAT] as const : [])],
    imageMimeTypes: !images ? [] : alike ? ["image/png", "image/jpeg"] : provider === "gemini" || provider === "ollama" || audio ? ["image/png", "image/jpeg", "image/webp", ...pdf] : ["image/png", "image/jpeg", "image/gif", "image/webp", ...pdf],
    audioMimeTypes: audio ? ["audio/wav"] : [], maxParts: 256, maxImages: images ? MAX_NATIVE_IMAGES : 0, maxAudios: audio ? 8 : 0,
    maxTextBytes: CHAT_MAX_TEXT_BYTES, maxFileBytes: MAX_NATIVE_IMAGE_BYTES, maxAudioFileBytes: MAX_NATIVE_AUDIO_BYTES, maxImagesBytes: MAX_CHAT_PICTURES_BYTES, maxSerializedPartsBytes: NATIVE_TASK_MAX_PARTS_BYTES,
    maxPromptFrameBytes: MAX_CHAT_LINE_BYTES, modelSupport: "not-probed" };
}
export type PreparedNativeTaskInput =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "image"; readonly parts: readonly QueuedNativeInputPart[] }
  | { readonly kind: "audio"; readonly parts: readonly QueuedNativeAudioPart[] };

const inputBytes = (input: PreparedNativeTaskInput): number =>
  Buffer.byteLength(input.kind === "text" ? input.text : input.kind === "image" ? encodeNativeOrderedInput(input.parts) : encodeNativeAudioInput(input.parts), "utf8");
export function assertQueuedInputWithinCap(input: PreparedNativeTaskInput, cap: number): void {
  const bytes = inputBytes(input);
  if (bytes > cap) throw new NativeTaskServiceError("INPUT_TOO_LARGE", 413, `The task input is ${bytes} bytes once queued, above the ${cap}-byte limit for one queued input (the smaller of the ${NATIVE_TASK_MAX_PARTS_BYTES}-byte prompt frame bound and retention.maxBlobBytes in .amc/ops-policy.yaml). Nothing was admitted. Attach smaller media or split the input across turns; an operator can raise the policy limit by editing retention.maxBlobBytes in .amc/ops-policy.yaml and re-signing it with amc ops sign.`);
}

/** Synchronous pre-admission snapshot. Never persist the browser's bytes in the task descriptor. */
export function prepareNativeTaskInput(request: NativeTaskPrompt, provider: NativeTaskProvider): PreparedNativeTaskInput {
  assertNativeTaskData(request, NATIVE_MESSAGE_BYTES);
  if (request.input === undefined) {
    const prompt = payload.prompt.safeParse(request.prompt);
    if (!prompt.success || prompt.data === undefined) throw (prompt.error && wordsRefusal(prompt.error)) ?? new NativeTaskServiceError("PROMPT_INVALID", 400, "Write something first. A message may not have control characters.");
    const problem = provider === "ondevice" ? deviceQuestionProblem(prompt.data) : null;
    if (problem) throw new NativeTaskServiceError("PROMPT_INVALID", 400, problem);
    return Object.freeze({ kind: "text", text: prompt.data });
  }
  if (request.prompt !== undefined) throw new NativeTaskServiceError("INPUT_INVALID", 400, "Prompt and ordered input are mutually exclusive.");
  const parsed = nativeTaskStructuredInputSchema.safeParse(request.input);
  if (!parsed.success) throw wordsRefusal(parsed.error) ?? new NativeTaskServiceError("INPUT_INVALID", 400, "Invalid ordered native task input.");
  const input = parsed.data, supported = nativeTaskInputCapabilities(provider);
  const pdf = input.parts.some(part => part.type === "image" && part.mimeType === PDF_MEDIA_TYPE);
  if (pdf && !supported.imageMimeTypes.includes(PDF_MEDIA_TYPE))
    throw new NativeTaskServiceError("INPUT_UNSUPPORTED", 400, "This AI gets no PDF from AMC. Start a new chat with Claude, Gemini or OpenAI Responses for it.");
  if (pdf && input.format === NATIVE_AUDIO_INPUT_FORMAT) throw new NativeTaskServiceError("INPUT_UNSUPPORTED", 400, "A PDF and a sound do not fit into one message. Send them one after the other.");
  if (!supported.formats.includes(input.format) || input.parts.some(part => part.type === "image" && !supported.imageMimeTypes.includes(part.mimeType)))
    throw new NativeTaskServiceError("INPUT_UNSUPPORTED", 400, "The pinned provider does not support this original input format or MIME. No conversion or fallback was used.");
  // Include JSON escaping, base64 and a worst-case RPC envelope BEFORE any signed admission or child startup.
  const params = { sessionId: "\u0000".repeat(200), prompt: input.parts,
    _meta: { "dev.agentmaturity.amc": { inputFormat: input.format } } };
  if (Buffer.byteLength(JSON.stringify(input.parts), "utf8") > NATIVE_TASK_MAX_PARTS_BYTES
    || Buffer.byteLength(JSON.stringify({ jsonrpc: "2.0", id: Number.MAX_SAFE_INTEGER, method: "session/prompt", params }), "utf8") > MAX_CHAT_LINE_BYTES)
    throw new NativeTaskServiceError("INPUT_TOO_LARGE", 413, "Original input exceeds the Studio ACP frame bound, including base64 and metadata. No partial input was admitted.");
  try {
    const images = materializeAcpImages(input.parts.filter(part => part.type === "image"));
    let imageIndex = 0, audioIndex = 0;
    if (input.format === NATIVE_ORDERED_INPUT_FORMAT) {
      const parts: NativeInputPart[] = input.parts.map(part => {
        if (part.type === "text") return { type: "text", text: part.text };
        if (part.type === "image") return { type: "image", image: images[imageIndex++]! };
        throw new NativeImageInputError("Audio is not an ordered image part.");
      });
      return Object.freeze({ kind: "image", parts: snapshotNativeInputParts(parts) });
    }
    const parts: NativeAudioPart[] = input.parts.map(part => part.type === "text" ? { type: "text", text: part.text }
      : part.type === "image" ? { type: "image", image: images[imageIndex++]! }
        : { type: "audio", audio: materializeAcpAudio(part, audioIndex++) });
    return Object.freeze({ kind: "audio", parts: snapshotNativeAudioParts(parts) });
  } catch (error) {
    if (error instanceof NativeImageInputError && error.message.startsWith("This file is not a PDF")) throw new NativeTaskServiceError("INPUT_INVALID", 400, error.message);
    if (error instanceof NativeAudioInputError || error instanceof NativeImageInputError)
      throw new NativeTaskServiceError("INPUT_INVALID", 400, "Original attachment bytes, canonical base64, MIME, headers or native admission policy were refused. No attachment was converted or discarded.");
    throw error;
  }
}

/** Discovery is not negotiation: require the running native client's exact version before dispatch. */
export function assertNativeTaskInputCapability(capabilities: Readonly<Record<string, unknown>>, input: PreparedNativeTaskInput): void {
  if (input.kind === "text") return;
  const prompt = capabilities.promptCapabilities as { image?: unknown } | undefined;
  const meta = capabilities._meta as Record<string, unknown> | undefined;
  const extension = meta?.["dev.agentmaturity.amc"] as { orderedImageInput?: unknown } | undefined;
  const supported = input.kind === "audio" ? advertisesNativeAudio(capabilities)
    : prompt?.image === true && extension?.orderedImageInput === NATIVE_ORDERED_INPUT_FORMAT;
  if (!supported || (input.parts.some(part => part.type === "image") && prompt?.image !== true))
    throw new NativeTaskServiceError("INPUT_NOT_NEGOTIATED", 409, "The native runtime did not negotiate the exact requested input contract. No fallback or prompt was submitted.");
}

export function dispatchNativeTaskInput(session: Pick<AMCNativeSession, "prompt" | "promptParts" | "promptAudioParts">,
  input: PreparedNativeTaskInput): AMCNativeTurn {
  return input.kind === "text" ? session.prompt(input.text)
    : input.kind === "image" ? session.promptParts(materializeNativeInputParts(input.parts))
      : session.promptAudioParts(materializeNativeAudioParts(input.parts));
}
