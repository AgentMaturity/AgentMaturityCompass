import { basename, join } from "node:path";
import { readdirSync } from "node:fs";
import YAML from "yaml";
import { z } from "zod";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { containedPath } from "../utils/pathSafety.js";
import { verifySignedFileWithAuditor, signFileWithAuditor } from "../org/orgSigner.js";
import { captureOrgFiles, publishOrgPairs } from "../org/preparedOrgPairs.js";
import { PASSPORT_POLICY_CONFIGURED, witnessConfiguration } from "../transparency/configWitness.js";
import { defaultPassportPolicy, passportPolicySchema, type PassportPolicy } from "./passportPolicySchema.js";
import { passportJsonSchema, type PassportJson } from "./passportSchema.js";
import { signedPassportRevocation } from "./passportRevocationList.js";

function scopeSegment(scopeType: "WORKSPACE" | "NODE" | "AGENT"): string {
  if (scopeType === "WORKSPACE") return "workspace";
  if (scopeType === "NODE") return "node";
  return "agent";
}

function passportRoot(workspace: string): string {
  return join(workspace, ".amc", "passport");
}

export function passportPolicyPath(workspace: string): string {
  return join(passportRoot(workspace), "policy.yaml");
}

export function passportPolicySigPath(workspace: string): string {
  return `${passportPolicyPath(workspace)}.sig`;
}

export function passportExportsDir(workspace: string): string {
  return join(passportRoot(workspace), "exports");
}

function passportCacheDir(workspace: string): string {
  return join(passportRoot(workspace), "cache");
}

function passportRevocationsPath(workspace: string): string {
  return join(passportRoot(workspace), "revocations.json");
}

export function passportLatestCachePath(
  workspace: string,
  scopeType: "WORKSPACE" | "NODE" | "AGENT",
  scopeId: string
): string {
  const dir = passportCacheDir(workspace);
  const name = `latest_${scopeSegment(scopeType)}_${scopeId}.json`;
  const full = containedPath(dir, "the passport cache folder", name);
  // A direct child whose name survives resolution unchanged: an id with a separator could otherwise name another scope's cache file.
  if (basename(full) !== name) {
    throw new Error(`path escapes the passport cache folder: ${JSON.stringify(name)}`);
  }
  return join(dir, name);
}

export function passportLatestCacheSigPath(
  workspace: string,
  scopeType: "WORKSPACE" | "NODE" | "AGENT",
  scopeId: string
): string {
  return `${passportLatestCachePath(workspace, scopeType, scopeId)}.sig`;
}

export function passportExportsScopeDir(
  workspace: string,
  scopeType: "WORKSPACE" | "NODE" | "AGENT",
  scopeId: string
): string {
  return join(passportExportsDir(workspace), scopeSegment(scopeType), scopeId);
}

function ensurePassportDirs(workspace: string): void {
  ensureDir(passportRoot(workspace));
  ensureDir(passportExportsDir(workspace));
  ensureDir(passportCacheDir(workspace));
}

const passportRevocationEntrySchema = z.object({
  passportId: z.string().min(1),
  revokedTs: z.number().int(),
  reason: z.string().min(1).nullable(),
  revokedBy: z.string().min(1).nullable()
});

const passportRevocationFileSchema = z.object({
  v: z.literal(1),
  revocations: z.record(z.string(), passportRevocationEntrySchema)
});

export type PassportRevocationEntry = z.infer<typeof passportRevocationEntrySchema>;

function loadPassportRevocationFile(workspace: string): z.infer<typeof passportRevocationFileSchema> {
  const path = passportRevocationsPath(workspace);
  if (!pathExists(path)) {
    return {
      v: 1,
      revocations: {}
    };
  }
  return passportRevocationFileSchema.parse(JSON.parse(readUtf8(path)) as unknown);
}

function savePassportRevocationFile(workspace: string, data: z.infer<typeof passportRevocationFileSchema>): string {
  ensurePassportDirs(workspace);
  const path = passportRevocationsPath(workspace);
  writeFileAtomic(path, JSON.stringify(passportRevocationFileSchema.parse(data), null, 2), 0o644);
  return path;
}

export function getPassportRevocation(workspace: string, passportId: string): PassportRevocationEntry | null {
  const file = loadPassportRevocationFile(workspace);
  return file.revocations[passportId] ?? null;
}

/**
 * Whether this workspace revoked `passportId`, from the signed list first, then the older local file (which can only add
 * revocations). Throws when the signed list does not verify or is older than one already seen: callers fail closed.
 */
export function passportRevocationStatus(workspace: string, passportId: string): { revokedTs: number; reason: string | null; recordedIn: "signed-list" | "local-file" } | null {
  const signed = signedPassportRevocation(workspace, passportId);
  if (signed !== null) return { revokedTs: Date.parse(signed.revokedAt), reason: signed.reason, recordedIn: "signed-list" };
  const local = getPassportRevocation(workspace, passportId);
  return local === null ? null : { revokedTs: local.revokedTs, reason: local.reason, recordedIn: "local-file" };
}

export function revokePassport(params: {
  workspace: string;
  passportId: string;
  reason?: string | null;
  revokedBy?: string | null;
}): PassportRevocationEntry {
  const file = loadPassportRevocationFile(params.workspace);
  const reason = (params.reason ?? "").trim();
  const revokedBy = (params.revokedBy ?? "").trim();
  const current = file.revocations[params.passportId];
  const entry: PassportRevocationEntry = {
    passportId: params.passportId,
    revokedTs: current?.revokedTs ?? Date.now(),
    reason: reason.length > 0 ? reason : (current?.reason ?? null),
    revokedBy: revokedBy.length > 0 ? revokedBy : (current?.revokedBy ?? null)
  };
  file.revocations[params.passportId] = passportRevocationEntrySchema.parse(entry);
  savePassportRevocationFile(params.workspace, file);
  return entry;
}

export function savePassportPolicy(workspace: string, policy: PassportPolicy): {
  path: string;
  sigPath: string;
} {
  const path = passportPolicyPath(workspace), bytes = Buffer.from(YAML.stringify(passportPolicySchema.parse(policy)));
  const before = captureOrgFiles([path, passportPolicySigPath(workspace)], workspace);
  ensurePassportDirs(workspace);
  const saved = publishOrgPairs(workspace, [{ path, bytes }], {}, before)[0]!;
  witnessConfiguration(workspace, PASSPORT_POLICY_CONFIGURED, path, bytes);
  return saved;
}

function initPassportPolicy(workspace: string): {
  path: string;
  sigPath: string;
  policy: PassportPolicy;
} {
  const policy = defaultPassportPolicy();
  const saved = savePassportPolicy(workspace, policy);
  return {
    ...saved,
    policy
  };
}

export function loadPassportPolicy(workspace: string): PassportPolicy {
  const path = passportPolicyPath(workspace);
  if (!pathExists(path)) {
    return initPassportPolicy(workspace).policy;
  }
  return passportPolicySchema.parse(YAML.parse(readUtf8(path)) as unknown);
}

export function verifyPassportPolicySignature(workspace: string): ReturnType<typeof verifySignedFileWithAuditor> {
  return verifySignedFileWithAuditor(workspace, passportPolicyPath(workspace));
}

export function savePassportCache(params: {
  workspace: string;
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  scopeId: string;
  passport: PassportJson;
}): {
  path: string;
  sigPath: string;
} {
  ensurePassportDirs(params.workspace);
  const path = passportLatestCachePath(params.workspace, params.scopeType, params.scopeId);
  writeFileAtomic(path, JSON.stringify(passportJsonSchema.parse(params.passport), null, 2), 0o644);
  const sigPath = signFileWithAuditor(params.workspace, path);
  return {
    path,
    sigPath
  };
}

export function loadPassportCache(params: {
  workspace: string;
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  scopeId: string;
}): PassportJson | null {
  const path = passportLatestCachePath(params.workspace, params.scopeType, params.scopeId);
  if (!pathExists(path)) {
    return null;
  }
  return passportJsonSchema.parse(JSON.parse(readUtf8(path)) as unknown);
}

export function verifyPassportCacheSignature(params: {
  workspace: string;
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  scopeId: string;
}): ReturnType<typeof verifySignedFileWithAuditor> | {
  valid: true;
  signatureExists: false;
  reason: null;
  path: string;
  sigPath: string;
} {
  const path = passportLatestCachePath(params.workspace, params.scopeType, params.scopeId);
  if (!pathExists(path)) {
    return {
      valid: true,
      signatureExists: false,
      reason: null,
      path,
      sigPath: `${path}.sig`
    };
  }
  return verifySignedFileWithAuditor(params.workspace, path);
}

export function listPassportExportFiles(workspace: string): string[] {
  const root = passportExportsDir(workspace);
  if (!pathExists(root)) {
    return [];
  }
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (entry.isFile() && entry.name.endsWith(".amcpass")) {
        out.push(full);
      }
    }
  };
  walk(root);
  return out.sort((a, b) => b.localeCompare(a));
}

export { savePassportPolicyAsync, loadPassportPolicyAsync,
  savePassportCacheAsync, preparePassportCacheAsync } from "./passportPairPublication.js";
