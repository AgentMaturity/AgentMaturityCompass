import { projectPrefix } from "../watch/traceProjection.js";
import { createHash, createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { canonicalize } from "../utils/json.js";
import { readOnlineTargetScope } from "./onlineProjectionEval.js";

const hex = z.string().regex(/^[a-f0-9]{64}$/);
const field = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/)
  .refine((v) => !["constructor", "prototype", "__proto__"].includes(v));
const epoch = z.number().int().safe().nonnegative();
const tag = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const contractSchema = z
  .strictObject({
    schema: z.literal("amc.external-trace-evaluator/v1"),
    evaluator: tag,
    revision: tag,
    signingKeySha256: hex,
    scoreField: field,
    dispositionField: field,
    direction: z.enum(["higher-is-better", "lower-is-better"]),
    minimum: z.number().finite(),
    maximum: z.number().finite(),
    priceScope: z.literal("externally-reported"),
  })
  .refine(
    (v) => v.minimum < v.maximum && v.scoreField !== v.dispositionField,
    "Invalid score range or field mapping."
  );
export const externalTraceSource = z.strictObject({
  eventId: z.string().regex(/^otlp_proj_[0-9a-f]{64}_[0-9a-f]{64}_[0-9a-f]{64}$/),
  eventHash: hex,
  payloadSha256: hex,
  observedMs: epoch,
  leaseId: z.string().min(1).max(192),
});
const envelope = z.strictObject({
  payload: z.strictObject({
    schema: z.literal("amc.external-trace-results/v1"),
    contractSha256: hex,
    workspaceId: tag,
    projectId: tag,
    agentId: z.string().min(1).max(255),
    rows: z
      .array(
        z.strictObject({
          source: externalTraceSource,
          judgedAtMs: epoch,
          result: z.unknown(),
        })
      )
      .max(1000),
  }),
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
});
type Source = z.infer<typeof externalTraceSource>;
export function externalTraceContract(raw: unknown) {
  const contract = contractSchema.parse(raw);
  return { contract, digest: hash(canonicalize(contract)) };
}

export function readExternalTraceResults(input: {
  contract: unknown;
  expectedContract: string;
  results: unknown;
  publicKey: string;
  queue?: { workspace: string; session: string; id: string };
}) {
  const { contract, digest } = externalTraceContract(input.contract);
  if (digest !== hex.parse(input.expectedContract))
    throw new Error("External evaluator contract differs from the expected digest.");
  const key = createPublicKey(input.publicKey);
  if (
    key.asymmetricKeyType !== "ed25519" ||
    hash(key.export({ format: "der", type: "spki" })) !== contract.signingKeySha256
  )
    throw new Error("External scorer public key differs from the contract.");
  const { payload, signature } = envelope.parse(input.results);
  if (
    payload.contractSha256 !== digest ||
    !verify(null, Buffer.from(canonicalize(payload)), key, Buffer.from(signature, "base64"))
  )
    throw new Error("External scorer signature or evaluator digest refused.");
  const byId = new Map(payload.rows.map((r) => [r.source.eventId, r]));
  if (byId.size !== payload.rows.length) throw new Error("External results repeat a source.");
  const scope = { workspaceId: payload.workspaceId, agentId: payload.agentId, projectId: payload.projectId };
  const prefix = projectPrefix(scope.workspaceId, scope);
  if (
    payload.rows.some(
      ({ source }) => !source.eventId.startsWith(prefix) || !source.eventId.endsWith("_" + source.payloadSha256)
    )
  )
    throw new Error("External result identity differs from the declared scope or payload.");
  let targets: Source[] = payload.rows.map((r) => r.source);
  let jobId: string | null = null,
    populationDigest: string | null = null,
    liveSources: Set<string> | null = null;
  const queue = input.queue;
  const capture = () => readOnlineTargetScope(queue!.workspace, queue!.session, queue!.id);
  if (queue) {
    const job = capture();
    if (canonicalize(job.scope) !== canonicalize(scope))
      throw new Error("Results and queued job have different scopes.");
    targets = job.targets.map((t) =>
      externalTraceSource.parse({
        eventId: t.eventId,
        eventHash: t.eventHash,
        payloadSha256: t.payloadSha256,
        leaseId: t.leaseId,
        observedMs: t.observedMs,
      })
    );
    const sourceIds = new Set(targets.map((t) => t.eventId));
    if (payload.rows.some((r) => !sourceIds.has(r.source.eventId)))
      throw new Error("Scorer returned a source outside the selected queue.");
    jobId = queue.id;
    populationDigest = job.populationDigest;
    liveSources = job.live;
  }
  const counts = { scored: 0, invalid: 0, unavailable: 0, refused: 0 };
  const outcomes = targets.map((source) => {
    const actual = byId.get(source.eventId);
    let disposition: keyof typeof counts = "unavailable",
      score: number | null = null;
    let reason = "no result for selected source";
    if (actual && canonicalize(actual.source) !== canonicalize(source))
      throw new Error("External result points to a different evidence revision.");
    if (liveSources && !liveSources.has(source.eventId)) {
      disposition = "refused";
      reason = "verified source unavailable";
    } else if (actual) {
      const parsed = z.record(z.string(), z.unknown()).safeParse(actual.result);
      const record = parsed.success ? parsed.data : {};
      const state = record[contract.dispositionField],
        value = record[contract.scoreField];
      const mapped =
        parsed.success &&
        Object.keys(record).every((k) => k === contract.dispositionField || k === contract.scoreField);
      if (!mapped || actual.judgedAtMs < source.observedMs || actual.judgedAtMs > Date.now()) {
        disposition = "invalid";
        reason = "invalid field mapping or judgment time";
      } else if ((state === "unavailable" || state === "refused") && (value === null || value === undefined)) {
        disposition = state;
        reason = state === "unavailable" ? "scorer reported missing label" : "scorer refused the judgment";
      } else if (
        state === "scored" &&
        typeof value === "number" &&
        Number.isFinite(value) &&
        value >= contract.minimum &&
        value <= contract.maximum
      ) {
        disposition = "scored";
        score = value;
        reason = "within declared score bounds";
      } else {
        disposition = "invalid";
        reason = "disposition or score outside the contract";
      }
    }
    counts[disposition]++;
    return { source, judgedAtMs: actual?.judgedAtMs ?? null, disposition, score, reason };
  });
  return {
    schema: "amc.external-trace-evaluation-report/v1",
    contractSha256: digest,
    scorerKeySha256: contract.signingKeySha256,
    evaluator: contract.evaluator,
    revision: contract.revision,
    direction: contract.direction,
    scoreBounds: [contract.minimum, contract.maximum],
    source: queue ? "verified-queue" : "scorer-declared",
    scope,
    jobId,
    populationDigest,
    resultsSha256: hash(canonicalize(payload)),
    localDispatchCostUsd: 0,
    externalCostUsd: null,
    counts,
    outcomes,
  };
}
