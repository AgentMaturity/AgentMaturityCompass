import { createPublicKey } from "node:crypto";
import { z } from "zod";
import { sha256HexSchema as hash } from "../contracts/v1/common.js";
import { receiptV1Schema } from "../contracts/v1/receipt.js";
import { verifySessionExport, type SessionExport } from "../evidence/sessionExport.js";
import { verifyWithKey } from "../keys/algorithmPolicy.js";
import { sha256Hex } from "../utils/hash.js";
import { assertNoDuplicateJsonKeys, parseCanonicalJson } from "../utils/json.js";
import { INTOTO_PAYLOAD_TYPE, verifyDsse } from "./dsse.js";
import {
  collectPortableRows, encodePortable, portableLabel, portableProjection, portableTrace,
  RECEIPT_PREDICATE, type readPortableSource
} from "./portableSession.js";
import { INTOTO_STATEMENT_TYPE } from "./statement.js";

const commitment = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const label = z.string().regex(portableLabel);
// Extract only the variables needed to rebuild the exact profile. Compare every signed field below.
const projection = z.object({
  signature: z.string().regex(/^[\w-]{86}$/),
  cnf: z.object({ jwk: z.strictObject({ kty: z.literal("OKP"), crv: z.literal("Ed25519"), x: z.string().regex(/^[\w-]{43}$/) }) }),
  origin: z.object({ source_event_id: hash }), iat: z.number().int().min(1700000000),
  model: z.strictObject({ provider: label, model_id: label }),
  policy: z.object({ version: z.string(), bundle_hash: commitment }),
  runtime: z.object({ measurement: commitment }),
  build_provenance: z.object({ digest: commitment })
});
const file = z.strictObject({
  kind: z.literal("amc.portable-session"), v: z.literal(1), artifactKeyId: hash, eventCount: z.number().int().positive(),
  trace: z.custom<Record<string, unknown>>(value => value !== null && typeof value === "object" && !Array.isArray(value)), receipts: z.array(z.unknown())
});
const receiptStatement = z.strictObject({
  _type: z.literal(INTOTO_STATEMENT_TYPE), predicateType: z.literal(RECEIPT_PREDICATE),
  subject: z.tuple([z.strictObject({ name: z.literal("amc-receipt"), digest: z.strictObject({ sha256: hash }) })]),
  predicate: z.strictObject({
    version: z.union([z.literal(1), z.literal(2)]), kind: receiptV1Schema.shape.kind,
    session: hash, monitor: hash, index: z.number().int().nonnegative(), eventHash: hash, bodySha256: hash
  })
});

function document(bytes: Buffer): unknown {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text).equals(bytes)) throw new Error("Invalid UTF-8");
  const value: unknown = JSON.parse(text);
  assertNoDuplicateJsonKeys(text);
  return value;
}

type Source = ReturnType<typeof readPortableSource>;

/** A native v1 bundle carries monitor keys only. Separate receipt signatures require the original workspace. */
export function readPortableBundle(bytes: Buffer, monitor: string): Source {
  const bundle = document(bytes);
  const verified = verifySessionExport({ bundle, expectedMonitorFingerprint: monitor });
  if (!verified.ok || !verified.monitorPublicKeyPem) throw new Error("Unverified source bundle");
  return { monitorPem: verified.monitorPublicKeyPem, inputs: collectPortableRows((bundle as SessionExport).rows, [], monitor) };
}

export class InvalidPortableSignature extends Error {}

export function verifyPortableSession(bytes: Buffer, pin: string, readSource?: () => Source) {
  const doc = file.parse(document(bytes));
  const trace = projection.parse(doc.trace);
  const { signature, ...record } = doc.trace;
  const key = createPublicKey({ key: trace.cnf.jwk, format: "jwk" });
  const pem = key.export({ type: "spki", format: "pem" }).toString();
  const sig = Buffer.from(trace.signature, "base64url");
  const encoded = encodePortable(record);
  if (doc.artifactKeyId !== pin || sha256Hex(pem) !== pin) throw new Error("Wrong artifact key");
  if (sig.toString("base64url") !== signature || !verifyWithKey(encoded, pem, sig)) throw new InvalidPortableSignature();

  const session = trace.origin.source_event_id;
  const keys = new Map([[pin, pem]]);
  const events = new Set<string>();
  const receipts = new Set<string>();
  let monitor: string | undefined;
  const hashes = doc.receipts.map((envelope, index) => {
    const verified = verifyDsse(envelope, INTOTO_PAYLOAD_TYPE, keys);
    if (!verified.ok) {
      if (verified.signatureInvalid) throw new InvalidPortableSignature();
      throw new Error("Malformed envelope or unexpected signing key");
    }
    const { predicate, subject } = receiptStatement.parse(parseCanonicalJson(verified.payload));
    const receipt = subject[0].digest.sha256;
    monitor ??= predicate.monitor;
    if (predicate.index !== index || predicate.session !== session || predicate.monitor !== monitor || monitor === pin ||
        (predicate.kind === "action_state") !== (predicate.version === 2) || events.has(predicate.eventHash) || receipts.has(receipt)) {
      throw new Error("Inconsistent receipt statement");
    }
    events.add(predicate.eventHash);
    receipts.add(receipt);
    return sha256Hex(verified.payload);
  });
  const build = trace.build_provenance.digest;
  const policyDigest = trace.policy.version === "session-open" ? trace.policy.bundle_hash.slice(7) : undefined;
  const expected = portableProjection({ session, model: trace.model, closed: trace.iat, policyDigest }, hashes, pem, build, trace.runtime.measurement);
  if (doc.eventCount < hashes.length || !encoded.equals(encodePortable(expected))) throw new Error("Inconsistent TRACE record");

  // Only after verifying the artifact do we read an explicitly selected source. No paths come from the artifact.
  const source = readSource?.();
  if (source && (source.inputs.monitor === pin || doc.eventCount !== source.inputs.events.length ||
      !encoded.equals(encodePortable(portableTrace(source.inputs, pem, build))))) throw new Error("Source does not match");
  return {
    pem, monitorPem: source?.monitorPem, sessionHash: session, receiptCount: hashes.length,
    sourceVerified: source !== undefined, eventCount: source?.inputs.events.length ?? null
  };
}
