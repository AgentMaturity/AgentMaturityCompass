import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { artifactSigPath, trySignArtifactFile } from "../lifecycle/artifactSignature.js";
import { containedExists, readContainedStream, recordDirectory, writeContained } from "../utils/containedFs.js";
import type { RuntimeManagedRun, RuntimeRunEvent } from "./runManager.js";

export function readRuntimeRecord<T extends RuntimeManagedRun | RuntimeRunEvent>(
  workspace: string, path: string, agentId: string, runId: string
): T | null {
  const dir = recordDirectory(workspace, dirname(path));
  if (!dir) return null;
  return readContainedStream(dir, basename(path), fd => {
    const record = JSON.parse(readFileSync(fd, "utf8")) as T;
    if (record.agentId !== agentId || record.runId !== runId) throw new Error("Runtime record is for a different run.");
    return record;
  });
}

/** The signature path is part of the record. Sign the exact publication bytes including that path. */
export function writeRuntimeRecord<T extends RuntimeManagedRun | RuntimeRunEvent>(
  workspace: string, path: string, record: T, artifactKind: "runtime-run-state" | "runtime-run-event"
): T {
  const dir = recordDirectory(workspace, dirname(path), true)!;
  const name = basename(path);
  const signed = { ...record, signaturePath: artifactSigPath(path) };
  const bytes = Buffer.from(`${JSON.stringify(signed, null, 2)}\n`);
  containedExists(dir, basename(signed.signaturePath));
  writeContained(dir, name, bytes, 0o644);
  if (trySignArtifactFile({ workspace, path, artifactKind, bytes })) return signed;
  // Preserve the existing unsigned mode when the signing key is unavailable.
  const unsigned = { ...record, signaturePath: null };
  writeContained(dir, name, `${JSON.stringify(unsigned, null, 2)}\n`, 0o644);
  return unsigned;
}
