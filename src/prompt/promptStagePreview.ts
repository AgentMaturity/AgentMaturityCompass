import { z } from "zod";
import { openAgentSession } from "../agent/agentSession.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import type { TraceReviewCredential } from "../casebooks/traceReviewIdentity.js";
import { personaRefusal, PERSONA_REFUSAL_TEXT } from "../evolve/evolvePatch.js";
import { AdapterRegistry } from "../llm/adapter/adapterRegistry.js";
import type { LiveTextPreviewEvent } from "../llm/adapter/liveTextPreview.js";
import { LlmRuntime } from "../llm/adapter/llmRuntime.js";
import {
  fetchTransport,
  type HttpTransport,
} from "../llm/adapter/transport.js";
import { createOllamaRoute } from "../llm/providers/ollamaRoute.js";
import { checkScopedEgress } from "../residency/checkEgress.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { amcVersion } from "../version.js";
import {
  pinPromptStage,
  promptStageOperator,
  type PromptStagePin,
} from "./promptStages.js";

const limits = z
  .object({
    model: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/),
    port: z.number().int().min(1).max(65535),
    maxTokens: z.number().int().min(1).max(512),
    timeoutMs: z.number().int().min(500).max(60000),
    event: z.string().regex(/^[0-9a-f]{64}$/),
    prompt: z.string().trim().min(1).max(4096),
  })
  .strict();
export type StagePreviewInput = z.input<typeof limits>;
type StagePreviewRecord = Omit<PromptStagePin, "systemMessage"> & {
  sessionId: string;
  model: string;
};
export type StagePreviewOutput =
  | { kind: "started"; pin: StagePreviewRecord }
  | LiveTextPreviewEvent;

async function localModelMetadata(
  url: string,
  init: RequestInit,
  limit: number
) {
  const response = await fetch(url, {
    ...init,
    redirect: "error",
    credentials: "omit",
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error("Local model metadata unavailable.");
  }
  const reader = response.body.getReader(),
    chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw Error("Local model metadata exceeds its limit.");
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } finally {
    await reader.cancel();
  }
}

/** One tool-free native turn using an explicit local model; no caller-controlled URL, bearer, redirects, or retries. */
export async function previewPromptStage(
  workspace: string,
  credential: TraceReviewCredential,
  agent: string,
  stage: string,
  raw: StagePreviewInput,
  signal: AbortSignal,
  emit: (output: StagePreviewOutput) => void
) {
  const input = limits.parse(raw);
  const signer = promptStageOperator(workspace, credential);
  const pin = pinPromptStage(workspace, credential, agent, stage);
  if (pin.event !== input.event)
    throw Error("Prompt stage changed. Reopen its reviewed event.");
  if (/(?:[-:]cloud)(?:$|:)/i.test(input.model))
    throw Error("Choose an installed local model.");
  const refusal = personaRefusal(workspace, agent, input.prompt);
  if (refusal) throw Error(PERSONA_REFUSAL_TEXT[refusal]);
  const baseUrl = "http://127.0.0.1:" + input.port;
  const registry = new AdapterRegistry();
  const route = createOllamaRoute({
    baseUrl,
    model: input.model,
    retry: { mode: "normal", maxRetries: 0 },
  });
  registry.register(route);
  const abort = new AbortController();
  const current = () => {
    if (signal.aborted || abort.signal.aborted)
      throw Error("Prompt preview stopped.");
    if (promptStageOperator(workspace, credential) !== signer)
      throw Error("Prompt preview authority changed.");
  };
  current();
  const transport: HttpTransport = async (request) => {
    current();
    if (
      request.url !== baseUrl + "/api/chat" ||
      request.redirect !== "error" ||
      request.headers.authorization
    )
      throw Error("Unexpected preview route.");
    const combined = AbortSignal.any([
      abort.signal,
      signal,
      ...(request.signal ? [request.signal] : []),
    ]);
    const authorize = (url: string) => {
      current();
      checkScopedEgress(workspace, "provider", url, {
        agentId: agent,
        purpose: "managed-stage-preview",
      });
    };
    const metadataSignal = AbortSignal.any([
      combined,
      AbortSignal.timeout(5000),
    ]);
    const statusUrl = baseUrl + "/api/status",
      showUrl = baseUrl + "/api/show";
    authorize(statusUrl);
    const status = await localModelMetadata(
      statusUrl,
      { signal: metadataSignal },
      4096
    );
    z.object({ cloud: z.object({ disabled: z.literal(true) }) }).parse(status);
    authorize(showUrl);
    const metadata = await localModelMetadata(
      showUrl,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: input.model }),
        signal: metadataSignal,
      },
      256 * 1024
    );
    z.object({
      details: z.object({ format: z.string().min(1) }),
      remote_model: z.never().optional(),
      remote_host: z.never().optional(),
    }).parse(metadata);
    authorize(request.url);
    const response = await fetchTransport({ ...request, signal: combined });
    return {
      ...response,
      body: (async function* () {
        let bytes = 0;
        for await (const chunk of response.body) {
          bytes += chunk.byteLength;
          if (bytes > 256 * 1024) {
            abort.abort();
            throw Error("Prompt preview response exceeded the byte limit.");
          }
          yield chunk;
        }
      })(),
    };
  };
  const credentials = new LocalCredentialsService({
    projectDir: workspace,
    includeDotenv: false,
    watch: false,
    needs: [route.credentialRef],
  });
  const policy = {
    surface: "managed-stage-preview",
    event: pin.event,
    packSha256: pin.packSha256,
    agent,
    stage,
    model: input.model,
    provider: "ollama",
    baseUrl,
    maxTokens: input.maxTokens,
    maxSteps: 1,
    tools: "none",
  };
  let session: ReturnType<typeof openAgentSession> | undefined;
  const stop = () => {
    if (abort.signal.aborted) return;
    abort.abort();
    session?.cancel(
      { kind: "hook", reason: "managed prompt preview stopped" },
      "prompt-stage-preview"
    );
  };
  const timer = setTimeout(stop, input.timeoutMs);
  const authTimer = setInterval(() => {
    try {
      current();
    } catch {
      stop();
    }
  }, 500);
  signal.addEventListener("abort", stop, { once: true });
  try {
    session = openAgentSession({
      workspace,
      agentId: agent,
      systemPrompt: pin.systemMessage,
      fixedContext: true,
      tools: "none",
      maxSteps: 1,
      harnessVersion: amcVersion,
      compositionDigest: sha256Hex(canonicalize(policy)),
      policyDigest: pin.packSha256,
      route: {
        providerId: route.providerId,
        model: input.model,
        params: { max_tokens: input.maxTokens },
      },
      makeLlm: (writer) =>
        new LlmRuntime({
          session: writer,
          credentials,
          registry,
          transport,
          onLiveText: (fragment) => {
            try {
              current();
              emit(fragment);
            } catch {
              stop();
            }
          },
        }),
    });
    current();
    const identity: StagePreviewRecord = {
      event: pin.event,
      stage,
      agent,
      packId: pin.packId,
      packSha256: pin.packSha256,
      sessionId: session.sessionId,
      model: input.model,
    };
    emit({ kind: "started", pin: identity });
    const outcome = await session.prompt(input.prompt);
    if (promptStageOperator(workspace, credential) !== signer)
      throw Error("Prompt preview authority changed.");
    if (abort.signal.aborted || signal.aborted)
      return { ...identity, state: "stopped" as const };
    current();
    if (!outcome.ok || outcome.turnEndReason !== "complete")
      return { ...identity, state: "failed" as const };
    return { ...identity, state: "completed" as const };
  } finally {
    clearTimeout(timer);
    clearInterval(authTimer);
    signal.removeEventListener("abort", stop);
    try {
      await session?.close();
    } finally {
      await credentials.close();
    }
  }
}
