import { readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { pathExists } from "../utils/fs.js";

export type SqliteSyncMode = "OFF" | "NORMAL" | "FULL" | "EXTRA";

export function ledgerSynchronousMode(): SqliteSyncMode {
  const raw = (process.env.AMC_LEDGER_SQLITE_SYNCHRONOUS ?? "FULL").trim().toUpperCase();
  if (raw === "OFF" || raw === "NORMAL" || raw === "FULL" || raw === "EXTRA") {
    return raw;
  }
  return "FULL";
}

/**
 * A published head can stop work after recovery. On macOS FULL alone may leave the WAL
 * in the drive cache, so ask SQLite for F_FULLFSYNC before the commit becomes visible.
 * Operators may explicitly opt out through the environment.
 */
export function ledgerFullFsync(workspace: string): boolean {
  const env = process.env.AMC_LEDGER_FULLFSYNC;
  if (env === "1" || env === "true") return true;
  if (env === "0" || env === "false") return false;
  if (process.platform === "darwin") return true;
  try {
    const configPath = join(workspace, ".amc", "amc.config.yaml");
    if (!pathExists(configPath)) return false;
    const parsed = YAML.parse(readFileSync(configPath, "utf8")) as
      | { security?: { durability?: unknown } }
      | null;
    return parsed?.security?.durability === "power-loss";
  } catch {
    return false;
  }
}
