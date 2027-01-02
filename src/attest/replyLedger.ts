import jcs from "canonicalize";
import { z } from "zod";
import { fileSchema } from "./runManifestSchema.js";
import { getPublicKeyHistory, getPublicKeyPem, getSigningPublicKeyPem } from "../crypto/keys.js";
import { readVerifiedSessionSlice } from "../evidence/sessionExport.js";
import { signingKeyId } from "../keys/algorithmPolicy.js";
import { openLedger } from "../ledger/ledger.js";
import { readEventPayload } from "../session/eventPayload.js";
import { SessionService } from "../session/sessionService.js";
import type { TrustContext } from "../trust/trustContext.js";
import { sha256Hex } from "../utils/hash.js";
import { recordingMonitor } from "./recordingMonitor.js";
import { replyProof, replySetup, type ReplyProof, type ReplySetup } from "./replyCheckSchema.js";

const roles = ["monitor", "auditor", "lease", "session"] as const;
const id = (review: string, phase: "begin" | "result") => "reply-check-" + phase + "-" + review;
const unavailable = () => new Error("Unable to authenticate the reserved checker and its verdict.");
export const signedResult = z.strictObject({ proof: replyProof, manifest: fileSchema });

export function recorderScope(workspace: string, trust: TrustContext, reviewDigest: string, checksDigest: string) {
  function fingerprint(role: typeof roles[number]) {
    const key = signingKeyId(getPublicKeyPem(workspace, role));
    if (!key) throw unavailable();
    return key;
  }
  return { reviewDigest, checksDigest, monitorFingerprint: recordingMonitor(workspace, trust),
    artifactFingerprint: sha256Hex(getSigningPublicKeyPem(workspace, "artifact-seal")),
    excluded: { monitor: fingerprint("monitor"), auditor: fingerprint("auditor"), lease: fingerprint("lease"), session: fingerprint("session") } };
}

/** Also reject a role's prior key. Key identity uses the canonical SPKI, never the spelling of a PEM. */
export function checkKeys(workspace: string, setup: Omit<ReplySetup, "schema">) {
  const verifier = signingKeyId(setup.verifierKeyPem);
  if (!verifier || verifier !== sha256Hex(setup.verifierKeyPem) || verifier === setup.artifactFingerprint) throw unavailable();
  for (const role of roles) {
    const keys = getPublicKeyHistory(workspace, role).map(signingKeyId);
    if (keys.includes(verifier) || !keys.includes(setup.excluded[role])) throw unavailable();
  }
}

/** A unique sealed session at each phase excludes replacement. The verdict records the exact run and
 * reservation it checked. Neither the raw reply nor the owner's phrases belong in these audit records. */
export function saveReplyCheck(workspace: string, setup: ReplySetup, result?: { proof: ReplyProof; manifest: unknown }) {
  checkKeys(workspace, setup);
  const sessionId = id(setup.reviewDigest, result ? "result" : "begin");
  const payload = jcs(result ? signedResult.parse(result) : replySetup.parse(setup))!;
  if (Buffer.byteLength(payload) > 256 * 1024) throw unavailable();
  const session = new SessionService(workspace);
  try {
    session.open({ sessionId, agentId: "amc-reply-check", harnessVersion: "amc-reply-check-v1",
      compositionDigest: sha256Hex(jcs(setup)!), policyDigest: setup.checksDigest });
    session.recordProjectedEvidence({ eventType: "audit", payload,
      meta: result ? { auditType: "COMPLETION_VERDICT", scope: "reply-text" } : { auditType: "REPLY_CHECK_RESERVED" } });
    session.close({ reason: result ? "reply checked" : "reply check reserved" });
  } catch (error) { session.disposeWithoutClosing(); throw error; }
}

/** Never synthesize a result at download time. An incomplete reservation remains visible. */
export function readReplyCheck(workspace: string, trust: TrustContext, review: string, digest: string) {
  function read(sessionId: string) {
    const { rows } = readVerifiedSessionSlice({ workspace, sessionId, trust });
    const event = rows[1];
    if (rows.length !== 3 || event?.event_type !== "audit") throw unavailable();
    const data = readEventPayload(workspace, event);
    if (data.status !== "ok" || data.bytes.length > 256 * 1024 || sha256Hex(data.bytes) !== event.payload_sha256) throw unavailable();
    const parsed: unknown = JSON.parse(data.bytes.toString("utf8"));
    if (jcs(parsed) !== data.bytes.toString("utf8")) throw unavailable();
    return parsed;
  }
  const setup = replySetup.parse(read(id(review, "begin")));
  if (setup.reviewDigest !== review || setup.checksDigest !== digest) throw unavailable();
  checkKeys(workspace, setup);
  const result = id(review, "result");
  const ledger = openLedger(workspace, { readonly: true });
  try {
    if (!ledger.db.prepare("SELECT 1 FROM sessions WHERE session_id=?").get(result)) return { check: { setup } };
    const content = read(result);
    const stored = signedResult.safeParse(content);
    if (!stored.success) return { check: { setup, proof: replyProof.parse(content) } };
    return { check: { setup, proof: stored.data.proof }, recordedManifest: stored.data.manifest };
  } finally { ledger.close(); }
}
