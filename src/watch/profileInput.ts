import { z } from "zod";

export const sampleLimit = 256;
export const minimumSamples = 50;
export const windowMs = 3_600_000;
export const sensitivity = z.enum(["low", "medium", "high"]);
export const thresholds = { low: 3.5, medium: 2.5, high: 1.5 } as const;
export const profileAgentPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
export const sampleLabelPattern = /^[A-Za-z0-9][A-Za-z0-9_:/.-]{0,79}$/;
const profileAgent = z.string().regex(profileAgentPattern);
const label = z.string().regex(sampleLabelPattern);
const sample = z.object({
  eventType: z.enum(["tool_call", "decision", "response", "error", "escalation"]),
  latencyMs: z.number().min(0).max(86_400_000).optional(),
  toolName: label.optional(),
  decision: label.optional()
}).strict();

// Accept the former metadata field but never persist arbitrary caller data.
export const profileInput = z.union([
  sample.extend({ agentId: profileAgent, metadata: z.record(z.string(), z.unknown()).optional() }),
  z.object({ agentId: profileAgent, events: z.array(sample).min(1).max(sampleLimit) }).strict()
]);
export type ProfileSample = z.infer<typeof sample>;

const ticks = z.number().int().nonnegative();
export const profileHistory = z.object({
  format: z.literal("amc.reported-activity.v1"), id: z.literal("samples"), workspaceId: z.string(),
  agentId: profileAgent, sensitivity, updatedAt: ticks, accepted: ticks, truncatedAt: ticks.nullable(),
  samples: z.array(sample.extend({ timestamp: ticks, sequence: ticks.positive() })).max(sampleLimit)
});

export class ProfileError extends Error {
  constructor(readonly status: 400 | 403 | 409, message: string) { super(message); }
}

export function agentName(input: unknown) {
  const id = profileAgent.safeParse(input);
  if (!id.success) throw new ProfileError(400, "Choose a valid agent ID.");
  return id.data;
}

export function readSamples(input: unknown) {
  const parsed = profileInput.safeParse(input);
  if (!parsed.success) throw new ProfileError(400, "Supply an agent ID and one valid sample or a batch of up to 256 samples. Omit personal information.");
  const { agentId, ...rest } = parsed.data;
  const events = "events" in rest ? rest.events : [sample.strip().parse(rest)];
  if (events.some(e => (e.eventType === "tool_call") !== !!e.toolName || (e.decision && e.eventType !== "decision"))) {
    throw new ProfileError(400, "Use toolName only and always for tool calls. A decision label belongs on a decision event.");
  }
  return { agentId, events };
}
