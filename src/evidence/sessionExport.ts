import { z } from "zod";
import { getPublicKeyHistory } from "../crypto/keys.js";
import { hasSealedMetadata, isEncryptedField } from "../ledger/encryption/ledgerCipher.js";
import { openSessionEventStore, resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import type { SessionSealLocation } from "../session/liveSessionSealVerification.js";
import { sessionRootDescriptorSchema } from "../transparency/sessionAnchorSchema.js";
import { buildSessionRootDescriptor, describeSessionRows, verifySeal, verifySessionRows } from "../transparency/sessionRootDescriptor.js";
import { decodeSessionSeal, LEGACY_SESSION_SEAL_WARNING } from "../trust/sessionSealFormat.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

/**
 * One sealed native session as a self-contained signed bundle (SH-TRUST-06), verifiable on another machine with
 * nothing but the file and a monitor-key fingerprint obtained out of band.
 *
 * What travels: the session's rows exactly as stored (each row's `event_hash`, `writer_sig` and session envelope are
 * what the verifier recomputes and checks), the session lifecycle record with its seal, the recomputed root
 * descriptor, and the monitor public keys the rows were signed with. Keys travel only to locate a signer: the verifier
 * admits one only when its sha256 equals the caller's pinned fingerprint, the same discipline as `session verify-proof`
 * (ADR-0007). Spilled payloads are not embedded; a row's `payload_sha256` is inside its hash pre-image, so the bundle
 * commits to them without carrying them. The global `prev_event_hash` chain across sessions cannot be checked from one
 * session's slice and is not claimed; that remains `amc session verify` on the workspace, or `session proof` for an
 * anchored session.
 */
const SESSION_EXPORT_KIND = "amc.session-export";

const rowSchema = z.object({
  id: z.string().min(1), ts: z.number().int(), session_id: z.string().min(1), runtime: z.string(), event_type: z.string().min(1),
  payload_path: z.string().nullable(), payload_sha256: z.string().length(64), payload_inline: z.string().nullable(),
  meta_json: z.string(), prev_event_hash: z.string(), event_hash: z.string().length(64), writer_sig: z.string(),
  canonical_payload_path: z.string().nullable().optional(), canonical_payload_inline: z.string().nullable().optional()
}).passthrough();

const sessionExportSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal(SESSION_EXPORT_KIND),
  sessionId: z.string().min(1),
  exportedTs: z.number().int(),
  descriptor: sessionRootDescriptorSchema,
  record: z.strictObject({
    started_ts: z.number().int(), ended_ts: z.number().int(), runtime: z.string(), binary_path: z.string(), binary_sha256: z.string(),
    session_final_event_hash: z.string().length(64), session_seal_sig: z.string().min(1)
  }),
  rows: z.array(rowSchema).min(1),
  /** Monitor public key PEMs the rows and seal verify against; admitted only by the pinned fingerprint. */
  monitorPublicKeys: z.array(z.string().min(1)).min(1)
});
export type SessionExport = z.infer<typeof sessionExportSchema>;

export class SessionExportError extends Error {
  constructor(readonly sessionId: string, readonly errors: readonly string[]) {
    super(`session ${sessionId} cannot be exported: ${errors.join("; ")}`);
    this.name = "SessionExportError";
  }
}

type ReadRequest = { workspace: string; sessionId: string; trust?: TrustContext; expectedMonitorFingerprint?: string };

/** Local projection and portable export share this read. Rows remain in their stored representation. */
export function readVerifiedSessionSlice(params: ReadRequest) {
  const { workspace, sessionId } = params;
  const store = openSessionEventStore(workspace, resolveSessionStoreBackend(workspace), { readOnly: true });
  let rows: readonly EvidenceEvent[], record: SessionRecord | null;
  try {
    rows = store.readSessionEvents(sessionId);
    record = store.readSessionRecord(sessionId);
  } finally {
    store.close();
  }
  if (record === null || record.ended_ts === null || record.session_final_event_hash === null || record.session_seal_sig === null) {
    // UX-05: say what to run. A chat closed with /exit is left open on purpose so it can be continued (--continue).
    throw new SessionExportError(sessionId, [`it is not sealed, and a .json bundle needs a sealed session. A chat closed with /exit stays open so it can be `
      + `continued. Export it as a page instead, which says it is not sealed and which amc session verify-export and amc-verify check: `
      + `amc session export ${sessionId} --out session-${sessionId.slice(0, 8)}.html`]);
  }
  // The descriptor builder runs every per-row, envelope and seal rule against the workspace's keys and throws otherwise.
  const descriptor = buildSessionRootDescriptor({ workspace, sessionId, rows, record, backend: store.backendId,
    options: { ...(params.trust === undefined ? {} : { trust: params.trust }),
      ...(params.expectedMonitorFingerprint === undefined ? {} : { expectedMonitorFingerprint: params.expectedMonitorFingerprint }) } });
  return { descriptor, rows, record };
}

export function exportSessionBundle(params: ReadRequest): SessionExport {
  const { workspace, sessionId } = params;
  const { descriptor, rows, record } = readVerifiedSessionSlice(params);
  const monitorPublicKeys = getPublicKeyHistory(workspace, "monitor");
  // A keyless v1 verifier cannot open sealed metadata or reconstruct hashes made before a later encryption migration.
  const errors: string[] = [];
  if (rows.some(row => hasSealedMetadata(row.meta_json) || isEncryptedField(row.canonical_payload_inline ?? row.payload_inline)))
    verifySessionRows(monitorPublicKeys, rows, errors);
  if (errors.length) throw new SessionExportError(sessionId, ["A standalone v1 file cannot verify these encrypted rows. For a model run, use --manifest to save a signed summary."]);
  return sessionExportSchema.parse({
    v: 1, kind: SESSION_EXPORT_KIND, sessionId, exportedTs: Date.now(), descriptor,
    record: { started_ts: record.started_ts, ended_ts: record.ended_ts, runtime: record.runtime, binary_path: record.binary_path,
      binary_sha256: record.binary_sha256, session_final_event_hash: record.session_final_event_hash, session_seal_sig: record.session_seal_sig },
    rows: rows.map((row) => ({ ...row })),
    monitorPublicKeys
  });
}

export interface SessionExportVerification {
  readonly ok: boolean;
  readonly integrity: "pass" | "fail" | "legacy-seal";
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly sessionId: string | null;
  readonly descriptorSha256: string | null;
  /** The carried key the pin admitted, for the caller's issuer admission; null when no key matched the pin. */
  readonly monitorPublicKeyPem: string | null;
  readonly eventCount: number | null;
}

/**
 * Verifies an export with nothing but the document and a pinned monitor fingerprint: the pin selects the one carried
 * key that may vouch; every row's hash pre-image, writer signature and session envelope are recomputed; the seal must
 * name the last row and verify; and the carried descriptor must equal, field for field, the one derived from the signed
 * rows alone (`describeSessionRows`). The record's lifecycle columns other than the seal are not signed and feed nothing.
 */
export function verifySessionExport(params: { bundle: unknown; expectedMonitorFingerprint: string; sessionStore?: SessionSealLocation }): SessionExportVerification {
  const errors: string[] = [];
  const parsed = sessionExportSchema.safeParse(params.bundle);
  if (!parsed.success) {
    return { ok: false, integrity: "fail", warnings: [], errors: [`export does not parse: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`],
      sessionId: null, descriptorSha256: null, monitorPublicKeyPem: null, eventCount: null };
  }
  const bundle = parsed.data;
  const expected = params.expectedMonitorFingerprint.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) errors.push("trust root: --expect-monitor must be the sha256 of the monitor public key PEM");
  // Only the pinned key vouches. A bundle that carries its own keys proves self-consistency alone without this step.
  const pinnedKey = bundle.monitorPublicKeys.find((pem) => sha256Hex(Buffer.from(pem, "utf8")) === expected) ?? null;
  if (pinnedKey === null) errors.push("trust root: no carried monitor key matches the expected fingerprint");
  const keys = pinnedKey === null ? [] : [pinnedKey];
  const rows = bundle.rows as unknown as EvidenceEvent[];
  if (rows.some((row) => row.session_id !== bundle.sessionId)) errors.push("a row belongs to another session");
  verifySessionRows(keys, rows, errors);
  const record = { session_id: bundle.sessionId, ...bundle.record } as SessionRecord;
  verifySeal(keys, record, rows, bundle.sessionId, errors, params.sessionStore);
  // The descriptor is derived from the signed rows alone, never read from the bundle's own claim (fix3 S21).
  if (bundle.descriptor.sessionId !== bundle.sessionId) errors.push("descriptor names another session than the bundle");
  let recomputed: unknown = null;
  try { recomputed = describeSessionRows(bundle.sessionId, rows, expected); }
  catch (error) { errors.push(`descriptor cannot be derived from the rows: ${error instanceof Error ? error.message : String(error)}`); }
  if (recomputed !== null && canonicalize(recomputed) !== canonicalize(bundle.descriptor)) errors.push("descriptor does not match the rows it describes");
  if (rows[0]!.event_type !== "session/open") errors.push(`session ${bundle.sessionId} does not begin with session/open`);
  if (rows[rows.length - 1]!.event_type !== "session/close") errors.push(`session ${bundle.sessionId} does not end with session/close`);
  const legacy = errors.length === 0 && decodeSessionSeal(bundle.record.session_seal_sig)?.version === 1;
  const integrity = errors.length > 0 ? "fail" : legacy ? "legacy-seal" : "pass";
  return { ok: integrity === "pass", integrity, warnings: legacy ? [LEGACY_SESSION_SEAL_WARNING] : [],
    errors, sessionId: bundle.sessionId, descriptorSha256: sha256Hex(canonicalize(bundle.descriptor)),
    monitorPublicKeyPem: pinnedKey, eventCount: rows.length };
}
