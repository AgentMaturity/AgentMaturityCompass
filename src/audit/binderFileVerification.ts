import { captureOrgFiles, orgPairBytes, assertOrgPairsCurrent } from "../org/preparedOrgPairs.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import type { SignedFileVerification } from "../org/orgSigner.js";

/** Only expose the exact bytes accepted by the workspace auditor for BUNDLE. */
export function readAuditBundlePair(workspace: string, path: string): {
  verification: SignedFileVerification;
  bytes: Buffer | null;
} {
  const sigPath = `${path}.sig`;
  let signatureExists = false;
  const absent = (reason: string | null) => ({
    verification: { valid: reason === null, signatureExists, reason, path, sigPath },
    bytes: null
  });
  try {
    const pair = captureOrgFiles([path, sigPath], workspace);
    const body = orgPairBytes(pair, path), signature = orgPairBytes(pair, sigPath);
    signatureExists = signature !== null;
    if (body === null) return absent(signatureExists ? "signed file missing" : null);
    if (signature === null) return absent("signature missing");
    const verification = { ...verifyAuditorSignatureBytes(workspace, "BUNDLE", body, signature), signatureExists, path, sigPath };
    assertOrgPairsCurrent(pair);
    return { verification, bytes: verification.valid ? body : null };
  } catch {
    return absent("audit signed pair could not be read");
  }
}

export function verifyAuditBundlePair(workspace: string, path: string): SignedFileVerification {
  return readAuditBundlePair(workspace, path).verification;
}
