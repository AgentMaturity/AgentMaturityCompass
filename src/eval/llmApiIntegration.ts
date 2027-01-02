/**
 * LLM API Integration for Judge Models
 * 
 * Handles actual API calls to judge models (GPT-4, Claude, etc.)
 * Includes retry logic, rate limiting, and cost optimization.
 * 
 * Issue: AMC-48 — BUILD: LLM-as-Judge Metrics (API Integration)
 */

import { assertManagedDirectModel } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { randomUUID } from "node:crypto";
import { sha256Hex } from "../utils/hash.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import { checkScopedEgress, isEgressRefusal } from "../residency/checkEgress.js";
import { assertStrictJudgeRequest } from "../assurance/judges/regulatedJudgeRequestGuard.js";
import { LLM_FAILURE_CODE, LlmError, httpFailureCode, isLlmError, parseProviderRetryAfterMs } from "../llm/llmFailure.js";
import { DEFAULT_RETRYABLE_CODES } from "../llm/retryPolicy.js";

// ---------------------------------------------------------------------------
// API Types
// ---------------------------------------------------------------------------

export interface LLMApiConfig {
  /** Trusted workspace scope for residency admission; omitted only for native unregulated fallback. */
  workspace?: string;
  /** The calling agent for the egress check (kill-switch scope); absent checks as an unattributed provider call. */
  agentId?: string;
  /** Capture exact wire digests/actual response model for the strict regulated wrapper. */
  captureWire?: boolean;
  /** API provider */
  provider: 'openai' | 'anthropic';
  /** API key */
  apiKey: string;
  /** Base URL for API */
  baseUrl?: string;
  /** Request timeout in ms */
  timeout: number;
  /** Max retries on failure */
  maxRetries: number;
  /** Rate limit (requests per minute) */
  rateLimit: number;
}

export interface LLMRequest {
  /** Model name */
  model: string;
  /** System prompt */
  system?: string;
  /** User prompt */
  prompt: string;
  /** Temperature */
  temperature: number;
  /** Max tokens */
  maxTokens: number;
  /** Request ID for tracking */
  requestId?: string;
}

export interface LLMResponse {
  /** Generated text */
  text: string;
  /** Additive native capture: no configured model substituted when the provider omits it. */
  responseModel?: string | null;
  /** SHA-256 over the exact transmitted UTF-8 body and captured response bytes; never auth headers. */
  wireRequestSha256?: string;
  wireResponseSha256?: string;
  /** Token usage */
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  /** Cost in USD */
  cost: number;
  /** Response time in ms */
  responseTimeMs: number;
  /** Request ID */
  requestId: string;
  /** Transport attempts this response took, including failed ones before it. */
  attempts: number;
}

/** Thrown when every attempt failed; keeps how many were made (failed attempts report no provider usage). */
export class LLMApiRequestError extends Error {
  /** HL-49: the last attempt's failure code (the shared taxonomy), or null when the failure was not classified. */
  constructor(message: string, readonly attempts: number, readonly code: string | null = null) {
    super(message);
    this.name = "LLMApiRequestError";
  }
}

/** HL-49: how much of an error body the classifier reads. */
const MAX_ERROR_BODY_BYTES = 64 * 1024;

/** At most `limit` bytes of the body as text; the rest is cancelled unread. */
async function boundedBodyText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (size < limit) {
      const next = await reader.read();
      if (next.done) return Buffer.concat(chunks).toString("utf8");
      chunks.push(Buffer.from(next.value));
      size += next.value.byteLength;
    }
    await reader.cancel().catch(() => undefined);
    return Buffer.concat(chunks).subarray(0, limit).toString("utf8");
  } finally { reader.releaseLock(); }
}

/** HL-49: a reply whose own field says the provider refused or filtered it; empty text is EMPTY_RESPONSE. */
function assertAnswered(label: "OpenAI" | "Anthropic", refused: boolean, text: string): void {
  if (refused) throw new LlmError(`${label} refused the request (its reply's refusal field)`, LLM_FAILURE_CODE.REFUSAL);
  if (text.length === 0) throw new LlmError(`${label} returned no text`, LLM_FAILURE_CODE.EMPTY_RESPONSE);
}

// ---------------------------------------------------------------------------
// Rate Limiter
// ---------------------------------------------------------------------------

class RateLimiter {
  private requests: number[] = [];
  private readonly windowMs = 60000; // 1 minute

  constructor(private readonly limit: number) {}

  async waitForSlot(): Promise<void> {
    const now = Date.now();
    
    // Remove old requests outside the window
    this.requests = this.requests.filter(time => now - time < this.windowMs);
    
    if (this.requests.length >= this.limit) {
      const oldestRequest = Math.min(...this.requests);
      const waitTime = this.windowMs - (now - oldestRequest);
      
      if (waitTime > 0) {
        await new Promise(resolve => setTimeout(resolve, waitTime));
        return this.waitForSlot();
      }
    }
    
    this.requests.push(now);
  }
}

// ---------------------------------------------------------------------------
// LLM API Client
// ---------------------------------------------------------------------------

export class LLMApiClient {
  private rateLimiter: RateLimiter;
  private config: LLMApiConfig;

  constructor(config: LLMApiConfig) {
    this.config = config;
    this.rateLimiter = new RateLimiter(config.rateLimit);
  }

  /**
   * Make API request with retry logic
   */
  async request(request: LLMRequest): Promise<LLMResponse> {
    const requestId = request.requestId || randomUUID();
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.config.maxRetries; attempt++) {
      try {
        await this.rateLimiter.waitForSlot();
        
        const startTime = Date.now();
        const response = await this.makeApiCall(request, requestId);
        const responseTimeMs = Date.now() - startTime;

        return {
          ...response,
          responseTimeMs,
          requestId,
          attempts: attempt + 1
        };
      } catch (error) {
        // A residency or kill-switch refusal sent nothing: it propagates typed and is never retried.
        if (isEgressRefusal(error)) throw error;
        lastError = error as Error;
        // HL-49: only a classified failure whose code the default policy retries is tried again; a refusal, a quota, a
        // guard or an unreadable reply ends the request at once.
        const code = isLlmError(error) ? error.code : null;
        if (code === null || !DEFAULT_RETRYABLE_CODES.includes(code)) {
          throw new LLMApiRequestError(`API request failed after ${attempt + 1} attempts: ${lastError?.message}`, attempt + 1, code);
        }
        
        if (attempt < this.config.maxRetries) {
          const delay = Math.pow(2, attempt) * 1000; // Exponential backoff
          console.warn(`API request failed (attempt ${attempt + 1}), retrying in ${delay}ms:`, error);
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
    }

    throw new LLMApiRequestError(`API request failed after ${this.config.maxRetries + 1} attempts: ${lastError?.message}`, this.config.maxRetries + 1,
      isLlmError(lastError) ? lastError.code : null);
  }

  private async makeApiCall(request: LLMRequest, requestId: string): Promise<Omit<LLMResponse, 'responseTimeMs' | 'requestId' | 'attempts'>> {
    if (this.config.provider === 'openai') {
      return this.callOpenAI(request);
    } else if (this.config.provider === 'anthropic') {
      return this.callAnthropic(request);
    } else {
      throw new Error(`Unsupported provider: ${this.config.provider}`);
    }
  }

  private async callOpenAI(request: LLMRequest): Promise<Omit<LLMResponse, 'responseTimeMs' | 'requestId' | 'attempts'>> {
    const url = `${this.config.baseUrl || 'https://api.openai.com/v1'}/chat/completions`;
    
    const messages = [];
    if (request.system) {
      messages.push({ role: 'system', content: request.system });
    }
    messages.push({ role: 'user', content: request.prompt });

    const body = JSON.stringify({ model: request.model, messages,
      temperature: request.temperature, max_tokens: request.maxTokens });
    const decoded = await this.dispatchProvider(request, url, body, {
      'Authorization': `Bearer ${this.config.apiKey}`,
      'Content-Type': 'application/json'
    }, "OpenAI");
    const data = decoded.data;
    const choice = data.choices?.[0];
    const text = typeof choice?.message?.content === "string" ? choice.message.content : "";
    assertAnswered("OpenAI", choice?.finish_reason === "content_filter" || (typeof choice?.message?.refusal === "string" && choice.message.refusal.length > 0), text);
    
    return {
      ...decoded.capture,
      text,
      usage: {
        promptTokens: data.usage?.prompt_tokens || 0,
        completionTokens: data.usage?.completion_tokens || 0,
        totalTokens: data.usage?.total_tokens || 0
      },
      cost: this.calculateOpenAICost(request.model, data.usage)
    };
  }

  private async callAnthropic(request: LLMRequest): Promise<Omit<LLMResponse, 'responseTimeMs' | 'requestId' | 'attempts'>> {
    const url = `${this.config.baseUrl || 'https://api.anthropic.com'}/v1/messages`;
    
    const messages = [{ role: 'user', content: request.prompt }];

    const body = JSON.stringify({ model: request.model, messages, system: request.system,
      temperature: request.temperature, max_tokens: request.maxTokens });
    const decoded = await this.dispatchProvider(request, url, body, {
      'x-api-key': this.config.apiKey,
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01'
    }, "Anthropic");
    const data = decoded.data;
    const text = typeof data.content?.[0]?.text === "string" ? data.content[0].text : "";
    assertAnswered("Anthropic", data.stop_reason === "refusal", text);
    
    return {
      ...decoded.capture,
      text,
      usage: {
        promptTokens: data.usage?.input_tokens || 0,
        completionTokens: data.usage?.output_tokens || 0,
        totalTokens: (data.usage?.input_tokens || 0) + (data.usage?.output_tokens || 0)
      },
      cost: this.calculateAnthropicCost(request.model, data.usage)
    };
  }

  /** Shared dispatch keeps the strict guard and native residency check at the actual provider boundary. */
  private async dispatchProvider(request: LLMRequest, url: string, body: string,
    headers: Record<string, string>, errorLabel: "OpenAI" | "Anthropic") {
    // Runs after native rate-limit waits and immediately before each actual strict provider dispatch.
    if (this.config.captureWire) assertStrictJudgeRequest(this.config.workspace, request);
    const init: RequestInit = { method: "POST", headers, body, signal: AbortSignal.timeout(this.config.timeout) };
    assertManagedDirectModel(loadManagedState(), { providerId: errorLabel.toLowerCase(), model: request.model, url }); // HP-22
    checkScopedEgress(this.config.workspace, "provider", url, { ...(this.config.agentId === undefined ? {} : { agentId: this.config.agentId }),
      dataClasses: null, purpose: "llm-api", ...(this.config.baseUrl ? {} : { company: this.config.provider }) });
    // A 3xx is returned, never followed: the check covered only this URL.
    let response: Response;
    try {
      response = await fetch(url, { ...init, redirect: this.config.captureWire ? "error" : "manual" });
    } catch (error) {
      // HL-49: only what fetch itself throws is a connection failure (retryable); a timeout is TIMEOUT.
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      throw new LlmError(`${errorLabel} request failed: ${error instanceof Error ? error.message : String(error)}`,
        timedOut ? LLM_FAILURE_CODE.TIMEOUT : LLM_FAILURE_CODE.TRANSPORT, { cause: error });
    }
    if (!response.ok) {
      // Strict capture still cancels the body unread (status-only classification); otherwise at most 64 KiB is read.
      let detail = "";
      if (this.config.captureWire) await response.body?.cancel().catch(() => undefined);
      else detail = await boundedBodyText(response, MAX_ERROR_BODY_BYTES).catch(() => "");
      const retryAfter = parseProviderRetryAfterMs(response.headers.get("retry-after"));
      throw new LlmError(`${errorLabel} API error: ${response.status} ${response.statusText}`, httpFailureCode(response.status, detail),
        { status: response.status, ...(retryAfter === undefined ? {} : { providerRetryAfterMs: retryAfter }) });
    }
    return this.decodeResponse(response, body);
  }

  /** Existing calls retain response.json(); strict capture retains at most 4 MiB of wire bytes. */
  private async decodeResponse(response: Response, body: string) {
    if (!this.config.captureWire) return { data: await response.json(), capture: {} };
    const wireBytes = await this.strictResponseBytes(response);
    const wireText = wireBytes.toString("utf8");
    if (!Buffer.from(wireText, "utf8").equals(wireBytes)) throw new Error("LLM response is not valid UTF-8");
    const data = JSON.parse(wireText);
    assertNoDuplicateJsonKeys(wireText);
    return { data, capture: {
      responseModel: typeof data?.model === "string" ? data.model : null,
      wireRequestSha256: sha256Hex(Buffer.from(body, "utf8")), wireResponseSha256: sha256Hex(wireBytes)
    } };
  }

  private async strictResponseBytes(response: Response): Promise<Buffer> {
    const reader = response.body?.getReader();
    if (!reader) throw new Error("LLM response body is unavailable");
    const chunks: Buffer[] = [];
    let size = 0, complete = false;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) { complete = true; break; }
        size += next.value.byteLength;
        if (size > 4 * 1024 * 1024) throw new Error("LLM response exceeds 4 MiB");
        chunks.push(Buffer.from(next.value));
      }
      return Buffer.concat(chunks, size);
    } finally {
      if (!complete) {
        try { await reader.cancel(); } catch { /* Preserve the original read or size refusal. */ }
      }
      reader.releaseLock();
    }
  }

  private calculateOpenAICost(model: string, usage: any): number {
    // Pricing as of 2024 (per 1K tokens)
    const pricing: Record<string, { input: number; output: number }> = {
      'gpt-4': { input: 0.03, output: 0.06 },
      'gpt-4-turbo': { input: 0.01, output: 0.03 },
      'gpt-3.5-turbo': { input: 0.0015, output: 0.002 }
    };

    const modelPricing = pricing[model] ?? pricing['gpt-4']!;
    const inputCost = (usage?.prompt_tokens || 0) / 1000 * modelPricing!.input;
    const outputCost = (usage?.completion_tokens || 0) / 1000 * modelPricing!.output;
    
    return inputCost + outputCost;
  }

  private calculateAnthropicCost(model: string, usage: any): number {
    // Pricing as of 2024 (per 1K tokens)
    const pricing: Record<string, { input: number; output: number }> = {
      'claude-3-opus-20240229': { input: 0.015, output: 0.075 },
      'claude-3-sonnet-20240229': { input: 0.003, output: 0.015 },
      'claude-3-haiku-20240307': { input: 0.00025, output: 0.00125 }
    };

    const modelPricing = pricing[model] ?? pricing['claude-3-sonnet-20240229']!;
    const inputCost = (usage?.input_tokens || 0) / 1000 * modelPricing!.input;
    const outputCost = (usage?.output_tokens || 0) / 1000 * modelPricing!.output;
    
    return inputCost + outputCost;
  }
}

// ---------------------------------------------------------------------------
// Judge Model Factory
// ---------------------------------------------------------------------------

export class JudgeModelFactory {
  private static clients: Map<string, LLMApiClient> = new Map();

  static createClient(provider: 'openai' | 'anthropic', apiKey: string, options: Partial<LLMApiConfig> = {}): LLMApiClient {
    const config: LLMApiConfig = {
      provider,
      apiKey,
      timeout: 30000,
      maxRetries: 3,
      rateLimit: 60, // 60 requests per minute
      ...options
    };

    const clientKey = `${provider}-${apiKey.slice(-8)}`;
    
    if (!this.clients.has(clientKey)) {
      this.clients.set(clientKey, new LLMApiClient(config));
    }

    return this.clients.get(clientKey)!;
  }

  static getModelMapping(): Record<string, { provider: 'openai' | 'anthropic'; model: string }> {
    return {
      'gpt-4': { provider: 'openai', model: 'gpt-4' },
      'gpt-4-turbo': { provider: 'openai', model: 'gpt-4-turbo-preview' },
      'claude-3-opus': { provider: 'anthropic', model: 'claude-3-opus-20240229' },
      'claude-3-sonnet': { provider: 'anthropic', model: 'claude-3-sonnet-20240229' },
      'claude-3-haiku': { provider: 'anthropic', model: 'claude-3-haiku-20240307' }
    };
  }
}

// ---------------------------------------------------------------------------
// Enhanced Judge Engine with Real API Integration
// ---------------------------------------------------------------------------

/** Judge request settings; each one omitted falls back to the documented default, never a supplied one. */
export interface JudgeRequestSettings {
  model: string;
  temperature: number;
  maxTokens: number;
}

const DEFAULT_JUDGE_REQUEST_SETTINGS: Readonly<JudgeRequestSettings> = Object.freeze({ model: 'claude-3-sonnet', temperature: 0.1, maxTokens: 1000 });

export class ProductionLLMJudgeEngine {
  private clients: Map<string, LLMApiClient> = new Map();
  private totalCost = 0;
  private totalRequests = 0;
  private totalAttempts = 0;
  private failedRequests = 0;

  constructor(
    private openaiApiKey?: string,
    private anthropicApiKey?: string
  ) {}

  async callJudgeModel(prompt: string, settings: Partial<JudgeRequestSettings> = {}): Promise<string> {
    const { model, temperature, maxTokens } = { ...DEFAULT_JUDGE_REQUEST_SETTINGS, ...definedOnly(settings) };
    if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) throw new Error(`Invalid judge temperature: ${temperature}`);
    if (!Number.isInteger(maxTokens) || maxTokens < 1) throw new Error(`Invalid judge maxTokens: ${maxTokens}`);
    const modelMapping = JudgeModelFactory.getModelMapping();
    const modelConfig = modelMapping[model];
    
    if (!modelConfig) {
      throw new Error(`Unsupported judge model: ${model}`);
    }

    const client = this.getClient(modelConfig.provider);
    
    const request: LLMRequest = {
      model: modelConfig.model,
      prompt,
      temperature,
      maxTokens,
      requestId: randomUUID()
    };

    let response: LLMResponse;
    try {
      response = await client.request(request);
    } catch (error) {
      // Failed attempts are counted; they returned no usage, so no cost is invented for them.
      this.failedRequests += 1;
      if (error instanceof LLMApiRequestError) this.totalAttempts += error.attempts;
      throw error;
    }

    // Track usage
    this.totalCost += response.cost;
    this.totalRequests += 1;
    this.totalAttempts += response.attempts;

    return response.text;
  }

  private getClient(provider: 'openai' | 'anthropic'): LLMApiClient {
    const clientKey = provider;
    
    if (!this.clients.has(clientKey)) {
      let apiKey: string;
      
      if (provider === 'openai') {
        apiKey = this.openaiApiKey || process.env.OPENAI_API_KEY || '';
      } else {
        apiKey = this.anthropicApiKey || process.env.ANTHROPIC_API_KEY || '';
      }

      if (!apiKey) {
        throw new Error(`No API key provided for ${provider}`);
      }

      const client = JudgeModelFactory.createClient(provider, apiKey, {
        rateLimit: 30, // Conservative rate limit
        maxRetries: 2
      });
      
      this.clients.set(clientKey, client);
    }

    return this.clients.get(clientKey)!;
  }

  /**
   * Get usage statistics
   */
  getUsageStats(): { totalCost: number; totalRequests: number; averageCostPerRequest: number; totalAttempts: number; failedRequests: number } {
    return {
      totalCost: this.totalCost,
      totalRequests: this.totalRequests,
      averageCostPerRequest: this.totalRequests > 0 ? this.totalCost / this.totalRequests : 0,
      totalAttempts: this.totalAttempts,
      failedRequests: this.failedRequests
    };
  }

  /**
   * Reset usage tracking
   */
  resetUsageStats(): void {
    this.totalCost = 0;
    this.totalRequests = 0;
    this.totalAttempts = 0;
    this.failedRequests = 0;
  }
}

function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
