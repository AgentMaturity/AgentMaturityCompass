import { z } from "zod";
import { signingKeyId } from "../keys/algorithmPolicy.js";
import { assertKeysetComplete, boundProviderKey, keysetAnchoring } from "../keys/keyset.js";
import { assertKeyNotRevoked, KeyRevokedError } from "../keys/keyRevocations.js";
import { getSigningPublicKeyPem } from "../keys/signingKeys.js";
import { admitKey } from "../trust/admission.js";
import { distrustAt, listsAt } from "../trust/admissionRule.js";
import { loadTrustContext, withPins, type TrustContext } from "../trust/trustContext.js";

const purposes = ["ledger-row", "config-signature", "artifact-seal"] as const;
type EvidencePurpose = typeof purposes[number];

export const validationEvidenceKeySchema = z.strictObject({
  purpose: z.enum(purposes),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  anchor: z.enum(["independent-pin", "trust-list", "machine-key-record", "none"]),
  anchorAttribution: z.enum(["issuer-statement", "recorded-trust-list-entry"]).optional(),
  trustListCheck: z.enum(["not-configured", "not-listed", "admitted", "wrong-purpose", "not-yet-valid", "expired", "revoked", "distrusted", "unavailable"]),
  trustListId: z.string().nullable(),
  refusal: z.string().nullable()
});

type EvidenceKey = Readonly<z.infer<typeof validationEvidenceKeySchema>>;
interface KeyCheck { readonly record: EvidenceKey; readonly pem: string | null }

export function validationKeyAnchorAttribution(key: EvidenceKey): NonNullable<EvidenceKey["anchorAttribution"]> {
  return key.anchor === "trust-list" && key.trustListCheck === "admitted" && key.trustListId !== null && key.refusal === null
    ? "recorded-trust-list-entry" : "issuer-statement";
}

export interface ValidationEvidenceAuthority {
  readonly evidenceKeys: readonly EvidenceKey[];
  readonly trust: TrustContext | null;
  readonly ledgerTrust: TrustContext;
  publicKey(purpose: EvidencePurpose): string;
}

function refused(record: EvidenceKey, refusal: string): KeyCheck {
  return { record: { ...record, anchor: "none", refusal }, pem: null };
}

function trustListCheck(trust: TrustContext, fingerprint: string, purpose: EvidencePurpose): Pick<EvidenceKey, "trustListCheck" | "trustListId"> {
  const at = trust.asOf.getTime();
  const distrusted = trust.lists.find(list => distrustAt(list.distrust, fingerprint, at));
  if (distrusted) return { trustListCheck: "distrusted", trustListId: distrusted.listId };
  // A positive entry or an explicit pin must never hide a revocation from another checked list.
  const revoked = trust.lists.find(list => list.entries.some(entry => entry.keyId === fingerprint
    && (entry.revocationReason === "key-compromise" || (entry.revokedAt !== undefined && at >= Date.parse(entry.revokedAt)))));
  if (revoked) return { trustListCheck: "revoked", trustListId: revoked.listId };
  const checked = listsAt(trust.lists, fingerprint, purpose, at);
  return {
    trustListCheck: checked?.status ?? (trust.lists.length === 0 ? "not-configured" : "not-listed"),
    trustListId: checked?.listId ?? null
  };
}

function checkKey(workspace: string, purpose: EvidencePurpose, trust: TrustContext | null): KeyCheck {
  const absent: EvidenceKey = {
    purpose, fingerprint: null, anchor: "none", trustListCheck: "unavailable", trustListId: null, refusal: null
  };
  if (!trust) return refused(absent, "The operator's trust settings could not be checked.");
  let record = absent;
  try {
    const keyset = assertKeysetComplete(workspace);
    const pem = getSigningPublicKeyPem(workspace, purpose);
    const fingerprint = signingKeyId(pem);
    if (fingerprint === null) return refused(record, "The workspace public key is invalid.");
    record = { ...record, fingerprint, ...trustListCheck(trust, fingerprint, purpose) };
    if (record.trustListCheck === "revoked") return refused(record, "An operator trust list revoked this evidence key.");
    if (record.trustListCheck === "distrusted") return refused(record, "An operator trust list distrusted this evidence key.");
    const issuer = admitKey({ publicKeyPem: pem, purpose, signature: "validation evidence", context: trust });
    if (issuer.status === "distrusted") return refused(record, "The operator distrusted this evidence key.");
    if (issuer.status !== "admitted" && issuer.status !== "not-pinned" && issuer.status !== "unpinned-allowed") {
      return refused(record, `The trust list refused this evidence key (${issuer.status}).`);
    }
    assertKeyNotRevoked(workspace, keyset !== null, fingerprint, purpose);
    if (boundProviderKey(workspace, purpose) !== null) return refused(record, "Provider-backed keys are outside this evidence reader's scope.");
    const committed = keyset !== null && keysetAnchoring(workspace).state === "committed";
    if (trust.mode === "pinned"
      && trust.explicitPins.some(pin => pin.purposes.includes(purpose)) && issuer.source !== "explicit-key") {
      return refused(record, "The workspace key does not match the independent pin.");
    }
    if (purpose !== "ledger-row" && !committed) return refused(record, "The signing purpose is not committed to this workspace on this machine.");
    const anchor = issuer.source === "explicit-key" ? "independent-pin" : issuer.source === "trust-list" ? "trust-list"
      : committed ? "machine-key-record" : "none";
    return anchor === "none" ? refused(record, "An independent pin or committed key record is needed for this workspace's ledger.")
      : { record: { ...record, anchor }, pem };
  } catch (error) {
    return refused(record, error instanceof KeyRevokedError ? "The workspace revoked this evidence key."
      : "The workspace key or its revocation record could not be checked.");
  }
}

export function captureValidationEvidenceKeys(workspace: string, supplied?: TrustContext): ValidationEvidenceAuthority {
  let trust: TrustContext | null;
  try {
    trust = supplied ?? loadTrustContext();
  } catch {
    trust = null;
  }
  const checks = new Map(purposes.map(purpose => [purpose, checkKey(workspace, purpose, trust)]));
  const publicKey = (purpose: EvidencePurpose) => {
    const checked = checks.get(purpose)!;
    if (checked.pem === null) throw new Error(checked.record.refusal ?? "The evidence key could not be checked.");
    return checked.pem;
  };
  return {
    evidenceKeys: Object.freeze([...checks.values()].map(check => Object.freeze(check.record))),
    trust,
    publicKey,
    get ledgerTrust() {
      publicKey("ledger-row");
      const record = checks.get("ledger-row")!.record;
      const checkedTrust = trust!;
      if (record.anchor !== "machine-key-record") return checkedTrust;
      // The complete session verifier has a pinned-key interface. The package
      // reports the origin of this compatibility pin as the machine record.
      return withPins({ ...checkedTrust, mode: "pinned",
        explicitPins: checkedTrust.mode === "workspace-self" ? [] : checkedTrust.explicitPins }, [{
        keyId: record.fingerprint!, purposes: ["ledger-row"], origin: "validation-machine-key-record"
      }]);
    }
  };
}
