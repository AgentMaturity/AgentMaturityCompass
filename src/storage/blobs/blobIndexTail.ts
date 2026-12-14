/** The default v1 writer holds withBlobIndexLock throughout. Provider-bound
 * v2 publication separately verifies its complete authority and index. */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, writeSync, type Stats } from "node:fs";
import { join } from "node:path";
import { getPublicKeyHistory, signHexDigest, verifyHexDigest, verifyHexDigestAny } from "../../crypto/keys.js";
import { publicKeyFromPrivate } from "../../crypto/keyHistoryEnvelope.js";
import { blobRowHash } from "../../keys/blobIndexState.js";
import { readContainedOrNull, readContainedStream } from "../../utils/containedFs.js";
import { writeFileAtomic } from "../../utils/fs.js";
import { blobIndexRowSchema, blobIndexSignatureSchema, type BlobIndexRow } from "./blobSchema.js";

const index = ".amc/blobs/index.jsonl";
const sidecar = index + ".sig";
// AMC writes fixed-length ids, relative paths and hashes. Refuse an oversized or torn tail.
const maximumRow = 4096;
function damaged(): never {
  throw new Error("The blob index and its last signature do not match. Check the workspace before appending.");
}

function tail(fd: number, opened: Stats) {
  const count = Math.min(opened.size, maximumRow);
  const bytes = Buffer.alloc(count);
  if (!count || readSync(fd, bytes, 0, count, opened.size - count) !== count || bytes[count - 1] !== 10) return damaged();
  const start = count > 1 ? bytes.lastIndexOf(10, count - 2) + 1 : count;
  if (!start && opened.size > count) return damaged();
  const parsed = blobIndexRowSchema.safeParse(JSON.parse(bytes.toString("utf8", start, count - 1)));
  if (!parsed.success || parsed.data.v !== 1 || blobRowHash(parsed.data) !== parsed.data.hash) return damaged();
  return { hash: parsed.data.hash, opened };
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
          current.ino !== file.ino || current.dev !== file.dev || file.size !== size) return damaged();
    };
    same(before.size);
    if (writeSync(fd, bytes) !== bytes.length) return damaged();
    same(before.size + bytes.length);
  } finally { closeSync(fd); }
}

type RowInput = Pick<BlobIndexRow, "ts" | "blobId" | "keyVersion" | "path" | "payloadSha256" | "encryptedBytes">;

export function publishDefaultBlob(workspace: string, row: RowInput, privateKeyPem: string, payload: () => void) {
  const prior = readContainedStream(workspace, index, tail);
  const sigBytes = readContainedOrNull(workspace, sidecar, maximumRow);
  if (prior) {
    if (!sigBytes) return damaged();
    const sig = blobIndexSignatureSchema.parse(JSON.parse(sigBytes.toString("utf8")));
    if (sig.v !== 1 || sig.lastHash !== prior.hash ||
        (!verifyHexDigest(prior.hash, sig.signature, publicKeyFromPrivate(privateKeyPem)) &&
         !verifyHexDigestAny(prior.hash, sig.signature, getPublicKeyHistory(workspace, "auditor")))) return damaged();
  } else if (sigBytes) return damaged();
  const pending = { v: 1 as const, ...row, prev: prior?.hash ?? "" };
  const full = blobIndexRowSchema.parse({ ...pending, hash: blobRowHash({ ...pending, hash: "" }) });
  const bytes = Buffer.from(JSON.stringify(full) + "\n");
  if (bytes.length >= maximumRow) return damaged();
  const signature = blobIndexSignatureSchema.parse({
    v: 1, ts: Date.now(), lastHash: full.hash, signature: signHexDigest(full.hash, privateKeyPem), signer: "auditor"
  });
  payload();
  const path = join(workspace, index);
  if (prior) appendExisting(path, prior.opened, bytes);
  else writeFileAtomic(path, bytes, 0o644);
  writeFileAtomic(join(workspace, sidecar), JSON.stringify(signature, null, 2), 0o644);
}
