/** The default v1 writer holds withBlobIndexLock throughout. Provider-bound
 * v2 publication separately verifies its complete authority and index. */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, writeSync, type Stats } from "node:fs";
import { join } from "node:path";
import { getPurposeKeyHistory } from "../../keys/signingKeys.js";
import { signHexDigest, verifyHexDigest, verifyHexDigestAny } from "../../crypto/keys.js";
import { publicKeyFromPrivate } from "../../crypto/keyHistoryEnvelope.js";
import { blobRowHash } from "../../keys/blobIndexState.js";
import { ensureContainedDir, readContainedOrNull, readContainedStream } from "../../utils/containedFs.js";
import { writeFileAtomic } from "../../utils/fs.js";
import { blobIndexRowSchema, blobIndexSignatureSchema, type BlobIndexRow, parseBlobIndexLine, maxBlobIndexRowBytes as maximumRow } from "./blobSchema.js";
import { checkContinuity, rememberPublication } from "./blobIndexContinuity.js";
import type { PostgresReferences } from "./alternateReferences.js";

const index = ".amc/blobs/index.jsonl";
const sidecar = index + ".sig";
export const unsignedBlobIndex = ".amc/unsigned/blobs/index.jsonl";
function mismatchedHead(): never {
  throw new Error("The blob index and its last signature do not match. Check the workspace before appending.");
}

function tail(fd: number, opened: Stats) {
  const count = Math.min(opened.size, maximumRow);
  const bytes = Buffer.alloc(count);
  if (!count || readSync(fd, bytes, 0, count, opened.size - count) !== count || bytes[count - 1] !== 10) return mismatchedHead();
  const start = count > 1 ? bytes.lastIndexOf(10, count - 2) + 1 : count;
  if (!start && opened.size > count) return mismatchedHead();
  const parsed = parseBlobIndexLine(bytes.toString("utf8", start, count - 1));
  if (parsed.v !== 1 || blobRowHash(parsed) !== parsed.hash) return mismatchedHead();
  return { hash: parsed.hash, keyVersion: parsed.keyVersion, opened };
}

export function lastBlobIndexHash(workspace: string): string {
  return readContainedStream(workspace, index, tail)?.hash ?? "";
}

/** Append only to the very file we inspected. An incomplete write must stay
 * detectable on restart. Do not truncate, sign a shorter prefix or skip a line. */
function appendExisting(path: string, before: Stats, bytes: Buffer) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const same = (size: number) => {
      const file = fstatSync(fd);
      const current = lstatSync(path);
      if (!file.isFile() || file.nlink !== 1 || file.ino !== before.ino || file.dev !== before.dev ||
          current.ino !== file.ino || current.dev !== file.dev || file.size !== size ||
          (size === before.size && file.ctimeMs !== before.ctimeMs)) throw new Error("The blob index changed during publication.");
      return file;
    };
    same(before.size);
    if (writeSync(fd, bytes) !== bytes.length) throw new Error("The blob index write was incomplete. Check storage and restore its last intact record.");
    return same(before.size + bytes.length);
  } finally { closeSync(fd); }
}

type RowInput = Pick<BlobIndexRow, "ts" | "blobId" | "keyVersion" | "path" | "payloadSha256" | "encryptedBytes">;

export function publishDefaultBlob(workspace: string, row: RowInput, privateKeyPem: string, postgres: PostgresReferences, payload: () => void) {
  // A locked development process has no durable signing key. Keep those captures in
  // the unsigned store even on a fresh workspace so a later real key never attests to them.
  const unsigned = row.keyVersion === 0;
  const location = unsigned ? unsignedBlobIndex : index;
  const prior = readContainedStream(workspace, location, tail);
  if (unsigned) {
    if (process.env.AMC_NO_SIGN !== "1" || (prior && prior.keyVersion !== 0))
      throw new Error("The development blob index accepts only unsigned captures with an unvaulted key.");
    ensureContainedDir(workspace, ".amc/unsigned/blobs");
  } else {
    const sigBytes = readContainedOrNull(workspace, sidecar, maximumRow);
    if (prior) {
      if (!sigBytes) return mismatchedHead();
      const sig = blobIndexSignatureSchema.parse(JSON.parse(sigBytes.toString("utf8")));
      if (sig.v !== 1 || sig.lastHash !== prior.hash) return mismatchedHead();
      if (!verifyHexDigest(prior.hash, sig.signature, publicKeyFromPrivate(privateKeyPem)) &&
          !verifyHexDigestAny(prior.hash, sig.signature, getPurposeKeyHistory(workspace, "artifact-seal")))
        throw new Error("The previous blob index signature does not verify for the artifact-seal purpose.");
    } else if (sigBytes) return mismatchedHead();
    checkContinuity(workspace, prior, postgres);
    postgres?.assertCurrent();
  }

  const pending = { v: 1 as const, ...row, prev: prior?.hash ?? "" };
  const full = blobIndexRowSchema.parse({ ...pending, hash: blobRowHash({ ...pending, hash: "" }) });
  const bytes = Buffer.from(JSON.stringify(full) + "\n");
  if (bytes.length >= maximumRow) throw new Error("The new blob index row exceeds the supported size.");
  const signature = unsigned ? null : blobIndexSignatureSchema.parse({
    v: 1, ts: Date.now(), lastHash: full.hash, signature: signHexDigest(full.hash, privateKeyPem), signer: "auditor"
  });
  payload();
  const path = join(workspace, location);
  const appended = prior ? appendExisting(path, prior.opened, bytes) : null;
  if (!appended) writeFileAtomic(path, bytes, unsigned ? 0o600 : 0o644);
  if (signature) {
    const file = appended ?? lstatSync(path);
    writeFileAtomic(join(workspace, sidecar), JSON.stringify(signature, null, 2), 0o644);
    rememberPublication(workspace, full.hash, file, postgres?.token);
  }
}
