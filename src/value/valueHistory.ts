import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { captureOrgFiles, captureOrgPairsAuthority, MAX_PUBLICATION_SNAPSHOT_BYTES, orgPairBytes, publishOrgPairs,
  publishOrgPairsAsync, type OrgPairsOptions, type OrgPairsSnapshot, type OrgPairWrite } from "../org/preparedOrgPairs.js";
import { assertRegularFileIfPresent, recordDirectory } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { valueEventSchema, type ValueEvent } from "./valueEventSchema.js";

/** Verify, compare and publish the same captured bytes. A replaced directory cannot redirect a value record. */
export function captureValuePairs(workspace: string, paths: readonly string[]): OrgPairsSnapshot {
  const members = paths.flatMap(path => [path, `${path}.sig`]);
  for (const path of members) {
    if (recordDirectory(workspace, dirname(path))) assertRegularFileIfPresent(path);
  }
  return captureOrgFiles(members, workspace);
}

export const valueEventsDir = (workspace: string) => join(workspace, ".amc", "value", "events");
const manifestPath = (workspace: string) => join(valueEventsDir(workspace), "manifest.json");
const monthPath = (workspace: string, month: string) => join(valueEventsDir(workspace), month, "events.ndjson");
const monthKey = /^\d{4}-(0[1-9]|1[0-2])$/;

function monthOf(ts: number): string {
  const month = new Date(ts).toISOString().slice(0, 7);
  if (!monthKey.test(month)) throw new Error("Invalid value event date");
  return month;
}

function allMonths(workspace: string): string[] {
  const directory = recordDirectory(workspace, valueEventsDir(workspace));
  if (!directory) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === "manifest.json" || entry.name === "manifest.json.sig") return [];
    if (entry.isDirectory() && monthKey.test(entry.name)) return [entry.name];
    throw new Error("Unexpected value event directory entry");
  }).sort();
}

function signedBytes(workspace: string, captured: OrgPairsSnapshot, path: string) {
  const body = orgPairBytes(captured, path), signature = orgPairBytes(captured, path + ".sig");
  if (!body || !signature || !verifyAuditorSignatureBytes(workspace, "BUNDLE", body, signature).valid)
    throw new Error("Value event signature missing or invalid. Restore the signed records or import reviewed data as self-reported.");
  return body;
}

function inventory(hashes: Map<string, string>) {
  return Buffer.from(canonicalize({ schema: "amc-value-history/1", months: Object.fromEntries(hashes) }));
}

/** Sign the month inventory as well as the data. A missing directory or a prior signed month alone is insufficient. */
function history(workspace: string, additions: string[] = []) {
  const months = allMonths(workspace);
  const index = manifestPath(workspace);
  const paths = [...new Set([...months, ...additions])].flatMap(month => {
    const path = monthPath(workspace, month);
    return [path, path + ".sha256"];
  });
  const captured = captureValuePairs(workspace, [index, ...paths]);
  const hashes = new Map<string, string>(), events: ValueEvent[] = [], ids = new Set<string>();
  for (const month of months) {
    const path = monthPath(workspace, month);
    const body = signedBytes(workspace, captured, path);
    const digest = sha256Hex(body);
    if (signedBytes(workspace, captured, path + ".sha256").toString("utf8") !== digest)
      throw new Error("Value events hash mismatch for " + month);
    hashes.set(month, digest);
    for (const line of body.toString("utf8").split("\n")) {
      if (!line) continue;
      const event = valueEventSchema.parse(JSON.parse(line));
      if (monthOf(event.ts) !== month || ids.has(event.eventId) || canonicalize(event) !== line)
        throw new Error("Invalid or repeated value event in " + month);
      ids.add(event.eventId);
      events.push(event);
    }
  }
  if (months.length || orgPairBytes(captured, index) || orgPairBytes(captured, index + ".sig")) {
    if (!signedBytes(workspace, captured, index).equals(inventory(hashes)))
      throw new Error("Value event inventory changed. Check for a missing or replaced month.");
  }
  return { captured, events, hashes, ids };
}

function prepareAppend(workspace: string, input: readonly ValueEvent[]) {
  const grouped = new Map<string, ValueEvent[]>();
  for (const raw of input) {
    const event = valueEventSchema.parse(raw), month = monthOf(event.ts);
    const rows = grouped.get(month) ?? [];
    rows.push(event);
    grouped.set(month, rows);
  }
  if (!input.length) grouped.set(monthOf(Date.now()), []);
  const months = [...grouped.keys()].sort();
  const { captured, hashes, ids } = history(workspace, months);
  const writes: OrgPairWrite[] = [];
  for (const month of months) {
    const path = monthPath(workspace, month);
    const before = orgPairBytes(captured, path);
    if (before && !hashes.has(month)) throw new Error("New value event month appeared during capture");
    const lines = grouped.get(month)!.map(event => {
      if (ids.has(event.eventId)) throw new Error("Duplicate value event id");
      ids.add(event.eventId);
      return canonicalize(event) + "\n";
    });
    const bytes = Buffer.concat([before ?? Buffer.alloc(0), Buffer.from(lines.join(""))]);
    hashes.set(month, sha256Hex(bytes));
    writes.push({ path, bytes }, { path: path + ".sha256", bytes: Buffer.from(hashes.get(month)!) });
  }
  writes.push({ path: manifestPath(workspace), bytes: inventory(hashes) });
  if (writes.some(write => write.bytes.byteLength > MAX_PUBLICATION_SNAPSHOT_BYTES))
    throw new Error("Value event history exceeds the signed reader limit");
  const last = months.at(-1)!;
  const published = writes.flatMap(row => [row.path, row.path + ".sig"]);
  return { captured, writes, result: { path: monthPath(workspace, last), sha256: hashes.get(last)!, count: input.length, published } };
}

export function appendValueEvents(workspace: string, events: ValueEvent[]) {
  const change = prepareAppend(workspace, events);
  publishOrgPairs(workspace, change.writes, {}, change.captured);
  return change.result;
}

export async function appendValueEventsAsync(workspace: string, events: ValueEvent[], options: OrgPairsOptions = {}) {
  const beforePublish = captureOrgPairsAuthority(workspace, options.beforePublish);
  beforePublish();
  const change = prepareAppend(workspace, events);
  await publishOrgPairsAsync(workspace, change.writes, { ...options, beforePublish }, change.captured);
  return change.result;
}

export function readValueEvents(params: {
  workspace: string;
  scope: { type: "WORKSPACE" | "NODE" | "AGENT"; idHash?: string };
  idHash?: string;
  startTs?: number;
  endTs?: number;
}): ValueEvent[] {
  return history(params.workspace).events.filter(event =>
    event.scope.type === params.scope.type &&
    (params.scope.idHash === undefined || event.scope.idHash === params.scope.idHash) &&
    (params.idHash === undefined || event.scope.idHash === params.idHash) &&
    (params.startTs === undefined || event.ts >= params.startTs) &&
    (params.endTs === undefined || event.ts <= params.endTs)
  ).sort((a, b) => a.ts - b.ts);
}
