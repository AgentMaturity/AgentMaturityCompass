import { stepUsage, type LoopLlm } from "../agent/stepRunner.js";
import type { CredentialsService } from "../credentials/credentialsService.js";
import { redactingSessionFor } from "../dataflow/redactingSession.js";
import type { PinnedRoute } from "../llm/adapter/adapterRegistry.js";
import { containsCredential, scrubCredential } from "../llm/adapter/credentialGuard.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import { readEventPayload } from "../session/eventPayload.js";
import type { SessionOpenParams } from "../session/sessionApiTypes.js";
import { SessionService } from "../session/sessionService.js";
import { sha256Hex } from "../utils/hash.js";
import { NativeMcpSamplingRefused } from "./nativeMcpServerSampling.js";

const MAX_RESPONSE_BYTES = 16_384;

interface SamplingModel {
  readonly parent: SessionService;
  readonly identity: SessionOpenParams;
  readonly route: PinnedRoute;
  readonly credentials: CredentialsService;
  readonly params: (maxTokens: number) => Record<string, unknown>;
  readonly makeRuntime: (session: SessionService, credentials: CredentialsService) => LoopLlm;
}

function scrub(text: string, secret: string | null): string {
  return redactSecrets(scrubCredential(text, secret), () => "[REDACTED]").redacted;
}

function sampledSession(parent: SessionService, redact: (text: string) => string): SessionService {
  const service = redactingSessionFor(new SessionService(parent.workspace));
  return new Proxy(service, {
    get(target, key, receiver) {
      if (key === "recordAssistantBlock") return (block: Parameters<SessionService["recordAssistantBlock"]>[0]) => {
        const text = typeof block.content === "string" ? block.content : block.content.toString("utf8"), content = redact(text);
        // HP-53: a signature covers the original text; redacted text keeps none, so it is never sent back as signed.
        const { anthropic, ...rest } = block;
        return target.recordAssistantBlock(content === text && anthropic !== undefined ? { ...rest, anthropic, content } : { ...rest, content });
      };
      return Reflect.get(target, key, receiver);
    }
  });
}

function checkApprovedText(session: SessionService, id: string, approved: string): void {
  const row = session.readEvents().find(event => event.id === id);
  const recorded = row && readEventPayload(session.workspace, row);
  if (!row || !recorded || recorded.status !== "ok" || sha256Hex(recorded.bytes) !== row.payload_sha256 || recorded.bytes.toString("utf8") !== approved) {
    throw new NativeMcpSamplingRefused("Workspace redaction changed the approved text. No sampling request was sent.");
  }
}

async function finishSample(call: ReturnType<LoopLlm["prepare"]>, redact: (text: string) => string, secret: string | null) {
  let bytes = 0;
  for await (const chunk of call.stream()) {
    if (chunk.type === "block-start" && chunk.blockKind === "tool_use") {
      throw new NativeMcpSamplingRefused("The sampling model attempted a tool call.");
    }
    if (chunk.type === "text-delta" || chunk.type === "thinking-delta") {
      bytes += Buffer.byteLength(chunk.text);
      if (bytes > MAX_RESPONSE_BYTES) throw new NativeMcpSamplingRefused("The sampling response exceeded the text limit.");
    }
  }
  const settled = call.settled;
  const finish = settled?.assembly.finishReason?.kind;
  if (!settled || (finish !== "stop" && finish !== "max_tokens") || settled.assembly.blocks.some(block => block.blockKind === "tool_use")) {
    throw new NativeMcpSamplingRefused("The model did not return a completed sampling text response.");
  }
  const output = settled.assembly.blocks.flatMap(({ block }) => block?.kind === "text" ? [block.text] : []).join("");
  const text = redact(output);
  if (text === "" || Buffer.byteLength(text) > MAX_RESPONSE_BYTES || containsCredential(text, secret)) {
    throw new NativeMcpSamplingRefused("The model did not return sampling text that can be shared.");
  }
  return { text, stopReason: finish === "stop" ? "endTurn" as const : "maxTokens" as const,
    headerEventId: call.headerEventId, outcomeEventId: settled.outcomeEventId };
}

/** A normally signed model call with no access to the parent's conversation or live-output channel. */
export function samplingModel({ parent, identity, route, credentials, params, makeRuntime }: SamplingModel) {
  const currentSecret = () => route.credentialRef === null ? null : credentials.resolve(route.credentialRef);
  return {
    redact: (text: string) => scrub(text, currentSecret()),
    async send(text: string, maxTokens: number, signal: AbortSignal, serverId: string, callId: string, redactServer = (value: string) => value) {
      parent.assertWritable();
      signal.throwIfAborted();
      const secret = currentSecret();
      if (containsCredential(text, secret)) throw new NativeMcpSamplingRefused("The approved sampling text contains a current model credential.");
      // The same freshly resolved value is used for dispatch and output scrubbing, even if credentials rotate meanwhile.
      const requestCredentials: CredentialsService = { resolve: () => secret, describe: ref => credentials.describe(ref),
        set: (ref, value) => credentials.set(ref, value), unset: ref => credentials.unset(ref) };
      const redact = (value: string) => scrub(redactServer(value), secret);
      const session = sampledSession(parent, redact);
      session.open({ ...identity, sessionId: callId, compositionDigest: sha256Hex(`mcp-sampling:${parent.sessionId}:${serverId}`) });
      return runSamplingChild(session, signal, async () => {
        const systemPromptEventId = session.recordSystemPrompt("").eventId;
        checkApprovedText(session, session.recordUserMessage(text).eventId, text);
        session.startStep();
        let call: ReturnType<LoopLlm["prepare"]> | undefined;
        let stopReason = "error";
        try {
          call = makeRuntime(session, requestCredentials).prepare({ pinned: route, providerId: route.providerId, model: route.model,
            systemPromptEventId, params: params(maxTokens), tools: null, signal });
          const result = await finishSample(call, redact, secret);
          stopReason = result.stopReason;
          return { ...result, model: route.model, modelSessionId: session.sessionId };
        } finally { session.endStep({ stopReason, usage: stepUsage(call?.settled?.assembly.usage ?? null) }); }
      });
    }
  };
}

async function runSamplingChild<T extends { readonly stopReason: "endTurn" | "maxTokens" }>(session: SessionService, signal: AbortSignal,
  run: () => Promise<T>): Promise<T> {
  let turnOpen = false;
  let reason: "complete" | "max_tokens" | "error" = "error";
  try {
    session.startTurn({ trigger: "user" });
    turnOpen = true;
    const result = await run();
    reason = result.stopReason === "maxTokens" ? "max_tokens" : "complete";
    return result;
  } finally { closeSamplingChild(session, turnOpen, reason, signal.aborted); }
}

function closeSamplingChild(session: SessionService, turnOpen: boolean, reason: "complete" | "max_tokens" | "error", cancelled: boolean): void {
  try {
    if (turnOpen) {
      session.endTurn(cancelled ? { reason: "cancelled", cause: { kind: "disposed" } } : { reason });
      session.sealTurn();
    }
    session.close({ reason: cancelled ? "mcp_sampling_cancelled" : reason === "error" ? "mcp_sampling_failed" : "completed" });
  } catch (error) {
    session.disposeWithoutClosing();
    throw error;
  }
}
