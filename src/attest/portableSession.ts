import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import jcs from "canonicalize";
import { getSigningKey, getSigningPublicKeyPem } from "../crypto/keys.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { openLedger } from "../ledger/ledger.js";
import { verifyEvidenceEventIntegrity } from "../ledger/ledgerVerification.js";
import { issuanceChecks, verifyLedgerForIssuance } from "../ledger/issuanceVerification.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { verifyReceipt } from "../receipts/receipt.js";
import { workspaceMonitorKey } from "../trust/monitorPin.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";
import type { SessionExport } from "../evidence/sessionExport.js";
import { sha256Hex } from "../utils/hash.js";
import { ed25519Signer, INTOTO_PAYLOAD_TYPE, signDsse, type DsseSigner } from "./dsse.js";
import { INTOTO_STATEMENT_TYPE } from "./statement.js";

export const encodePortable = (body: unknown) => {
  const text = jcs(body);
  if (!text) throw new Error("Cannot encode the session record");
  return Buffer.from(text);
};
const portableDigest = (body: unknown) => sha256Hex(encodePortable(body));
export const portableLabel = /^[\w./:-]{1,160}$/;
const label = (value: unknown) => typeof value === "string" && portableLabel.test(value) ? value : "undisclosed";
const isHash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const RECEIPT_PREDICATE = "https://agentmaturity.co/attestations/receipt/v1";
const portableProfile = "amc-log-import-v1";
const portablePolicy = { profile: portableProfile, require: ["pinned-monitor", "sealed-session", "bound-receipts"], includeContent: false };

/** The monitor authenticates the log. The artifact key signs only this projection. */
export function readPortableSource(workspace: string, sessionId: string, monitor: string, trust: TrustContext) {
  if (!isHash(monitor)) throw new Error("--portable requires --expect-monitor with the monitor fingerprint");
  if (resolveSessionStoreBackend(workspace) !== "sqlite") throw new Error("Portable records require the SQLite ledger");
  const verdict = verifyLedgerForIssuance(workspace, { trust, checks: issuanceChecks(workspace) });
  if (!verdict.ok || !verdict.trustRoot.anchored || verdict.trustRoot.monitorFingerprint !== monitor) {
    throw new Error("The ledger did not verify for export against the supplied monitor" + (verdict.notClean ? " (" + verdict.notClean + ")" : ""));
  }
  const ledger = openLedger(workspace, { readonly: true });
  try {
    // Recheck the selected sealed prefix in the same read snapshot that supplies the statements.
    const rows = ledger.db.transaction(() => {
      const events = ledger.db.prepare("SELECT * FROM evidence_events WHERE session_id=? ORDER BY rowid").all(sessionId) as EvidenceEvent[];
      const last = events.at(-1);
      const checked = last && verifyEvidenceEventIntegrity({ ledger, eventId: last.id, requireSealedSession: true, trust });
      if (!checked?.ok || ((checked.legacySeals ?? 0) > 0 && !checked.sealDowngradeChecked)) {
        throw new Error("A verified, sealed session is required");
      }
      return events;
    })();
    const { fingerprint, publicKeyPem: monitorPem } = workspaceMonitorKey(workspace);
    if (fingerprint !== monitor) throw new Error("Monitor key unavailable");
    return { monitorPem, inputs: collectPortableRows(rows, getPurposeKeyHistory(workspace, "receipt"), monitor) };
  } finally { ledger.close(); }
}

export function exportPortableSession(workspace: string, sessionId: string, monitor: string, trust: TrustContext) {
  const { inputs } = readPortableSource(workspace, sessionId, monitor, trust);
  if (process.env.AMC_NO_SIGN === "1") throw new Error("Portable export requires the artifact signing key");
  const signer = ed25519Signer(getSigningKey(workspace, "artifact-seal"));
  if (signer.keyid === monitor) throw new Error("Use separate signing and monitor keys");
  if (signer.keyid !== sha256Hex(getSigningPublicKeyPem(workspace, "artifact-seal"))) throw new Error("Artifact key mismatch");
  return {
    kind: "amc.portable-session", v: 1, eventCount: inputs.events.length, artifactKeyId: signer.keyid,
    receipts: inputs.statements.map(statement => signDsse(INTOTO_PAYLOAD_TYPE, encodePortable(statement), signer)),
    trace: traceClaim(inputs, signer)
  };
}

export const MAX_PORTABLE_BYTES = 32 * 1024 * 1024;
export function portableFileBytes(records: ReturnType<typeof exportPortableSession>): Buffer {
  const bytes = Buffer.from(JSON.stringify(records, null, 2) + "\n");
  if (bytes.length > MAX_PORTABLE_BYTES) throw new Error("Portable records exceed the 32 MiB verification limit");
  return bytes;
}

type PortableRow = Pick<SessionExport["rows"][number], "event_type" | "meta_json" | "ts" | "session_id" | "event_hash" | "payload_sha256">;
export function collectPortableRows(rows: readonly PortableRow[], keys: string[], monitor: string) {
  const models = new Map<string, { provider: string; model_id: string }>();
  const addModel = (provider: unknown, modelId: unknown) => {
    if (!modelId) return;
    const model = { provider: label(provider), model_id: label(modelId) };
    models.set(portableDigest(model), model);
  };
  const session = sha256Hex(rows[0]!.session_id);
  const statements = [];
  let policyDigest: string | undefined;
  for (const row of rows) {
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    if (row.event_type === "session/open" && isHash(meta.policyDigest)) policyDigest = meta.policyDigest;
    if (row.event_type === "request/header") addModel(meta.providerId, meta.model);
    if (meta.receipt === undefined && meta.receipt_sha256 === undefined && meta.receipt_id === undefined) continue;
    const receipt = meta.receipt;
    if (typeof receipt !== "string") throw new Error("Missing receipt");
    const verified = verifyReceipt(receipt, keys);
    const body = isHash(meta.bodySha256) ? meta.bodySha256 : row.payload_sha256;
    const payload = verified.payload;
    const sha256 = sha256Hex(receipt);
    if (!verified.ok || !payload || payload.session_id !== row.session_id || payload.event_hash !== row.event_hash ||
        payload.body_sha256 !== body || payload.receipt_id !== meta.receipt_id || sha256 !== meta.receipt_sha256) {
      throw new Error("Receipt verification or binding failed");
    }
    if (payload.kind === "llm_request" || payload.kind === "llm_response") addModel(payload.providerId, payload.model);
    statements.push({
      _type: INTOTO_STATEMENT_TYPE,
      subject: [{ name: "amc-receipt", digest: { sha256 } }],
      predicateType: RECEIPT_PREDICATE,
      predicate: { version: payload.v, kind: payload.kind, session, monitor, index: statements.length,
        eventHash: row.event_hash, bodySha256: body }
    });
  }
  const model = models.size === 1 ? [...models.values()][0]! : { provider: "undisclosed", model_id: models.size ? "multiple" : "unrecorded" };
  const closed = Math.floor(rows.at(-1)!.ts / 1000);
  if (!Number.isSafeInteger(closed) || closed < 1700000000) throw new Error("Session time outside TRACE range");
  return { session, monitor, model, statements, closed, policyDigest, events: rows.map(row => row.event_hash) };
}

/** A historical log import. The record commits to the ordered sources and projections, including an empty receipt list. */
function traceClaim(input: ReturnType<typeof collectPortableRows>, signer: DsseSigner) {
  const record = portableTrace(input, signer.publicKeyPem, "sha256:" + sha256Hex(readFileSync(new URL(import.meta.url))));
  return { ...record, signature: signer.sign(encodePortable(record)).toString("base64url") };
}

export function portableTrace(input: ReturnType<typeof collectPortableRows>, publicKeyPem: string, buildDigest: string) {
  const statements = input.statements.map(portableDigest);
  const source = { session: input.session, monitor: input.monitor, events: input.events, statements };
  return portableProjection(input, statements, publicKeyPem, buildDigest, "sha256:" + portableDigest(source));
}

/** The historical build digest is a claim. Only a separately verified source can corroborate the measurement. */
export function portableProjection(input: Pick<ReturnType<typeof collectPortableRows>, "session" | "model" | "closed" | "policyDigest">,
  statements: string[], publicKeyPem: string, buildDigest: string, measurement: string) {
  const { kty, crv, x } = createPublicKey(publicKeyPem).export({ format: "jwk" });
  if (kty !== "OKP" || crv !== "Ed25519" || !x) throw new Error("Expected an Ed25519 signer");
  const jwk = { kty, crv, x };
  return {
    eat_profile: "tag:agentrust-io.com,2026:trace-v0.2", iat: input.closed,
    subject: "did:jwk:" + encodePortable(jwk).toString("base64url"), model: input.model,
    origin: { kind: "log-import", producer: "amc", source_event_id: input.session },
    runtime: { platform: "software-only", measurement },
    policy: { bundle_hash: "sha256:" + (input.policyDigest ?? portableDigest(portablePolicy)), enforcement_mode: "declared",
      version: input.policyDigest ? "session-open" : portableProfile },
    data_class: "unclassified",
    build_provenance: { slsa_level: 0, digest: buildDigest, builder: portableProfile },
    appraisal: { status: "none", verifier: "urn:amc:no-appraisal" },
    references: [{ rel: "in-toto-statements", id: input.session, resolver: "urn:amc:portable-session:receipts",
      digest: "sha256:" + portableDigest(statements) }],
    cnf: { jwk }
  };
}
