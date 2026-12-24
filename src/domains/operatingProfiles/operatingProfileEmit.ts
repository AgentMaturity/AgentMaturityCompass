import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathExists, readUtf8, writeFileAtomic } from "../../utils/fs.js";
import type { Domain } from "../domainRegistry.js";
import { buildOperatingProfile } from "./operatingProfileBuilder.js";
import type { OperatingProfile, OperatingProfileConsistency } from "./operatingProfileTypes.js";

export const OPERATING_PROFILE_DIR = "amc-operating-profiles";

export interface EmitOperatingProfileInput {
  workspacePath: string;
  station: Domain;
  agentId: string;
  dryRun?: boolean;
  outputPath?: string;
  generatedAt?: string;
}

export interface EmitOperatingProfileResult {
  station: Domain;
  riskTier: OperatingProfile["riskTier"];
  path: string;
  written: boolean;
  /** Set when the file at `path` stays, because it is signed or differs from the profile AMC would write. The other fields describe that one. */
  kept?: true;
  consistency: OperatingProfileConsistency;
  profile: OperatingProfile;
}

export function defaultOperatingProfilePath(workspacePath: string, agentId: string, station: Domain): string {
  return join(resolve(workspacePath), OPERATING_PROFILE_DIR, agentId, `${station}.operating-profile.json`);
}

/**
 * `.amc/**` holds signed configs. A profile is a proposal the operator signs
 * with the existing commands, never a write into that tree — so any target
 * under `<workspace>/.amc` is refused before anything is built.
 */
export function assertOutsideSignedConfigTree(workspacePath: string, targetPath: string): void {
  const signedRoot = join(resolve(workspacePath), ".amc");
  const rel = relative(signedRoot, resolve(targetPath));
  const inside = rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
  if (inside) {
    throw new Error(`Refusing to write an operating profile under ${signedRoot}: .amc/** is reserved for signed configs; sign with the existing commands instead.`);
  }
}

/** Resolves the profile target and refuses it when it sits under `.amc/`; callers run this before any other write. */
export function resolveOperatingProfilePath(input: Pick<EmitOperatingProfileInput, "workspacePath" | "agentId" | "station" | "outputPath">): string {
  const workspacePath = resolve(input.workspacePath);
  const agentId = input.agentId.trim() || "default";
  const path = input.outputPath
    ? (isAbsolute(input.outputPath) ? input.outputPath : resolve(workspacePath, input.outputPath))
    : defaultOperatingProfilePath(workspacePath, agentId, input.station);
  assertOutsideSignedConfigTree(workspacePath, path);
  return path;
}

/** The text without the day it was written, which is the one thing that differs between two profiles AMC writes. */
function undated(text: string): string {
  return text.replace(/"updatedAt": "[^"]*"/g, "");
}

export function emitOperatingProfile(input: EmitOperatingProfileInput): EmitOperatingProfileResult {
  const agentId = input.agentId.trim() || "default";
  const path = resolveOperatingProfilePath(input);

  const profile = buildOperatingProfile({ station: input.station, agentId, generatedAt: input.generatedAt });
  const text = `${JSON.stringify(profile, null, 2)}\n`;
  // A person reviews and signs this file, so a review or a signature beside it is worth more than a fresh copy.
  const kept = pathExists(path) && (pathExists(`${path}.sig`) || undated(readUtf8(path)) !== undated(text));
  const written = input.dryRun !== true && !kept;
  if (written) {
    writeFileAtomic(path, text, 0o644);
  }
  return {
    station: input.station,
    riskTier: profile.riskTier,
    path,
    written,
    ...(kept ? { kept } : {}),
    consistency: profile.consistency,
    profile
  };
}
