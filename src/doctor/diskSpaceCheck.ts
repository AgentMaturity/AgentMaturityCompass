import { statfsSync } from "node:fs";
import type { DoctorCheck } from "./doctorRules.js";

/** From here on AMC may stop in the middle of a record. */
const NEARLY_NOTHING_MB = 100;

/** Says that the disk is getting full before AMC cannot save any more. The limit is the one of the readiness check (AMC_MIN_FREE_DISK_MB). */
export function diskSpaceCheck(workspace: string, env: NodeJS.ProcessEnv = process.env, free: (path: string) => number | null = freeMb): DoctorCheck {
  const id = "disk-space", there = free(workspace), wanted = Number(env.AMC_MIN_FREE_DISK_MB), least = Number.isFinite(wanted) && wanted >= 1 ? wanted : 1_024;
  if (there === null) return { id, status: "INFO", message: "AMC cannot tell how much room this disk has." };
  const room = there >= 1_024 ? `${(there / 1_024).toFixed(there >= 10_240 ? 0 : 1)} GB` : `${there} MB`;
  if (there >= least) return { id, status: "PASS", message: `The disk of this workspace has ${room} free.` };
  return { id, status: there < NEARLY_NOTHING_MB ? "FAIL" : "WARN", message: `Only ${room} are free on this disk. AMC cannot save chats and records on a full disk. Make room before you go on.`,
    fixHint: "Run: amc maintenance stats" };
}

function freeMb(path: string): number | null {
  try { const { bavail, bsize } = statfsSync(path); return Math.floor(bavail * bsize / 1_048_576); } catch { return null; }
}
