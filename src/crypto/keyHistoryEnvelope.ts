import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { z } from "zod";
import { KEY_PURPOSES, type KeyPurpose } from "../trust/keyPurposes.js";
import { canonicalize, isCanonicalSignatureBase64 } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { verifyKeyHistoryEntries, type KeyHistoryEntry } from "./keyHistoryChain.js";
import { canonicalSigningKey } from "../keys/algorithmPolicy.js";

export const KEY_HISTORY_ROLES = ["monitor", "auditor", "lease", "session"] as const;
export type KeyHistoryRole = (typeof KEY_HISTORY_ROLES)[number];
/** v1 histories name a vault role; v2 (P1-08) name a signing purpose. "lease" and "session" are both, and stay v1. */
export type KeyHistorySubject = KeyHistoryRole | KeyPurpose;
const ROLES: readonly string[] = KEY_HISTORY_ROLES;

export interface KeyHistoryEnvelope {
  v: 1 | 2;
  purpose: "amc.key-history";
  role: KeyHistorySubject;
  anchorFingerprint: string;
  revision: number;
  entries: KeyHistoryEntry[];
  signature: string;
}

const fingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);
const entrySchema = z.object({
  createdTs: z.number().int().nonnegative().safe(),
  fingerprint: fingerprintSchema,
  publicKeyPem: z.string().min(1).max(4096),
  entryHash: fingerprintSchema.optional(),
  prevHash: z.union([fingerprintSchema, z.literal("GENESIS")]).optional(),
  source: z.enum(["local", "notary", "imported"]).optional()
}).strict();
const envelopeSchema = z.object({
  v: z.literal(1),
  purpose: z.literal("amc.key-history"),
  role: z.enum(KEY_HISTORY_ROLES),
  anchorFingerprint: fingerprintSchema,
  revision: z.number().int().positive().safe(),
  entries: z.array(entrySchema).min(1).max(10000),
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/)
}).strict();
const envelopeV2Schema = envelopeSchema.extend({
  v: z.literal(2),
  role: z.enum(KEY_PURPOSES),
  signature: z.string().refine(isCanonicalSignatureBase64, "signature must be canonical base64 of 64 bytes")
}).strict();

// Sign the tagged payload itself, never a digest through signHexDigest or the
// policy/notary signer. Ordinary artifact-digest signatures cannot authorize
// changes to which keys are trusted to sign those artifacts.
const DOMAINS = { 1: "AMC_KEY_HISTORY_ADMISSION_V1\0", 2: "AMC_KEY_HISTORY_ADMISSION_V2\0" } as const;
function payloadBytes(envelope: Omit<KeyHistoryEnvelope, "signature">): Buffer {
  return Buffer.from(DOMAINS[envelope.v] + canonicalize(envelope), "utf8");
}

const versionOf = (subject: KeyHistorySubject): 1 | 2 => ROLES.includes(subject) ? 1 : 2;

// Pure derivation, memoized by the private key's digest (the PEM itself is never kept). Every signing gate derives it.
const publicFromPrivate = new Map<string, string>();
export function publicKeyFromPrivate(privateKeyPem: string): string {
  const digest = sha256Hex(Buffer.from(privateKeyPem, "utf8"));
  const memo = publicFromPrivate.get(digest);
  if (memo !== undefined) return memo;
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Key history requires an Ed25519 role key");
  const publicKeyPem = createPublicKey(key).export({ format: "pem", type: "spki" }).toString();
  if (publicFromPrivate.size >= 64) publicFromPrivate.clear();
  publicFromPrivate.set(digest, publicKeyPem);
  return publicKeyPem;
}

export function validHistoryEntry(entry: unknown): entry is KeyHistoryEntry {
  const parsed = entrySchema.safeParse(entry);
  if (!parsed.success) return false;
  try {
    return canonicalSigningKey(parsed.data.publicKeyPem) !== null
      && sha256Hex(Buffer.from(parsed.data.publicKeyPem, "utf8")) === parsed.data.fingerprint;
  } catch {
    return false;
  }
}

export function sealKeyHistory(
  role: KeyHistorySubject,
  entries: KeyHistoryEntry[],
  privateKeyPem: string,
  revision: number = 1
): KeyHistoryEnvelope {
  const anchor = publicKeyFromPrivate(privateKeyPem);
  const base: Omit<KeyHistoryEnvelope, "signature"> = {
    v: versionOf(role),
    purpose: "amc.key-history",
    role,
    anchorFingerprint: sha256Hex(Buffer.from(anchor, "utf8")),
    revision,
    entries
  };
  const envelope = { ...base, signature: sign(null, payloadBytes(base), privateKeyPem).toString("base64") };
  const checked = verifyKeyHistoryEnvelope(envelope, role, anchor);
  if (!checked.valid) throw new Error(`Cannot seal key history: ${checked.reason}`);
  return envelope;
}

export function verifyKeyHistoryEnvelope(
  value: unknown,
  role: KeyHistorySubject,
  currentPublicKeyPem: string
): { valid: boolean; reason: string | null; envelope: KeyHistoryEnvelope | null } {
  const fail = (reason: string) => ({ valid: false, reason, envelope: null });
  const parsed = versionOf(role) === 1 ? envelopeSchema.safeParse(value) : envelopeV2Schema.safeParse(value);
  if (!parsed.success) return fail(Array.isArray(value) ? "legacy history has no admission signature" : "invalid history envelope");
  const envelope = parsed.data;
  if (envelope.role !== role) return fail("history role mismatch");
  if (envelope.anchorFingerprint !== sha256Hex(Buffer.from(currentPublicKeyPem, "utf8"))) return fail("history anchor mismatch");
  if (envelope.entries.some((entry) => !validHistoryEntry(entry))) return fail("invalid history key or fingerprint");
  if (new Set(envelope.entries.map((entry) => entry.fingerprint)).size !== envelope.entries.length) return fail("duplicate history key");
  if (!envelope.entries.some((entry) => entry.fingerprint === envelope.anchorFingerprint)) return fail("current role key missing from history");
  if (!verifyKeyHistoryEntries(envelope.entries).ok) return fail("history hash chain is invalid");
  const { signature, ...base } = envelope;
  try {
    if (createPublicKey(currentPublicKeyPem).asymmetricKeyType !== "ed25519") return fail("invalid current role key");
    if (!verify(null, payloadBytes(base), currentPublicKeyPem, Buffer.from(signature, "base64"))) return fail("history admission signature is invalid");
  } catch {
    return fail("history admission signature is invalid");
  }
  return { valid: true, reason: null, envelope };
}
