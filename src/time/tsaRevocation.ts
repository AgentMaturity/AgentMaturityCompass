import { createHash, type X509Certificate } from "node:crypto";
import type { TimestampAuthority, TrustList } from "../trust/trustList.js";

/**
 * HP-44: offline revocation of the certificates on a timestamp token's path, from the `timestampRevocations` block the
 * operator signs into a trust list. Nothing is fetched. Three outcomes:
 * - "revoked-before-token": a loaded list names a certificate on the path revoked at or before genTime plus the token's
 *   accuracy. The token fails. Stale data still counts here: a revocation, once signed, is not undone by age.
 * - "not-revoked": the list that pins the matched anchor carries a block that is current at the verification time and
 *   was issued at or after genTime plus accuracy, and no loaded list names a certificate on the path revoked by then.
 * - "not-checked": anything else (no block, a stale block, a block issued before the token time). Never a clean pass.
 * A certificate revoked after the token time does not invalidate the token; it is listed in `revokedAfterToken`.
 * CRLs and OCSP are not read (no parser for them here); see docs/TRUSTED_TIME.md.
 */
export interface TsaRevocation {
  status: "not-revoked" | "revoked-before-token" | "not-checked";
  /** True when the list that pins the anchor carries revocation data: the operator asked for this check. */
  required: boolean;
  detail: string;
  revokedAfterToken: Array<{ certSha256: string; revokedAt: string; revocationReason: string }>;
}

const certSha = (cert: X509Certificate) => createHash("sha256").update(cert.raw).digest("hex");

export function checkTsaRevocation(input: {
  path: readonly X509Certificate[]; anchor: TimestampAuthority; lists: readonly TrustList[];
  genTime: Date; accuracyMs: number | null; asOf: Date;
}): TsaRevocation {
  const onPath = new Set(input.path.map(certSha));
  const latest = input.genTime.getTime() + (input.accuracyMs ?? 0);
  const tokenTime = input.genTime.toISOString();
  const rows = input.lists.flatMap(list => list.timestampRevocations?.certificates ?? []).filter(row => onPath.has(row.certSha256));
  const pinning = input.lists.filter(list => list.timestampAuthorities?.some(authority => authority.anchorId === input.anchor.anchorId
    && authority.rootCertificatePem === input.anchor.rootCertificatePem));
  const blocks = pinning.flatMap(list => list.timestampRevocations ? [list.timestampRevocations] : []);
  const required = blocks.length > 0;
  const before = rows.find(row => Date.parse(row.revokedAt) <= latest);
  if (before) {
    return { status: "revoked-before-token", required, revokedAfterToken: [],
      detail: `TSA certificate ${before.certSha256} was revoked at ${before.revokedAt} (${before.revocationReason}), at or before the token time ${tokenTime}` };
  }
  const revokedAfterToken = rows.map(({ certSha256, revokedAt, revocationReason }) => ({ certSha256, revokedAt, revocationReason }));
  const anchorName = `anchor ${input.anchor.anchorId}`;
  if (!required) return { status: "not-checked", required, revokedAfterToken, detail: `the trust list that pins ${anchorName} carries no timestampRevocations` };
  const now = input.asOf.getTime();
  const current = blocks.filter(block => Date.parse(block.issuedAt) <= now && now < Date.parse(block.nextUpdate));
  if (current.some(block => Date.parse(block.issuedAt) >= latest)) {
    return { status: "not-revoked", required, revokedAfterToken, detail: `no certificate on the path was revoked as of the token time ${tokenTime}` };
  }
  const detail = current.length === 0
    ? `the revocation data for ${anchorName} is not current at ${input.asOf.toISOString()} (next update ${blocks.map(block => block.nextUpdate).join(", ")})`
    : `the revocation data for ${anchorName} was issued at ${current.map(block => block.issuedAt).join(", ")}, before the token time ${tokenTime}, so it cannot show the certificate was not revoked then`;
  return { status: "not-checked", required, revokedAfterToken, detail };
}

/** Warnings a verifier report carries for the outcome: a revocation after the token time, or why it was not checked. */
export function tsaRevocationWarnings(revocation: TsaRevocation | null): string[] {
  const after = (revocation?.revokedAfterToken ?? []).map(row => `TSA certificate ${row.certSha256} was revoked at ${row.revokedAt} `
    + `(${row.revocationReason}), after the token time; this does not invalidate the token`);
  return revocation?.status === "not-checked" ? [...after, `TSA certificate revocation not checked: ${revocation.detail}`] : after;
}

/**
 * The verdict fields an artifact verifier adds: not checked while the operator's list carries revocation data is
 * `status: "tsa-revocation-not-checked"`, `ok: false` and an `incomplete` line (the CLI exits 3). Without revocation
 * data in the pinning list the verdict is unchanged, so nothing that verified before this check stops verifying.
 */
export function tsaRevocationVerdict(trusted: boolean, revocation: TsaRevocation | null): {
  ok: boolean; tsaRevocation?: TsaRevocation; status?: "tsa-revocation-not-checked"; incomplete?: string;
} {
  if (!revocation) return { ok: trusted };
  if (revocation.status !== "not-checked" || !revocation.required) return { ok: trusted, tsaRevocation: revocation };
  return { ok: false, tsaRevocation: revocation, status: "tsa-revocation-not-checked", incomplete: `TSA certificate revocation not checked: ${revocation.detail}` };
}
