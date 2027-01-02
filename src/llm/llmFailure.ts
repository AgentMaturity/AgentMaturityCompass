/**
 * The typed failure vocabulary of the LLM seam.
 *
 * Ported from dsh (`packages/llm/llm/src/{error,adapter-failure}.ts`) with one
 * structural rule preserved deliberately and one AMC-specific rule added.
 *
 * PRESERVED — retryability is NOT a property of a failure. `LlmFailure` carries
 * provider FACTS (what happened, which status, what delay the provider asked
 * for) and nothing else. Whether those facts are worth another attempt is a
 * per-provider POLICY lookup over `code`, resolved in retryPolicy.ts. AMC has a
 * harder reason to keep the split than dsh did: these facts land in a signed,
 * hash-chained, externally anchored row. A `retryable: boolean` signed beside
 * them would be a policy DECISION recorded as a provider FACT, and the next
 * policy edit would make the signed row a lie. Sign the facts; compute the
 * decision at read time. The compile-time assertion below pins this.
 *
 * ADDED — every provider-supplied number is validated before it can enter a
 * failure, because a failure is on its way to a durable row and a row is
 * forever. dsh validates at the same three boundaries; AMC's are just more
 * expensive to get wrong.
 *
 * NEVER — a credential value must not appear in `message`, in a `cause` chain,
 * or in any field here. Errors are the likeliest escape route for a secret
 * (they get logged, attached to evidence, pasted into bug reports), and in AMC
 * an escaped secret is Merkle-anchored rather than merely embarrassing. Name
 * the `credentialRef`, never the value — the same rule the credentials seam
 * states in src/credentials/credentialsErrors.ts.
 */

/**
 * Serializable provider or transport failure facts.
 *
 * `code` is the routing discriminant: consumers switch on it and never parse
 * `message`. `status`, `providerRetryAfterMs` and `requestId` are present only
 * when the provider actually supplied a usable value — an absent field means
 * "not reported", which is different from zero.
 */
export interface LlmFailure {
  /** Human-readable provider or transport failure. Never carries a secret. */
  readonly message: string;
  /** Stable provider-neutral machine-routing code. */
  readonly code: string;
  /** HTTP status returned by the provider, when available (100..599). */
  readonly status?: number;
  /** Provider-requested delay in milliseconds, when valid and available. */
  readonly providerRetryAfterMs?: number;
  /**
   * Which response header `providerRetryAfterMs` was read from (`retry-after`, or a rate-limit reset header such as
   * `x-ratelimit-reset-requests`). A fact about provenance: a reset-derived delay is never presented as a `Retry-After`.
   */
  readonly providerDelayHeader?: string;
  /** Opaque provider-issued request identifier, for diagnostics only. */
  readonly requestId?: string;
}

type AssertTrue<T extends true> = T;

/**
 * Compile-time proof that a policy decision has not been smuggled onto the
 * facts. If anyone adds `retryable` (or any other verdict field) to
 * `LlmFailure`, this alias stops compiling. Without it the split above is a
 * comment; with it, it is checked on every build.
 */
type _FailureCarriesNoPolicyDecision = AssertTrue<
  "retryable" extends keyof LlmFailure ? false : true
>;

/**
 * The provider-neutral routing codes AMC ships.
 *
 * Spelled exactly as dsh spells them, on purpose: these strings are the shared
 * classification vocabulary an adapter ported from dsh already produces, and a
 * silent respelling would make a ported classifier route into nothing. They are
 * deliberately NOT `AMC_`-prefixed — the prefix in this repository marks AMC's
 * own contract violations (see `LlmStreamProtocolCode`), and a provider's rate
 * limit is not an AMC contract violation.
 *
 * `code` on `LlmFailure` stays a plain `string` rather than this union, because
 * an unclassifiable HTTP status becomes `HTTP_<status>` and the set is
 * therefore open by construction.
 */
export const LLM_FAILURE_CODE = Object.freeze({
  /** The local operator's trial authority ended before transmission. */
  TRIAL_AUTHORITY_REFUSED: "AMC_TRIAL_AUTHORITY_REFUSED",
  /** Provider refused the credential presented (401/403). */
  AUTH: "AUTH",
  /** Caller or a higher layer cancelled before the provider finished. */
  ABORTED: "ABORTED",
  /** Request exceeded the model's context window. One canonical code, whether thrown or in-band. */
  CONTEXT_WINDOW_EXCEEDED: "CONTEXT_WINDOW_EXCEEDED",
  /**
   * A terminal stop that carried no content at all. Classified as a failure
   * rather than yielded as an empty assistant message, because an empty message
   * ends the turn with nothing for the user or the loop to act on. The attempt
   * produced nothing durable, so it is safe to repeat — hence retryable by
   * default.
   */
  EMPTY_RESPONSE: "EMPTY_RESPONSE",
  /** Request was malformed or rejected on its content (400, 413). */
  INVALID_REQUEST: "INVALID_REQUEST",
  /**
   * A credential was supplied but cannot be used — malformed, not absent.
   * Deliberately outside the default retryable set: a malformed credential
   * fails identically on every attempt.
   */
  INVALID_CREDENTIAL: "INVALID_CREDENTIAL",
  /** No credential was resolvable for the request's credentialRef. */
  MISSING_CREDENTIAL: "MISSING_CREDENTIAL",
  /** HL-49: a 404 whose provider error names a missing model. Not retryable: the same model is missing next time. */
  MODEL_UNAVAILABLE: "MODEL_UNAVAILABLE",
  /** Account quota, balance or budget is exhausted. Terminal — waiting does not refill it. */
  QUOTA: "QUOTA",
  /**
   * HL-49: the provider's own reply field said it refused or filtered the output (Anthropic `stop_reason: "refusal"`,
   * a `content_filter` finish, an OpenAI `refusal` delta, a Gemini safety block). Not retryable by default.
   */
  REFUSAL: "REFUSAL",
  /** Transient request-rate limit (429). Retryable. */
  RATE_LIMIT: "RATE_LIMIT",
  /** Provider-side error (5xx). Retryable. */
  SERVER: "SERVER",
  /** The stream stalled past its idle bound, or the request timed out. Retryable. */
  TIMEOUT: "TIMEOUT",
  /** Connection-level failure before or during the exchange. Retryable. */
  TRANSPORT: "TRANSPORT",
  /** A thrown value the seam could not classify as any of the above. */
  UNKNOWN: "UNKNOWN"
} as const);

/** The codes AMC itself produces; providers may widen the space with `HTTP_<status>`. */
export type LlmFailureCode = (typeof LLM_FAILURE_CODE)[keyof typeof LLM_FAILURE_CODE];

/** Structured provider facts accepted by {@link LlmError}. */
export interface LlmErrorOptions extends ErrorOptions {
  /** Valid HTTP status observed at the provider boundary. */
  readonly status?: number;
  /** Positive finite provider-requested delay in milliseconds. */
  readonly providerRetryAfterMs?: number;
  /** Lowercase name of the header the delay came from; requires providerRetryAfterMs. */
  readonly providerDelayHeader?: string;
  /** Non-empty opaque provider request id. */
  readonly requestId?: string;
}

/**
 * The seam's thrown error. Carries the same {@link LlmFailure} an in-band
 * terminal finish would carry, so the two sanctioned error paths — a throw from
 * `stream()`, or a `finish {kind:"error"|"aborted", failure}` — produce one type
 * for consumers and one set of facts for the durable row.
 *
 * The constructor validates rather than trusts. Every one of these values came
 * from a provider response and is heading for a signed event; a status of
 * `"429 "`, a negative retry delay or an empty request id must fail here, at
 * the boundary, and not be discovered later inside an anchored row.
 */
export class LlmError extends Error {
  /** Stable machine-routable failure class. Route on this, never on `message`. */
  readonly code: string;

  /** Frozen serializable facts, safe to hand to a durable writer. */
  readonly failure: LlmFailure;

  constructor(message: string, code: string, options?: LlmErrorOptions) {
    if (typeof message !== "string" || message.length === 0) {
      throw new Error("LlmError message must be a non-empty string");
    }
    if (typeof code !== "string" || code.length === 0) {
      throw new Error("LlmError code must be a non-empty string");
    }
    if (
      options?.status !== undefined &&
      (!Number.isInteger(options.status) || options.status < 100 || options.status > 599)
    ) {
      throw new Error("LlmError status must be an integer from 100 through 599");
    }
    if (
      options?.providerRetryAfterMs !== undefined &&
      (!Number.isFinite(options.providerRetryAfterMs) || options.providerRetryAfterMs <= 0)
    ) {
      throw new Error("LlmError providerRetryAfterMs must be a positive finite number");
    }
    if (
      options?.requestId !== undefined &&
      (typeof options.requestId !== "string" || options.requestId.length === 0)
    ) {
      throw new Error("LlmError requestId must be a non-empty string");
    }
    if (options?.providerDelayHeader !== undefined && !validDelayHeader(options.providerDelayHeader, options.providerRetryAfterMs)) {
      throw new Error("LlmError providerDelayHeader must be a lowercase header name beside providerRetryAfterMs");
    }
    super(message, options);
    this.name = "LlmError";
    this.code = code;
    this.failure = Object.freeze({
      message,
      code,
      ...(options?.status === undefined ? {} : { status: options.status }),
      ...(options?.providerRetryAfterMs === undefined
        ? {}
        : { providerRetryAfterMs: options.providerRetryAfterMs }),
      ...(options?.providerDelayHeader === undefined ? {} : { providerDelayHeader: options.providerDelayHeader }),
      ...(options?.requestId === undefined ? {} : { requestId: options.requestId })
    });
  }
}

function validDelayHeader(header: unknown, delayMs: unknown): header is string {
  return typeof header === "string" && /^[a-z0-9-]{1,64}$/.test(header) && delayMs !== undefined;
}

/** Header pairs: when a provider says the named counter has 0 remaining, its reset header names the wait. */
const RATE_LIMIT_RESETS: readonly { readonly remaining: string; readonly reset: string; readonly form: "duration" | "date" }[] = Object.freeze([
  { remaining: "x-ratelimit-remaining-requests", reset: "x-ratelimit-reset-requests", form: "duration" },
  { remaining: "x-ratelimit-remaining-tokens", reset: "x-ratelimit-reset-tokens", form: "duration" },
  { remaining: "anthropic-ratelimit-requests-remaining", reset: "anthropic-ratelimit-requests-reset", form: "date" },
  { remaining: "anthropic-ratelimit-input-tokens-remaining", reset: "anthropic-ratelimit-input-tokens-reset", form: "date" },
  { remaining: "anthropic-ratelimit-output-tokens-remaining", reset: "anthropic-ratelimit-output-tokens-reset", form: "date" }
]);

/** OpenAI/Groq duration strings such as `6m0s`, `1.5s`, `20ms`, `2h1m`; undefined for anything else. */
function parseDurationMs(value: string): number | undefined {
  const trimmed = value.trim();
  if (!/^(?:\d+(?:\.\d+)?(?:ms|h|m|s))+$/.test(trimmed)) return undefined;
  let ms = 0;
  for (const match of trimmed.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    const amount = Number(match[1]);
    ms += match[2] === "ms" ? amount : match[2] === "s" ? amount * 1000 : match[2] === "m" ? amount * 60_000 : amount * 3_600_000;
  }
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/**
 * SH-PROVIDERS-04: a rate-limit reset when no `Retry-After` was sent, read ONLY from the reset header whose remaining
 * counter the provider reports as 0 (OpenAI `x-ratelimit-reset-*` durations, Anthropic `anthropic-ratelimit-*-reset`
 * RFC 3339 instants). When no counter is exhausted the wait is not inferred. Several exhausted counters give the longest.
 *
 * @returns the delay and the header it was read from, or undefined.
 */
export function parseRateLimitResetMs(
  headers: Readonly<Record<string, string | undefined>>,
  now: number = Date.now()
): { readonly ms: number; readonly header: string } | undefined {
  let best: { readonly ms: number; readonly header: string } | undefined;
  for (const pair of RATE_LIMIT_RESETS) {
    if (headers[pair.remaining]?.trim() !== "0") continue;
    const raw = headers[pair.reset];
    if (typeof raw !== "string") continue;
    const ms = pair.form === "duration" ? parseDurationMs(raw) : Date.parse(raw.trim()) - now;
    if (ms === undefined || !Number.isFinite(ms) || ms <= 0) continue;
    if (best === undefined || ms > best.ms) best = { ms, header: pair.reset };
  }
  return best;
}

/** Narrow a caught value to {@link LlmError}. Duck-typed copies do not narrow. */
export function isLlmError(value: unknown): value is LlmError {
  return value instanceof LlmError;
}

/**
 * Messages that name the prompt as too large for the model's context window. Matched on the PARSED `message` field of
 * the provider's error object and anchored at its start, never on the raw body: a body that merely echoes such words
 * (a tool name, quoted user text) must not count (HP-05 review M2). Sources, none of them official documentation:
 * - OpenAI-compatible ("This model's maximum context length is N tokens", DeepSeek, vLLM before the rename, Mistral's
 *   "... maximum context length", OpenRouter's "This endpoint's ...") and the OpenAI Responses wording: from memory.
 * - Anthropic ("prompt is too long: N tokens > M maximum", HTTP 400 `invalid_request_error`) and Gemini ("The input
 *   token count (N) exceeds the maximum number of tokens allowed (M)."): observed in field reports, not documented.
 * Anthropic's 413 `request_too_large` and image-size errors are not overflow (another status or another message).
 */
const OVERFLOW_MESSAGES: readonly RegExp[] = Object.freeze([
  /^(?:this|the) (?:model|endpoint)'s maximum context length is \d+ tokens\b/i,
  /^your input exceeds the context window\b/i,
  /^prompt is too long: \d+ tokens > \d+ maximum\b/i,
  /^the input token count \(\d+\) exceeds the maximum number of tokens allowed\b/i,
  /^prompt contains \d+ tokens\b.{0,80}\btoo large for model with \d+ maximum context length\b/i,
  /^the input length exceeds the context length\b/i,
  // Ollama, llama.cpp's server, and LM Studio when the instruction alone is longer than what it loaded the model for.
  /^(?:the )?request (?:\(\d+ tokens\) )?exceeds the available context size\b/i,
  /^the number of tokens to keep from the initial prompt is greater than the context length\b/i
]);
/** The excess is the requested output, which compaction cannot shrink: not a recoverable overflow. */
const OUTPUT_EXCESS = /\b(?:max_tokens|max_completion_tokens|max_output_tokens|output tokens?)\b/i;

/** The provider's structured error, a flat message, or Ollama's string error. A non-JSON body is the message. */
function providerErrorFields(detail: string): { readonly code: string; readonly message: string } {
  let parsed: unknown;
  try { parsed = JSON.parse(detail); } catch { return { code: "", message: detail.trim() }; }
  const first = Array.isArray(parsed) ? parsed[0] : parsed;
  const outer = first !== null && typeof first === "object" ? first as Record<string, unknown> : {};
  const error = outer.error !== null && typeof outer.error === "object" ? outer.error as Record<string, unknown> : outer;
  const text = (value: unknown): string => typeof value === "string" ? value : "";
  return { code: text(error.code), message: text(error.message).trim() || text(outer.error).trim() };
}

/**
 * Whether a provider's 400 says the prompt overflowed the context window, from the parsed error fields: the structured
 * `context_length_exceeded` code or one of {@link OVERFLOW_MESSAGES}, unless the excess is the requested output.
 *
 * @param detail the response body as received (JSON or plain text).
 */
export function isContextWindowExceededDetail(detail: string): boolean {
  const { code, message } = providerErrorFields(detail);
  if (OUTPUT_EXCESS.test(message)) return false;
  const completion = /\((\d+) in the messages, (\d+) in the completion\)/i.exec(message);
  const window = /maximum context length is (\d+)/i.exec(message);
  if (completion !== null && window !== null && Number(completion[2]) >= Number(window[1])) return false;
  return code === "context_length_exceeded" || OVERFLOW_MESSAGES.some(pattern => pattern.test(message));
}

/**
 * Recognize wording that identifies an exhausted account quota rather than a
 * transient request-rate limit. The distinction decides retryability, so it is
 * checked BEFORE the status code in {@link httpFailureCode}.
 */
export function isQuotaExceededDetail(detail: string): boolean {
  return (
    /\binsufficient[\s_-]+(?:quota|balance|credits?)\b/i.test(detail) ||
    /\b(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)\b/i.test(detail) ||
    /\bexceed(?:ed|s)?[\s_-]+(?:(?:your|the)[\s_-]+)?(?:current[\s_-]+)?quota\b/i.test(detail) ||
    /\b(?:balance|credits?)[\s_-]+(?:exhausted|depleted)\b/i.test(detail) ||
    /\bout[\s_-]+of[\s_-]+(?:credits?|budget)\b/i.test(detail)
  );
}

/**
 * Classify one provider HTTP status into the routing vocabulary.
 *
 * Ordering is load-bearing and is the reason this is one function rather than a
 * lookup table: quota wording is tested BEFORE 429, because providers signal an
 * exhausted balance with the same status as a transient rate limit. Getting
 * that order wrong makes a terminal failure retry forever.
 *
 * @param status HTTP status from the provider response.
 * @param detail provider code, type and message text joined into one string;
 *   pass "" when the provider supplied no structured error body.
 */
export function httpFailureCode(status: number, detail = ""): string {
  if (status === 401 || status === 403) return LLM_FAILURE_CODE.AUTH;
  if (status === 413) return LLM_FAILURE_CODE.INVALID_REQUEST;
  if (isQuotaExceededDetail(detail)) return LLM_FAILURE_CODE.QUOTA;
  if (status === 429) return LLM_FAILURE_CODE.RATE_LIMIT;
  if (status === 400) {
    if (isContextWindowExceededDetail(detail)) return LLM_FAILURE_CODE.CONTEXT_WINDOW_EXCEEDED;
    return namesMissingModel(detail) ? LLM_FAILURE_CODE.MODEL_UNAVAILABLE : LLM_FAILURE_CODE.INVALID_REQUEST;
  }
  if (status >= 500) return LLM_FAILURE_CODE.SERVER;
  if (status === 404 && namesMissingModel(detail)) return LLM_FAILURE_CODE.MODEL_UNAVAILABLE;
  return `HTTP_${status}`;
}

/**
 * HL-49: whether the body of a 404 or 400 is a provider's own structured missing-model error, per provider shape:
 * - OpenAI chat and Responses, LM Studio: `error.code === "model_not_found"`;
 * - OpenRouter: `error.code === 400` with a message of the form `<id> is not a valid model ID`;
 * - Anthropic: `error.type === "not_found_error"` with a message of the form `model: <id>`;
 * - Gemini: `error.status === "NOT_FOUND"` with a message starting `models/<id> is not found`;
 * - DeepSeek: `error.message === "Model Not Exist"`;
 * - vLLM: `error.type === "NotFoundError"` with a message of the form ``The model `<id>` does not exist.``;
 * - Ollama: `error` itself is the sentence `model '<id>' not found`, in older versions with an advice behind it.
 * A message that only mentions the word "model", or a body that is not such JSON, is not.
 */
function namesMissingModel(detail: string): boolean {
  let error: unknown;
  try { error = (JSON.parse(detail) as { error?: unknown } | null)?.error; } catch { return false; }
  if (typeof error === "string") return /^model ["'][A-Za-z0-9._:@/-]+["'] not found(?:, try pulling it first)?$/.test(error);
  if (error === null || typeof error !== "object") return false;
  const { code, type, message, status } = error as Record<string, unknown>;
  if (code === "model_not_found") return true;
  if (typeof message !== "string") return false;
  if (code === 400) return /^[A-Za-z0-9._:@/~-]+ is not a valid model ID\.?$/.test(message);
  if (type === "not_found_error") return /^model: [A-Za-z0-9._:@/-]+$/.test(message);
  if (type === "NotFoundError") return /^The model `[A-Za-z0-9._:@/-]+` does not exist\.?$/.test(message);
  if (status === "NOT_FOUND") return /^models\/[A-Za-z0-9._-]+ is not found\b/.test(message);
  return message === "Model Not Exist";
}

/**
 * Parse a `Retry-After` header value into milliseconds.
 *
 * Both sanctioned forms are accepted (bare delta-seconds and an HTTP-date), and
 * anything that does not resolve to a positive finite delay returns undefined
 * rather than a guess. A provider's hint is provider-supplied input arriving at
 * a durable boundary, so it is validated here and again by {@link LlmError}.
 *
 * @param value raw header value, or null when the header was absent.
 * @param now injectable clock for the HTTP-date form, so the parse is testable.
 */
export function parseProviderRetryAfterMs(
  value: string | null | undefined,
  now: number = Date.now()
): number | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  const ms = /^\d+$/.test(trimmed) ? Number(trimmed) * 1000 : Date.parse(trimmed) - now;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/**
 * Detach serializable provider facts from an arbitrary thrown value.
 *
 * Every read here goes through `Object.getOwnPropertyDescriptor` and accepts
 * the value only when `"value" in descriptor` — an OWN DATA property, never an
 * accessor. That is not paranoia in AMC's setting: a getter that answers
 * differently on two reads would let the signed row disagree with what the user
 * was shown. Read the facts once, freeze them, then sign.
 *
 * A carried `failure` is trusted only when its `code` agrees with the error's
 * own `code` property, because cross-package copies preserve own data but not
 * class identity. A third-party SDK's own `code` is never adopted as AMC
 * taxonomy — an unrecognized throw is `UNKNOWN`.
 */
export function normalizeLlmFailure(value: unknown): LlmFailure {
  const error = value instanceof Error ? value : new Error(thrownMessage(value));
  const carried = ownFailureSnapshot(error);
  if (carried !== undefined && carried.code === ownErrorCode(error)) return carried;
  return Object.freeze({
    message: errorMessage(error),
    code: isLlmError(error) ? error.code : LLM_FAILURE_CODE.UNKNOWN
  });
}

/** Render a non-Error throw without letting hostile coercion escape normalization. */
function thrownMessage(value: unknown): string {
  try {
    const message = String(value);
    return message.length > 0 ? message : "LLM adapter failed";
  } catch {
    // A throwing toString/Symbol.toPrimitive is the only way here; the whole
    // point of normalization is that nothing escapes it.
    return "LLM adapter failed";
  }
}

/** Read a foreign error's own data-backed `code` without invoking accessors. */
function ownErrorCode(error: Error): unknown {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, "code");
    return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

/** Snapshot an own data `failure` property without invoking an SDK-defined accessor. */
function ownFailureSnapshot(error: Error): LlmFailure | undefined {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, "failure");
    return descriptor !== undefined && "value" in descriptor
      ? failureSnapshot(descriptor.value)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Validate and detach an arbitrary serializable failure payload. */
function failureSnapshot(value: unknown): LlmFailure | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  try {
    const candidate = value as Partial<LlmFailure>;
    const { message, code, status, providerRetryAfterMs, providerDelayHeader, requestId } = candidate;
    if (
      typeof message !== "string" ||
      message.length === 0 ||
      typeof code !== "string" ||
      code.length === 0 ||
      (status !== undefined && (!Number.isInteger(status) || status < 100 || status > 599)) ||
      (providerRetryAfterMs !== undefined &&
        (!Number.isFinite(providerRetryAfterMs) || providerRetryAfterMs <= 0)) ||
      (requestId !== undefined && (typeof requestId !== "string" || requestId.length === 0)) ||
      (providerDelayHeader !== undefined && !validDelayHeader(providerDelayHeader, providerRetryAfterMs))
    ) {
      return undefined;
    }
    return Object.freeze({
      message,
      code,
      ...(status === undefined ? {} : { status }),
      ...(providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs }),
      ...(providerDelayHeader === undefined ? {} : { providerDelayHeader }),
      ...(requestId === undefined ? {} : { requestId })
    });
  } catch {
    return undefined;
  }
}

/** Read an SDK error message without letting an accessor replace the primary failure. */
function errorMessage(error: Error): string {
  try {
    const message: unknown = error.message;
    if (typeof message === "string" && message.length > 0) return message;
  } catch {
    // Fall through: a failure is still produced, just without the SDK's text.
  }
  return "LLM adapter failed";
}
