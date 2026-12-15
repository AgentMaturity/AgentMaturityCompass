import { profileAgentPattern, sampleLabelPattern, sampleLimit, minimumSamples, windowMs } from "../watch/profileInput.js";
import { flag, integer, number, object, protectedEndpoints, text, type Paths } from "./protectedOpenapi.js";

const agentId = { ...text, pattern: profileAgentPattern.source };
const label = { ...text, pattern: sampleLabelPattern.source };
const event = {
  eventType: { ...text, enum: ["tool_call", "decision", "response", "error", "escalation"] },
  toolName: label, decision: label, latencyMs: { ...number, minimum: 0, maximum: 86_400_000 }
};
const eventKinds = [
  { properties: { eventType: { enum: ["tool_call"] } }, required: ["toolName"], not: { required: ["decision"] } },
  { properties: { eventType: { enum: ["decision"] } }, not: { required: ["toolName"] } },
  { properties: { eventType: { enum: ["response", "error", "escalation"] } },
    not: { anyOf: [{ required: ["toolName"] }, { required: ["decision"] }] } }
];
const body = { oneOf: [
  { ...object({ agentId, ...event, metadata: { ...object({}), deprecated: true, description: "Ignored. Omit this field." } },
    ["agentId", "eventType"]), oneOf: eventKinds, additionalProperties: false },
  { ...object({ agentId, events: { type: "array", minItems: 1, maxItems: sampleLimit,
    items: { ...object(event, ["eventType"]), oneOf: eventKinds, additionalProperties: false } }
  }, ["agentId", "events"]), additionalProperties: false }
] };

const report = {
  agentId, provenance: { ...text, enum: ["self_reported"] }, state: { ...text, enum: ["empty", "collecting", "ready", "expired"] },
  sampleCount: integer, minimumSamples: { ...integer, enum: [minimumSamples] }, sampleLimit: { ...integer, enum: [sampleLimit] },
  latencySamples: integer, windowMs: { ...integer, enum: [windowMs] }, truncated: flag,
  lastSampleAt: { type: ["integer", "null"] }, historyHash: { type: ["string", "null"] },
  sensitivity: { ...text, enum: ["low", "medium", "high"] }, message: text,
  profile: { ...object({ totalEvents: integer, toolUsageDistribution: object({}), toolSequenceFrequency: object({}),
    decisionDistribution: object({}), avgLatencyMs: number, p95LatencyMs: number, p99LatencyMs: number,
    errorRate: number, escalationRate: number }), type: ["object", "null"] },
  anomaliesDetected: integer,
  anomalies: { type: "array", items: object({ id: text, detectedAt: number, anomalyType: text, description: text, severity: text }) }
};
const data = object(report, Object.keys(report));
const description = "The caller supplies the data. A workspace signature protects the saved record. It cannot establish the accuracy or completeness of reported activity. AMC summarizes the newest 256 samples in the past hour and needs 50 for a profile. An empty alert list gives no assurance of safety. This report does not change the maturity score.";
const responses = {
  "400": { description: "Check the agent ID and submitted fields." },
  "409": { description: "The saved history is unavailable or could not be verified. Check signing access and the workspace clock." }
};

export function profileOperations(): Paths {
  return protectedEndpoints("Reported activity", [
    { method: "POST", path: "/watch/profiler/event", summary: "Record one observation or a batch", nativeIntent: true,
      description: "Use a writable owner session or admin token. Send only non-sensitive labels. AMC sets the receipt time. Use toolName for tool calls and decision for decision labels. Saved revisions remain on disk. " + description,
      body, data: object({ ...report, recorded: flag, eventsAccepted: integer, eventType: text },
        [...Object.keys(report), "recorded", "eventsAccepted"]), responses },
    { method: "GET", path: "/watch/profiler/profile/{agentId}", summary: "Read the last hour of reported activity",
      parameters: { agentId }, description, data, responses },
    { method: "GET", path: "/watch/profiler/anomalies/{agentId}", summary: "Read alerts without adding a test event",
      parameters: { agentId }, description, data, responses }
  ]);
}
