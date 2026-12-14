import { createHash } from "node:crypto";
import { join } from "node:path";
import { readdirSync, readSync } from "node:fs";
import { readContained, readContainedStream, recordDirectory } from "../utils/containedFs.js";
import {
  valueContractsDir,
  valueEventsDir, readValueEvents,
  valuePolicyPath,
  valueSnapshotsDir, valueReportsDir, listValueReports,
  verifyValueContractSignature,
  verifyValuePolicySignature,
  verifyValueSchedulerSignature,
  verifyValueSnapshotSignature
} from "./valueStore.js";

function monthHash(directory: string): string | null {
  return readContainedStream(directory, "events.ndjson", fd => {
    const hash = createHash("sha256");
    const block = Buffer.alloc(64 * 1024);
    let size: number;
    while ((size = readSync(fd, block, 0, block.length, null)) > 0) hash.update(block.subarray(0, size));
    return hash.digest("hex");
  });
}

export function verifyValueWorkspace(workspace: string): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  function check(label: string, result: { valid: boolean; reason?: string | null; absent?: boolean }, optional = false) {
    if (!result.valid && !(optional && result.absent)) errors.push(`${label}: ${result.reason ?? "invalid"}`);
  }
  function entries(label: string, dir: string) {
    try {
      return recordDirectory(workspace, dir) ? readdirSync(dir, { withFileTypes: true }) : [];
    } catch {
      errors.push(`${label}: unreadable directory`);
      return [];
    }
  }

  check("policy", verifyValuePolicySignature(workspace));
  check("scheduler", verifyValueSchedulerSignature(workspace));
  check("workspace contract", verifyValueContractSignature({ workspace }), true);
  for (const [group, type] of [["agents", "AGENT"], ["nodes", "NODE"]] as const) {
    const label = type.toLowerCase() + " contract";
    const contracts = entries(label, join(valueContractsDir(workspace), group));
    const names = new Set(contracts.map(entry => entry.name.replace(/\.sig$/, "")).filter(name => name.endsWith(".yaml")));
    for (const name of names) {
      try {
        const id = name.slice(0, -5);
        check(label + " " + id, verifyValueContractSignature({ workspace, scope: { type, id } }));
      } catch { errors.push(label + ": invalid name or unreadable file"); }
    }
  }

  check("workspace snapshot", verifyValueSnapshotSignature(workspace, { type: "WORKSPACE", id: "workspace" }), true);
  for (const [group, type] of [["agents", "AGENT"], ["nodes", "NODE"]] as const) {
    for (const entry of entries("snapshot", join(valueSnapshotsDir(workspace), group))) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      try {
        check("snapshot " + entry.name, verifyValueSnapshotSignature(workspace, { type, id: entry.name }));
      } catch { errors.push("snapshot: invalid name or unreadable file"); }
    }
  }

  try { listValueReports(workspace, { type: "WORKSPACE", id: "workspace" }); }
  catch { errors.push("invalid workspace value report"); }
  for (const [group, type] of [["agents", "AGENT"], ["nodes", "NODE"]] as const) {
    for (const entry of entries("reports", join(valueReportsDir(workspace), group))) {
      try { listValueReports(workspace, { type, id: entry.name }); }
      catch { errors.push("invalid value report for " + type + " " + entry.name); }
    }
  }
  for (const entry of entries("events", valueEventsDir(workspace))) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    try {
      const dir = recordDirectory(workspace, join(valueEventsDir(workspace), entry.name));
      if (!dir || monthHash(dir) !== readContained(dir, "events.ndjson.sha256", 128).toString("utf8").trim())
        errors.push("events hash mismatch for " + entry.name);
    } catch { errors.push("events or hash unreadable for " + entry.name); }
  }
  // The streaming checksum is a diagnostic. Only verified event bytes and the signed inventory establish custody.
  try { readValueEvents({ workspace, scope: { type: "WORKSPACE" } }); }
  catch { errors.push("value event signatures, inventory or contents invalid"); }
  return { ok: errors.length === 0, errors };
}

export function valuePolicyFilePath(workspace: string): string {
  return valuePolicyPath(workspace);
}
