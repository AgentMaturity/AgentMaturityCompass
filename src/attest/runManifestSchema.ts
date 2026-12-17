import { z } from "zod";
import { STUDIO_TRIAL_CONNECTIONS } from "../llm/studioProviders.js";
import { replyCheck, type ReplyVerdict } from "./replyCheckSchema.js";
export { REPLY_TYPE, checkReservation, checkVerdict, withoutReplyProof } from "./replyCheckSchema.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";

export class UnsupportedRunSummary extends Error {
  readonly code = "UNSUPPORTED_RUN_SUMMARY";
  constructor() {
    super("This early preview record lacks run controls. Export a new summary from the original signed session.");
  }
}

export const runSummaryByteLimit = 4_010_000;

export function readRunSummary(bytes: Uint8Array): unknown {
  if (!bytes.byteLength || bytes.byteLength > runSummaryByteLimit) throw new Error("Choose an AMC signed run file.");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  assertNoDuplicateJsonKeys(text);
  const data: unknown = JSON.parse(text);
  if ((data as { kind?: unknown } | null)?.kind === "amc.signed-run/v1") {
    throw new UnsupportedRunSummary();
  }
  return data;
}

/** Shared by issuance, the CLI and the standalone browser checker. No Node or workspace dependency. */
export const MANIFEST_PAYLOAD = "application/vnd.amc.run-manifest.v2+json";
export const runDigest = z.string().regex(/^[0-9a-f]{64}$/);
const hash = runDigest;
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+:/-]{0,199}$/);
const route = z.strictObject({ providerId: label, model: label });
const namedHash = z.strictObject({ name: label, sha256: hash });
const missing = z.strictObject({ unreadable: label });
const policyDigest = z.union([hash, missing, z.null()]);
const trigger = z.strictObject({
  kind: z.enum(["studio", "human", "service", "user"]), provider: label, subjectSha256: hash
});
const identity = z.strictObject({
  agentId: label, delegateSha256: hash.nullable(), trigger: trigger.nullable(),
  credential: z.enum(["studio-session", "lease-v1", "lease-v2", "not-recorded"]),
  delegationChainDigest: hash.nullable()
});
const harness = z.strictObject({
  digest: hash, workspaceDigest: hash, model: route, fallbackRoutes: z.array(route),
  promptCompositionSha256: hash, providerSettingsSha256: hash, runSettingsSha256: hash,
  tools: z.array(namedHash).nullable(), offeredToolsSha256: hash.nullable(),
  mcpServers: z.union([missing, z.array(z.strictObject({ id: label, scope: label, sha256: hash, pinState: label.nullable() }))]),
  policy: z.strictObject({ actions: policyDigest, approvals: policyDigest, budgets: policyDigest,
    tools: z.union([missing, z.strictObject({ sha256: hash.nullable(), signed: z.boolean() })]),
    compiled: policyDigest, floor: policyDigest, execution: hash.nullable() })
});
const request = route.extend({
  harnessDigest: hash, offeredTools: z.array(namedHash).nullable(), requestSha256: hash, systemPromptSha256: hash, toolSchemaSha256: hash.nullable(),
  reasoningEffort: z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max", "other"]).nullable(),
  settingsSha256: hash, maxTokens: z.number().int().nonnegative().nullable()
});
export const runManifestSchema = z.strictObject({
  schema: z.literal("amc.run-manifest/v2"),
  sessionSha256: hash, monitorFingerprint: hash, sealEventHash: hash,
  sessionRoot: hash, startedAt: z.number().int(), endedAt: z.number().int(), eventCount: z.number().int().positive(),
  identity, harnesses: z.array(harness).min(1), requests: z.array(request).min(1),
  trial: z.strictObject({ reviewDigest: hash, headDigest: hash, answersDigest: hash, packDigest: hash.nullable(),
    approval: z.strictObject({ planDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/), entrySha256: hash, registrySha256: hash,
      approvalRequestSha256: hash }).optional(),
    connection: z.enum(STUDIO_TRIAL_CONNECTIONS), check: replyCheck.optional(),
    // Older files contain untyped block digests. Never infer the role of a block from its position alone.
    replyTextBlock: z.number().int().nonnegative().optional() }).nullable(),
  replies: z.array(hash),
  endings: z.array(z.enum(["complete", "cancelled", "error", "interrupted", "max_steps", "max_tokens", "blocked", "unknown"]))
}).refine(run => {
  const harnesses = new Set(run.harnesses.map(h => h.digest));
  return run.startedAt <= run.endedAt && run.requests.every(row => harnesses.has(row.harnessDigest) &&
    (row.toolSchemaSha256 !== null || row.offeredTools?.length === 0));
}, "The request has inconsistent evidence.").refine(run => !run.trial || (
  run.endings.length === 1 && run.endings[0] === "complete" && run.replies.length > 0 &&
  run.requests.length === 1 && run.requests[0]?.toolSchemaSha256 === null &&
  run.harnesses.length === 1 && run.harnesses[0]?.tools?.length === 0
), "A guided example must record one completed tool-free turn.").refine(run =>
  run.trial?.replyTextBlock === undefined || (!run.trial.check && run.trial.replyTextBlock < run.replies.length),
  "A reply text position must identify a recorded block in a trial without reply checks.").refine(run => !run.trial?.approval || (
  run.trial.connection === "local" && run.requests[0]?.providerId === "ondevice" && run.harnesses[0]?.model.providerId === "ondevice" &&
  run.harnesses[0]?.model.model === run.requests[0].model && run.identity.trigger?.kind === "studio" &&
  run.identity.credential === "studio-session" && typeof run.harnesses[0].policy.compiled === "string"
), "An approved example requires the recorded local provider, signed-in Studio user and compiled policy.");
export type RunManifest = z.infer<typeof runManifestSchema>;
/** Call only after authenticating the record and any attached whole-text proof. */
export function replyFileTarget(run: Pick<RunManifest, "trial" | "replies">, verdict?: Pick<ReplyVerdict, "textDigest"> | null) {
  if (!run.trial || !run.replies.length || !!run.trial.check?.proof !== !!verdict) return;
  const { replyTextBlock } = run.trial;
  if (verdict) {
    if (replyTextBlock !== undefined || (run.replies.length === 1 && run.replies[0] !== verdict.textDigest)) return;
    return { source: "check" as const, digest: verdict.textDigest };
  }
  if (run.trial.check || replyTextBlock === undefined) return;
  const digest = run.replies[replyTextBlock];
  if (digest) return { source: "block" as const, digest };
}

export const fileSchema = z.strictObject({
  kind: z.literal("amc.signed-run/v2"), publicKeyPem: z.string().min(1).max(2048),
  envelope: z.strictObject({ payloadType: z.literal(MANIFEST_PAYLOAD), payload: z.string().max(4_000_000),
    signatures: z.array(z.strictObject({ keyid: hash, sig: z.string().max(256) })).length(1) })
});
