import { anyRecord, int, nonEmpty, obj, sha256 } from "./schema.js";

export const manifestSig = (value: unknown) => {
  const record = anyRecord(value, "manifest.sig");
  return { manifestSha256: sha256(record.manifestSha256, "manifest.sig.manifestSha256"), signature: nonEmpty(record.signature, "manifest.sig.signature"),
    signedTs: int()(record.signedTs, "manifest.sig.signedTs") };
};
export const manifestFiles = obj({ path: nonEmpty, sha256, size: int({ min: 0 }) });
