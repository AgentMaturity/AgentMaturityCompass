// The activation evidence reference lives here so that openapi.ts, which is over its line cap, does not grow.
export function onboardingActivationEvidenceRefSchema() {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      eventId: { type: "string" },
      eventType: { type: "string", enum: ["llm_request", "tool_action", "audit", "turn/seal"] },
      receiptId: { type: "string", nullable: true, description: "Null when the proof is a sealed turn of a native session, which has no ledger receipt." },
      receiptSha256: { type: "string", nullable: true, pattern: "^[a-f0-9]{64}$" },
      observedAt: { type: "string", format: "date-time" },
      source: { type: "string", enum: ["gateway", "hook", "hook_control", "toolhub", "native_session"] },
      studioPath: { type: "string", pattern: "^/console/evidence\\?" },
      sessionId: { type: "string", description: "The native session whose sealed turn is the proof (source native_session only)." },
      sealEventId: { type: "string", description: "The turn seal row of that session (source native_session only)." },
      standIn: { type: "boolean", description: "True when a sealed native turn recorded the built-in stand-in provider." },
      sealEventHash: { type: "string", pattern: "^[a-f0-9]{64}$", description: "The hash of that seal row (source native_session only)." },
    },
    required: ["eventId", "eventType", "receiptId", "receiptSha256", "observedAt", "source", "studioPath"],
  };
}
