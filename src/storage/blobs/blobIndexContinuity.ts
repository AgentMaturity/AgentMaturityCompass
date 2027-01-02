/** Before continuing a v1 chain for the first time in a process or after any outside
 * change, check the whole prefix against its signed head and the retained ledger.
 * The process stamp saves repeat scans. It never replaces a signature check. */
import { lstatSync, readSync, type Stats } from "node:fs";
import { join, resolve } from "node:path";
import { openLedgerConnection } from "../../ledger/ledgerConnection.js";
import { blobRowHash } from "../../keys/blobIndexState.js";
import type { EvidenceEvent } from "../../types.js";
import { readContainedStream } from "../../utils/containedFs.js";
import { parseBlobIndexLine, maxBlobIndexRowBytes as rowLimit, type BlobIndexRow } from "./blobSchema.js";
import { preparePostgresReferences, visitAlternateReferences, type PostgresReferences } from "./alternateReferences.js";

type Locator = Pick<EvidenceEvent, "canonical_payload_path" | "payload_path" | "payload_sha256" | "blob_ref">;
type Entry = Pick<BlobIndexRow, "path" | "payloadSha256">;
type Indexed = Pick<ReadonlyMap<string, Entry>, "get">;
const relativeIndex = ".amc/blobs/index.jsonl";
const blob = /^\.amc\/blobs\/(?:v1\/)?(blob_[a-z2-7]{26})\.blob$/;
const portable = (path: string) => path.replaceAll("\\", "/");
const managed = (path: string) => path.startsWith(".amc/blobs/") && path.endsWith(".blob");

/** The signed event commits to the canonical path, even after retention clears
 * the live path. blob_ref is only a hint. Migration 5 also filled it for .txt. */
export function matchesBlobIndex(event: Locator, indexed: Indexed): boolean {
  const path = portable(event.canonical_payload_path ?? event.payload_path ?? "");
  const id = blob.exec(path)?.[1];
  if (!id) return !/^blob_[a-z2-7]{26}$/.test(event.blob_ref ?? "") &&
    !managed(path) && !managed(portable(event.payload_path ?? ""));
  const row = indexed.get(id);
  return !!row && (!event.blob_ref || event.blob_ref === id) && portable(row.path) === path &&
    (!event.payload_path || portable(event.payload_path) === path) && row.payloadSha256 === event.payload_sha256;
}

export function checkLedgerReferences(workspace: string, indexed: Indexed, postgres: PostgresReferences) {
  const check = (event: Locator) => {
    if (!matchesBlobIndex(event, indexed)) throw new Error("The signed index no longer covers the retained ledger. Check the workspace before appending.");
  };
  visitAlternateReferences(workspace, postgres, check);
  const path = join(workspace, ".amc", "evidence.sqlite");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile()) throw new Error("Cannot confirm blob continuity against this ledger location.");
  const { db } = openLedgerConnection(workspace, { readonly: true, unsignedSignatures: false });
  try {
    const rows = db.prepare("SELECT canonical_payload_path, payload_path, payload_sha256, blob_ref FROM evidence_events WHERE canonical_payload_path IS NOT NULL OR payload_path IS NOT NULL OR blob_ref IS NOT NULL");
    for (const event of rows.iterate() as Iterable<Locator>) check(event);
  } finally { db.close(); }
}

type Publication = { head: string; stamp: string; writer?: object };
const publications = new Map<string, Publication>();
const stamp = (file: Stats) => [file.dev, file.ino, file.size, file.ctimeMs, file.mtimeMs].join(":");

export function prepareBlobReferences(workspace: string, useDefaultWriter: boolean) {
  const last = useDefaultWriter ? publications.get(resolve(workspace)) : undefined;
  const file = last?.writer && lstatSync(join(workspace, relativeIndex), { throwIfNoEntry: false });
  return preparePostgresReferences(workspace, file && stamp(file) === last?.stamp ? last.writer : undefined);
}

export function rememberPublication(workspace: string, head: string, file: Stats, writer?: object) {
  const key = resolve(workspace);
  publications.delete(key);
  if (publications.size >= 64) publications.delete(publications.keys().next().value!);
  publications.set(key, { head, stamp: stamp(file), writer });
}

export function checkContinuity(workspace: string, prior: { hash: string; opened: Stats } | null, postgres: PostgresReferences) {
  const last = publications.get(resolve(workspace));
  if (prior && last && prior.hash === last.head && stamp(prior.opened) === last.stamp && !postgres?.rows &&
      last.writer === postgres?.token) return;
  const indexed = new Map<string, Entry>();
  let previous = "", witnessed = !last;
  if (prior) readContainedStream(workspace, relativeIndex, (fd, opened) => {
    if (stamp(opened) !== stamp(prior.opened)) throw new Error("The blob index changed before the continuity check.");
    const bytes = Buffer.alloc(64 * 1024);
    let tail = Buffer.alloc(0);
    for (let offset = 0; offset < opened.size;) {
      const n = readSync(fd, bytes, 0, Math.min(bytes.length, opened.size - offset), offset);
      if (!n) throw new Error("Cannot read the complete blob index.");
      offset += n;
      const chunk = Buffer.concat([tail, bytes.subarray(0, n)]);
      let start = 0;
      for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
        if (end - start >= rowLimit) throw new Error("An oversized row prevents checking the blob chain.");
        const row = parseBlobIndexLine(chunk.toString("utf8", start, end));
        if (row.v !== 1 || row.prev !== previous || row.hash !== blobRowHash(row) || indexed.has(row.blobId))
          throw new Error("The blob index chain changed before its signed head.");
        previous = row.hash;
        if (last?.head === previous) witnessed = true;
        indexed.set(row.blobId, { path: row.path, payloadSha256: row.payloadSha256 });
        start = end + 1;
      }
      tail = chunk.subarray(start);
      if (tail.length >= rowLimit) throw new Error("An incomplete row prevents checking the blob chain.");
    }
    if (tail.length) throw new Error("The blob index ends in an incomplete row.");
  });
  if (!witnessed || previous !== (prior?.hash ?? "")) throw new Error("Blob continuity failed. The last known signed head is missing.");
  checkLedgerReferences(workspace, indexed, postgres);
}
