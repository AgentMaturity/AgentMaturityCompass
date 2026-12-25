import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type { SessionService } from "../../session/sessionService.js";
import { freezeToolArguments } from "../../tools/toolArguments.js";
import { assertNoDuplicateJsonKeys } from "../../utils/json.js";
import { LlmCapabilityError } from "./providerCapabilities.js";
import type { LlmCallSpec, LlmRuntime, PreparedCall } from "./llmRuntime.js";

type Refusal = "invalid-schema" | "mixed-tools" | "unsupported-route" | "aborted" | "request-refused" | "provider-error" | "invalid-output";

export type StructuredResult = { readonly attempts: number; readonly digests: readonly string[] } & (
  | { readonly ok: true; readonly value: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly reason: Refusal }
);

const NAME = "amc_output";

function decode(raw: string, validate: (value: unknown) => { valid: boolean }) {
  try {
    assertNoDuplicateJsonKeys(raw);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const value = freezeToolArguments(parsed as Record<string, unknown>);
    return validate(value).valid ? value : null;
  } catch {
    return null;
  }
}

/** Offer one native function whose only operation is local schema validation. Never dispatch a tool. */
export async function structuredOutput(runtime: LlmRuntime, session: SessionService, spec: LlmCallSpec,
  schema: Record<string, unknown>): Promise<StructuredResult> {
  const digests: string[] = [];
  const refuse = (reason: Refusal): StructuredResult => ({ ok: false, reason, attempts: digests.length, digests });
  if (spec.tools?.length) return refuse("mixed-tools");
  if (spec.signal?.aborted) return refuse("aborted");
  let parameters: Record<string, unknown>;
  let validate: (value: unknown) => { valid: boolean };
  try {
    parameters = freezeToolArguments(schema);
    if (parameters.type !== "object" || "$async" in parameters) return refuse("invalid-schema");
    validate = new AjvJsonSchemaValidator().getValidator(parameters);
  } catch {
    return refuse("invalid-schema");
  }

  // Pin once. Both requests still go through normal credential, budget, policy and evidence checks.
  let request: LlmCallSpec;
  try {
    const pinned = spec.pinned ?? runtime.pin(spec);
    if (pinned.capabilities?.usage !== "reported-required") return refuse("unsupported-route");
    request = { ...spec, pinned, params: freezeToolArguments(spec.params),
      requiredCapabilities: [...(spec.requiredCapabilities ?? []), "tool-calls"],
      tools: [{ name: NAME, description: "Submit the final answer once as an object matching this schema.", parameters }] };
  } catch {
    return refuse("unsupported-route");
  }

  while (digests.length < 2) {
    if (request.signal?.aborted) return refuse("aborted");
    let call: PreparedCall;
    try {
      call = runtime.prepare(request);
    } catch (error) {
      return refuse(error instanceof LlmCapabilityError ? "unsupported-route" : "request-refused");
    }
    digests.push(call.requestDigest);
    try {
      for await (const _chunk of call.stream()) { /* Only the committed, assembled reply counts. */ }
    } catch {
      return refuse(request.signal?.aborted ? "aborted" : "provider-error");
    }
    const settled = call.settled;
    if (!settled || settled.failure) return refuse("provider-error");
    const { blocks, finishReason } = settled.assembly;
    const calls = blocks.flatMap(({ outcome, block }) =>
      outcome.status === "completed" && block?.kind === "tool_use" ? [block] : []);
    const single = calls.length === 1 && calls[0]?.name === NAME && calls[0].id &&
      finishReason?.kind === "tool_calls" && blocks.filter(block => block.blockKind === "tool_use").length === 1;
    const value = single ? decode(calls[0]!.arguments, validate) : null;
    // Close every recorded function call so retries and later steps have replayable provider history.
    for (const reply of calls) {
      session.recordToolResult({ toolCallId: reply.id, outcome: value ? "OK" : "ERROR", exitCode: null,
        timedOut: false, denied: false, content: value ? "Output accepted." : "Submit one object matching the output schema." });
    }
    if (value) return { ok: true, value, attempts: digests.length, digests };
    // Gemini and Ollama refuse assistant-prefill history. Attribute this automatic input
    // separately, without quoting untrusted prose back as an instruction.
    if (calls.length === 0 && digests.length === 1 && !request.signal?.aborted) {
      const prompt = session.recordUserMessage("[AMC automatic schema retry] Use amc_output once to return a matching object.");
      session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: {
        auditType: "automatic-schema-retry", messageEventId: prompt.eventId, requestHeader: call.headerEventId
      } });
    }
  }
  return refuse("invalid-output");
}
