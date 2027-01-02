/** Adapter contracts, not a claim that an arbitrary endpoint/model supports them. */
import { LLM_FAILURE_CODE, LlmError } from "../llmFailure.js";
import type { EncodableRequest } from "../request/requestSpec.js";
import { OLLAMA_CALL_KEY_PREFIX } from "../providers/ollamaToolIdentity.js";

export const CAPABILITY_NAMES = [
  "text-input", "text-output", "image-input", "image-output", "audio-input", "audio-output", "video-input",
  "thinking-output", "thinking-replay", "tool-calls", "tool-replay", "tool-result-error-flag", "tool-result-error-text",
  "usage", "cache-read-usage", "cache-write-usage", "prompt-cache-control"
] as const;
export type ProviderCapability = typeof CAPABILITY_NAMES[number];
export type CapabilitySupport = "supported" | "unsupported" | "unknown";
export interface ProviderCapabilities {
  readonly schemaVersion: 1;
  readonly protocol: string;
  readonly features: Readonly<Record<ProviderCapability, CapabilitySupport>>;
  readonly usage: "reported-required" | "synthetic-demonstration";
  readonly cache: "automatic" | "explicit-breakpoints" | "none";
  /** Only full-text-replay-with-tools requires currently offered functions. */
  readonly thinking: "unsupported" | "output-text-only-no-replay" | "full-text-replay-with-tools" | "signed-parts-replay" | "full-text-replay";
  readonly toolReplay: "provider-call-id-and-text-result" | "provenance-keyed-function-response" | "native-call-key-and-ordered-results";
  readonly toolErrorRepresentation: "wire-error-flag" | "amc-text-envelope-v1" | "wire-error-object" | "unsupported";
  readonly modelSupport: "not-probed";
}
function contract(protocol: string, supported: readonly ProviderCapability[], details: Pick<ProviderCapabilities, "usage" | "cache" | "thinking" | "toolErrorRepresentation">): ProviderCapabilities {
  const features = Object.fromEntries(CAPABILITY_NAMES.map(name => [name, supported.includes(name) ? "supported" : "unsupported"])) as Record<ProviderCapability, CapabilitySupport>;
  return Object.freeze({ schemaVersion: 1, protocol, features: Object.freeze(features), ...details,
    toolReplay: "provider-call-id-and-text-result", modelSupport: "not-probed" });
}
/**
 * A contract whose features are UNKNOWN unless proven: for bytes or servers AMC did not write (pi-ai, the OpenAI-compatible
 * family). Unknown is refused at prepare when required, never assumed supported.
 */
export function provenContract(protocol: string, proven: Partial<Record<ProviderCapability, CapabilitySupport>>,
  details: Pick<ProviderCapabilities, "usage" | "cache" | "thinking" | "toolErrorRepresentation">): ProviderCapabilities {
  const features = Object.fromEntries(CAPABILITY_NAMES.map(name => [name, proven[name] ?? "unknown"])) as Record<ProviderCapability, CapabilitySupport>;
  return Object.freeze({ schemaVersion: 1, protocol, features: Object.freeze(features), ...details,
    toolReplay: "provider-call-id-and-text-result", modelSupport: "not-probed" });
}
const BASE: readonly ProviderCapability[] = ["text-input", "text-output", "tool-calls", "tool-replay", "usage"];
/** Historical openai-chat@2/@3 admission must not inherit new modalities. */
export const OPENAI_CHAT_TEXT_CAPABILITIES = contract("openai-chat-completions", [...BASE, "tool-result-error-text", "cache-read-usage"],
  { usage: "reported-required", cache: "automatic", thinking: "unsupported", toolErrorRepresentation: "amc-text-envelope-v1" });
export const OPENAI_CHAT_CAPABILITIES: ProviderCapabilities = contract("openai-chat-completions", [...BASE, "image-input", "thinking-output", "tool-result-error-text", "cache-read-usage"],
  { usage: "reported-required", cache: "automatic", thinking: "output-text-only-no-replay", toolErrorRepresentation: "amc-text-envelope-v1" });
/**
 * SH-PROVIDERS-01: a third-party server speaking the Chat Completions dialect. Only what the shared decoder proves on
 * any such server is supported. A picture goes as an `image_url` part with its bytes, the form that Groq, Mistral, OpenRouter,
 * Together, Fireworks, vLLM and llama.cpp document (read 2026-12-25); a model that sees no pictures answers with an error.
 * The cache counters stay unknown until a route-specific test proves them;
 * thinking is recorded and never sent back; audio, image output, video input, prompt-cache control and the tool-result
 * error flag are unsupported (the shared decoder refuses or never emits them).
 */
export const OPENAI_COMPATIBLE_CAPABILITIES = provenContract("openai-chat-completions",
  { "text-input": "supported", "text-output": "supported", "image-input": "supported", "tool-calls": "supported", "tool-replay": "supported", usage: "supported",
    "tool-result-error-text": "supported", "tool-result-error-flag": "unsupported", "thinking-output": "supported", "thinking-replay": "unsupported",
    "audio-input": "unsupported", "audio-output": "unsupported", "image-output": "unsupported", "video-input": "unsupported", "prompt-cache-control": "unsupported" },
  { usage: "reported-required", cache: "none", thinking: "output-text-only-no-replay", toolErrorRepresentation: "amc-text-envelope-v1" });
/** HP-53: anthropic-messages@6 sends back a current-turn thinking block with its recorded signature (signed parts only). */
export const ANTHROPIC_CAPABILITIES = contract("anthropic-messages", [...BASE, "image-input", "thinking-output", "thinking-replay", "tool-result-error-flag", "cache-read-usage", "cache-write-usage", "prompt-cache-control"],
  { usage: "reported-required", cache: "explicit-breakpoints", thinking: "signed-parts-replay", toolErrorRepresentation: "wire-error-flag" });
export const CODEX_TRIAL_CAPABILITIES = contract("codex-exec-json", ["text-input", "text-output", "usage", "cache-read-usage"],
  { usage: "reported-required", cache: "automatic", thinking: "unsupported", toolErrorRepresentation: "unsupported" });
export const CHATGPT_CHAT_CAPABILITIES: ProviderCapabilities = contract("openai-responses",
  ["text-input", "image-input", "text-output", "thinking-output", "usage", "cache-read-usage", "cache-write-usage"],
  { usage: "reported-required", cache: "automatic", thinking: "output-text-only-no-replay", toolErrorRepresentation: "unsupported" });
export const CHATGPT_TRIAL_CAPABILITIES = contract("openai-responses", ["text-input", "text-output", "usage", "cache-read-usage"],
  { usage: "reported-required", cache: "automatic", thinking: "unsupported", toolErrorRepresentation: "unsupported" });
/** Historical openai-responses@1/@2 admission must not inherit new modalities. */
export const OPENAI_RESPONSES_TEXT_CAPABILITIES = contract("openai-responses", [...BASE, "tool-result-error-text", "cache-read-usage", "cache-write-usage"],
  { usage: "reported-required", cache: "automatic", thinking: "unsupported", toolErrorRepresentation: "amc-text-envelope-v1" });
export const OPENAI_RESPONSES_CAPABILITIES = contract("openai-responses", [...BASE, "image-input", "tool-result-error-text", "cache-read-usage", "cache-write-usage"],
  { usage: "reported-required", cache: "automatic", thinking: "unsupported", toolErrorRepresentation: "amc-text-envelope-v1" });
export const OPENAI_RESPONSES_REASONING_CAPABILITIES: ProviderCapabilities = contract("openai-responses",
  [...BASE, "image-input", "thinking-output", "thinking-replay", "tool-result-error-text", "cache-read-usage", "cache-write-usage"],
  { usage: "reported-required", cache: "automatic", thinking: "signed-parts-replay", toolErrorRepresentation: "amc-text-envelope-v1" });
export const DEEPSEEK_CAPABILITIES = contract("deepseek-chat-completions", [...BASE, "image-input", "thinking-output", "thinking-replay", "tool-result-error-text", "cache-read-usage"],
  { usage: "reported-required", cache: "automatic", thinking: "full-text-replay-with-tools", toolErrorRepresentation: "amc-text-envelope-v1" });
export const GEMINI_CAPABILITIES: ProviderCapabilities = Object.freeze({
  ...contract("gemini-generate-content", [...BASE, "image-input", "thinking-output", "thinking-replay", "tool-result-error-text", "cache-read-usage"],
    { usage: "reported-required", cache: "automatic", thinking: "signed-parts-replay", toolErrorRepresentation: "wire-error-object" }),
  toolReplay: "provenance-keyed-function-response"
});
export const STUB_CAPABILITIES = contract("amc-stub-echo", [...BASE, "tool-result-error-flag"],
  { usage: "synthetic-demonstration", cache: "none", thinking: "unsupported", toolErrorRepresentation: "wire-error-flag" });

/** Only gemini-generate-content@2; Gemini1's feature map remains immutable. */
export const GEMINI_AUDIO_CAPABILITIES: ProviderCapabilities = Object.freeze({
  ...GEMINI_CAPABILITIES,
  features: Object.freeze({ ...GEMINI_CAPABILITIES.features, "audio-input": "supported" as const })
});

/** ollama-chat@1: protocol declaration, not a probe of the installed model.
 * Ordered image input uses one native user message per original signed part.
 * Cache-read reporting is optional; audio/generated images/cache writes are not
 * inferred from model names, durations, local execution or a missing counter.
 */
export const OLLAMA_CAPABILITIES: ProviderCapabilities = Object.freeze({
  ...contract("ollama-chat", [...BASE, "image-input", "thinking-output", "thinking-replay", "tool-result-error-text", "cache-read-usage"],
    { usage: "reported-required", cache: "automatic", thinking: "full-text-replay", toolErrorRepresentation: "amc-text-envelope-v1" }),
  toolReplay: "native-call-key-and-ordered-results"
});

/** How hard the AI thinks, and whether a summary comes along. Any other field of `reasoning` changes what AMC has to keep. */
const onlyHowHard = (reasoning: unknown): boolean => typeof reasoning === "object" && reasoning !== null
  && Object.keys(reasoning).every(key => key === "effort" || key === "summary");

export class LlmCapabilityError extends LlmError {
  readonly capability: string;
  readonly support: CapabilitySupport;
  constructor(capability: string, support: CapabilitySupport) {
    super(`Required LLM capability ${capability} is ${support}; choose an explicitly supported adapter or remove that requirement.`, LLM_FAILURE_CODE.INVALID_REQUEST);
    this.name = "LlmCapabilityError"; this.capability = capability; this.support = support;
  }
}
/** Capture discovery metadata once with the same lifetime as the route. */
export function snapshotCapabilities(value: ProviderCapabilities | undefined): ProviderCapabilities | null {
  if (value === undefined) return null;
  if (value === null || value.schemaVersion !== 1 || typeof value.protocol !== "string" || !value.protocol || !value.features
      || !["reported-required", "synthetic-demonstration"].includes(value.usage)
      || !["automatic", "explicit-breakpoints", "none"].includes(value.cache)
      || !["unsupported", "output-text-only-no-replay", "full-text-replay-with-tools", "signed-parts-replay", "full-text-replay"].includes(value.thinking)
      || !["wire-error-flag", "amc-text-envelope-v1", "wire-error-object", "unsupported"].includes(value.toolErrorRepresentation)
      || !["provider-call-id-and-text-result", "provenance-keyed-function-response", "native-call-key-and-ordered-results"].includes(value.toolReplay) || value.modelSupport !== "not-probed") {
    throw new LlmCapabilityError("valid-capability-metadata", "unknown");
  }
  const features = {} as Record<ProviderCapability, CapabilitySupport>;
  for (const name of CAPABILITY_NAMES) {
    const support = value.features[name];
    if (!["supported", "unsupported", "unknown"].includes(support)) throw new LlmCapabilityError(name, "unknown");
    features[name] = support;
  }
  if ((value.toolErrorRepresentation === "wire-error-flag" && features["tool-result-error-flag"] !== "supported")
      || (["amc-text-envelope-v1", "wire-error-object"].includes(value.toolErrorRepresentation) && features["tool-result-error-text"] !== "supported")
      || (value.toolErrorRepresentation === "unsupported" && (features["tool-result-error-flag"] === "supported" || features["tool-result-error-text"] === "supported"))) {
    throw new LlmCapabilityError("consistent-tool-error-representation", "unknown");
  }
  if ((["full-text-replay-with-tools", "signed-parts-replay", "full-text-replay"].includes(value.thinking)
        && ["thinking-output", "thinking-replay", "tool-calls", "tool-replay"].some(name => features[name as ProviderCapability] !== "supported"))
      || (features["thinking-replay"] === "supported" && !["full-text-replay-with-tools", "signed-parts-replay", "full-text-replay"].includes(value.thinking))) {
    throw new LlmCapabilityError("consistent-thinking-replay", "unknown");
  }
  return Object.freeze({ ...value, features: Object.freeze(features) });
}
export function assertRequiredCapabilities(capabilities: ProviderCapabilities | null, requirements: readonly string[] = []): void {
  if (!Array.isArray(requirements)) throw new LlmCapabilityError("valid-requirements", "unknown");
  for (const name of requirements) {
    if (typeof name !== "string" || !CAPABILITY_NAMES.includes(name as ProviderCapability)) {
      throw new LlmCapabilityError("unrecognized-requirement", "unknown");
    }
    const support = capabilities?.features[name as ProviderCapability] ?? "unknown";
    if (support !== "supported") throw new LlmCapabilityError(name, support);
  }
}
/** Live-only admission; historical encoder versions remain available to derive old bytes. */
export function assertRequestCapabilities(capabilities: ProviderCapabilities | null, request: EncodableRequest): void {
  const required = new Set<string>(["text-input", "text-output", "usage"]);
  if (request.tools?.length) required.add("tool-calls");
  for (const message of request.messages) {
    if (!["user", "assistant", "tool"].includes(message.role)) throw new LlmCapabilityError("history-role", "unsupported");
    for (const part of message.parts) {
      if ("openai" in part && part.openai) {
        // A phase only labels a visible answer: another AI gets the words without the label. Thinking stays with OpenAI.
        const label = part.kind === "text" && "phase" in part.openai;
        const accepted = message.role === "assistant" && (capabilities?.protocol !== "openai-responses" ? label
          : capabilities.thinking === "signed-parts-replay" || (label && capabilities.thinking === "output-text-only-no-replay"));
        if (!accepted) throw new LlmCapabilityError("openai-signed-item-replay", "unsupported");
      }
      if ("gemini" in part && part.gemini !== undefined && capabilities?.protocol !== "gemini-generate-content") {
        throw new LlmCapabilityError("gemini-signed-part-protocol-replay", "unsupported");
      }
      if (part.kind === "thinking" && part.anthropic !== undefined && capabilities?.protocol !== "anthropic-messages") {
        throw new LlmCapabilityError("anthropic-signed-thinking-protocol-replay", "unsupported");
      }
      switch (part.kind) {
        case "text":
          if (message.role === "tool") throw new LlmCapabilityError("unkeyed-tool-result", "unsupported");
          break;
        case "thinking":
          if (message.role !== "assistant") throw new LlmCapabilityError("thinking-replay-role", "unsupported");
          if (capabilities?.thinking === "full-text-replay-with-tools" && !request.tools?.length) {
            // The provider ignores tools-free reasoning history. Never silently
            // drop a signed part or offer a synthetic tool to force replay.
            throw new LlmCapabilityError("thinking-replay-requires-offered-tools", "unsupported");
          }
          required.add("thinking-replay"); break;
        case "image":
          if (message.role !== "user") throw new LlmCapabilityError("image-input-user-role", "unsupported");
          required.add("image-input"); break;
        case "audio":
          if (message.role !== "user") throw new LlmCapabilityError("audio-input-user-role", "unsupported");
          required.add("audio-input"); break;
        case "tool_use":
          if (message.role !== "assistant") throw new LlmCapabilityError("tool-call-role", "unsupported");
          if (part.toolCallId.startsWith(OLLAMA_CALL_KEY_PREFIX) && capabilities?.protocol !== "ollama-chat") {
            throw new LlmCapabilityError("ollama-native-call-protocol-replay", "unsupported");
          }
          required.add("tool-replay"); break;
        case "tool_result":
          if (message.role !== "tool") throw new LlmCapabilityError("tool-result-role", "unsupported");
          if (typeof part.isError !== "boolean") throw new LlmCapabilityError("explicit-tool-error-state", "unknown");
          required.add("tool-replay");
          if (part.isError) required.add(capabilities?.features["tool-result-error-flag"] === "supported" ? "tool-result-error-flag" : "tool-result-error-text");
          break;
        default: throw new LlmCapabilityError("unknown-input-modality", "unknown");
      }
    }
  }
  const p = request.params;
  if (capabilities?.protocol === "openai-responses" && capabilities.thinking === "signed-parts-replay"
      && ((p.reasoning !== undefined && !onlyHowHard(p.reasoning)) || p.reasoning_effort !== undefined || p.think !== undefined || p.thinking !== undefined))
    throw new LlmCapabilityError("thinking-output", "unsupported");
  if (p.think !== undefined && p.think !== false) required.add("thinking-output");
  if ((p.thinking !== undefined && (p.thinking as { type?: string })?.type !== "disabled")
      || (p.reasoning_effort !== undefined && p.reasoning_effort !== "none")
      || (p.reasoning !== undefined && (p.reasoning as { effort?: string })?.effort !== "none")) required.add("thinking-output");
  if (p.audio !== undefined || (Array.isArray(p.modalities) && p.modalities.includes("audio"))) required.add("audio-output");
  if (p.modalities !== undefined && !Array.isArray(p.modalities)) throw new LlmCapabilityError("output-modalities", "unknown");
  if (Array.isArray(p.modalities) && p.modalities.some(value => !["text", "audio"].includes(value))) {
    throw new LlmCapabilityError("unknown-output-modality", "unknown");
  }
  assertRequiredCapabilities(capabilities, [...required]);
}
