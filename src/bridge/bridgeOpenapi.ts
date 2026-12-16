import { inferenceOperation } from "../gateway/inferenceEndpoint.js";
import { BRIDGE_MODEL_ENDPOINTS, providerDisplayName, type BridgeRequestKind } from "./bridgeModelRouter.js";
import { ACS_GUARDIAN_PATH, CODEX_OBSERVE_PATH, SESSION_HOOK_PATH } from "./leasedHookPaths.js";

const requests: Record<BridgeRequestKind, string> = {
  chat_completions: "chat completions", messages: "messages", responses: "responses",
  batches: "batch submission", embeddings: "embeddings", images: "image generation", audio: "speech generation",
  generate_content: "content generation"
};
const object = { type: "object" };
const field = { type: "string", minLength: 1 };
const json = (schema: object) => ({ required: true, content: { "application/json": { schema } } });
const security = [{ leaseToken: [] }];
export const reportingPermission = "Use a dedicated bridge:report lease. For compatibility a gateway:llm lease with a wildcard model (*) can also submit reports.";
const refusal = {
  "400": { description: "Check the request body." },
  "401": { description: "Supply a valid AMC lease." },
  "403": { description: "The request is outside the allowed scope or policy." },
  "429": { description: "Request limit reached." }
};

function hook(summary: string, access: string, responses: Record<string, { description: string }>, parameters?: object[]) {
  return { post: {
    summary, description: "Loopback only. " + access, tags: ["hooks"], security,
    ...(parameters ? { parameters } : {}), requestBody: json(object), responses: { ...responses, ...refusal }
  } };
}

/** The same paths are served through the Studio listener and the standalone Bridge. */
export function bridgeOperations() {
  const models = Object.fromEntries(BRIDGE_MODEL_ENDPOINTS.map(({ provider, requestKind, path }) => {
    const route = path.slice("/bridge".length);
    const operation = inferenceOperation(route);
    const parameters = provider === "gemini" ? [{ name: "model", in: "path", required: true, schema: { ...field, pattern: "^[^/:]+$" } }] : [];
    return [path, { post: {
      summary: providerDisplayName(provider) + " " + requests[requestKind], tags: ["model"], security,
      description: operation
        ? `Allow ${operation} in the signed prompt policy under allowedNonChatOperations. Use a fresh gateway:inference lease for ${route} and one exact model. Send bounded non-streaming JSON through Studio Bridge. Output content is unchecked. Required text validation blocks this operation.`
        : "Send provider JSON with a gateway:llm lease for the selected model and gateway route. The configured upstream receives the request. Check that destination and its costs first.",
      ...(parameters.length ? { parameters } : {}),
      requestBody: json(requestKind === "chat_completions" ? { $ref: "#/components/schemas/BridgeChatRequest" } : object),
      responses: { "200": { description: "Upstream response in the selected format." }, ...refusal,
        "503": { description: "Bridge settings or upstream unavailable." } }
    } }];
  }));
  return {
    ...models,
    "/bridge/health": { get: {
      summary: "Check Bridge liveness", tags: ["system"], security: [],
      responses: { "200": { description: "The listener is running. This check does not contact a model." } }
    } },
    "/bridge/lease/verify": { post: {
      summary: "Check a gateway lease", tags: ["leases"], security: [],
      description: "Pass the private gateway:llm token in the JSON body. Keep credentials out of logs. A valid token still has route and model limits.",
      requestBody: json({ type: "object", required: ["token"], properties: { token: { ...field, writeOnly: true } } }),
      responses: { "200": { description: "Lease metadata and restrictions." }, ...refusal }
    } },
    "/bridge/evidence": { post: {
      summary: "Report an application event", tags: ["telemetry"], security,
      description: reportingPermission + " The application supplied this event. It does not establish a supervised process start.",
      requestBody: json({ type: "object", required: ["session_id", "event_type", "payload"],
        properties: { session_id: { type: "string", pattern: "^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$" }, event_type: field, payload: {},
          complete: { type: "boolean", default: false, description: "Seal this reporting session after storing its last event." } } }),
      responses: { "200": { description: "Self-report stored." }, ...refusal }
    } },
    [ACS_GUARDIAN_PATH]: hook("Ask the ACS guardian for a decision", "Requires hook:control and a JSON-RPC request.",
      { "200": { description: "ACS decision or protocol error." } }),
    [CODEX_OBSERVE_PATH]: hook("Receive an observation from the Codex hook", "Requires hook:observe. Session reports remain self-reported. This hook cannot approve or block an action.",
      { "200": { description: "A previous receipt was returned." }, "201": { description: "Observation recorded." } }),
    [SESSION_HOOK_PATH]: hook("Record a session self-report", "Requires hook:observe. A session report carries no independent verification.",
      { "201": { description: "Session self-report recorded." } },
      [{ in: "header", name: "x-amc-hook-provider", required: false, description: "Send codex for Codex. Omitting this header attributes the report to Claude Code. Any other value is refused.",
        schema: { type: "string", enum: ["claude-code", "codex"], default: "claude-code" } }])
  };
}
