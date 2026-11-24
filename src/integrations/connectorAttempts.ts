import type Database from "better-sqlite3";
import { z } from "zod";
import { verifyHexDigestAny } from "../crypto/keys.js";
import { assertPurposePublicationCurrent, capturePurposePublication } from "../keys/purposePublication.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

const attemptSchema = z.object({
  v: z.literal(1),
  queueId: z.string().regex(/^iq_[0-9a-f]{32}$/),
  generation: z.number().int().nonnegative(),
  round: z.number().int().positive(),
  attempt: z.number().int().positive(),
  targetKey: z.string().regex(/^[0-9a-f]{64}$/),
  subjectId: z.string().max(128).nullable(),
  requestSha256: z.string().regex(/^[0-9a-f]{64}$/),
  startedTs: z.number().int().nonnegative(),
  completedTs: z.number().int().nonnegative(),
  status: z.number().int().min(100).max(599).nullable(),
  error: z.string().regex(/^(TRANSPORT|DELIVERY)_[A-Z_]+$/).nullable(),
  resourceId: z.string().max(64).nullable(),
  outcome: z.enum(["delivered-without-resource", "skipped"]).optional()
}).strict();
type ConnectorAttempt = z.infer<typeof attemptSchema>;
type SignedAttempt = { record_json: string; signature: string };

function verifyAttempt(workspace: string, row: SignedAttempt): ConnectorAttempt {
  if (row.record_json.length > 4096 || row.signature.length > 4096) throw new Error("DELIVERY_ATTEMPT_INVALID");
  const record = attemptSchema.parse(JSON.parse(row.record_json));
  const digest = sha256Hex(canonicalize(record));
  if (!verifyHexDigestAny(digest, row.signature, getPurposeKeyHistory(workspace, "artifact-seal"))) {
    throw new Error("DELIVERY_ATTEMPT_INVALID");
  }
  return record;
}

export function findConnectorResource(workspace: string, db: Database.Database, targetKey: string, subjectId: string | null): string | undefined {
  if (subjectId === null) return undefined;
  const row = db.prepare(`SELECT record_json, signature FROM integration_connector_attempts
    WHERE target_key = ? AND subject_id = ? AND has_resource = 1 ORDER BY rowid DESC LIMIT 1`).get(targetKey, subjectId) as SignedAttempt | undefined;
  if (!row) return undefined;
  const record = verifyAttempt(workspace, row);
  if (record.subjectId !== subjectId || record.targetKey !== targetKey || record.resourceId === null ||
    record.status === null || record.status < 200 || record.status >= 300 || record.error !== null) {
    throw new Error("DELIVERY_ATTEMPT_INVALID");
  }
  return record.resourceId;
}

export function readConnectorAttempt(workspace: string, db: Database.Database, key: Pick<ConnectorAttempt, "queueId" | "generation" | "round" | "attempt" | "targetKey" | "requestSha256">) {
  const row = db.prepare(`SELECT record_json, signature FROM integration_connector_attempts
    WHERE queue_id = ? AND generation = ? AND round = ? AND attempt = ?`).get(key.queueId, key.generation, key.round, key.attempt) as SignedAttempt | undefined;
  if (!row) return null;
  const record = verifyAttempt(workspace, row);
  if (record.targetKey !== key.targetKey || record.requestSha256 !== key.requestSha256 ||
      record.queueId !== key.queueId || record.generation !== key.generation || record.round !== key.round || record.attempt !== key.attempt) {
    throw new Error("DELIVERY_ATTEMPT_INVALID");
  }
  return record;
}

export function prepareConnectorAttemptWriter(workspace: string, db: Database.Database, assertCurrent: () => void) {
  if (process.env.AMC_NO_SIGN === "1") throw new Error("DELIVERY_SIGNING_DISABLED");
  const authority = capturePurposePublication(workspace, "artifact-seal");
  const insert = db.prepare(`INSERT INTO integration_connector_attempts
    (queue_id, generation, round, attempt, target_key, subject_id, has_resource, record_json, signature)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  return async (attempt: Omit<ConnectorAttempt, "v">) => {
    const record = attemptSchema.parse({ v: 1, ...attempt });
    const serialized = canonicalize(record);
    const { signWithPurposeKey } = await import("../keys/purposeProviders.js");
    assertCurrent();
    const signed = await signWithPurposeKey(workspace, "artifact-seal", Buffer.from(sha256Hex(serialized), "hex"), { beforeSign: assertCurrent });
    const signature = signed.signature.toString("base64");
    db.transaction(() => {
      assertCurrent();
      assertPurposePublicationCurrent(workspace, authority, signed);
      insert.run(record.queueId, record.generation, record.round, record.attempt, record.targetKey, record.subjectId,
        record.resourceId === null ? 0 : 1, serialized, signature);
    }).immediate();
  };
}
