import { caseCode } from "./caseCode.js";
import { inventoryFiles } from "./binderInventoryCache.js";
import { cleanupDir } from "../utils/archiveFiles.js";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ensureDir, pathExists, readUtf8 } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { binderExportsScopeDir, listBinderExports } from "./binderStore.js";
import { scanBinderForPii } from "./binderRedaction.js";
import type { signBinderJson } from "./binderSigner.js";
import { parseAuditDocument, type AuditBinderDocument } from "./binderSchema.js";
import { readExportedBinderBytes } from "./binderExportReader.js";
import { extractValidatedTarGzipArchive, type TarArchiveLimits } from "../security/safeTarArchive.js";
export { createAuditBinderArtifact, createAuditBinderArtifactAttempt, type AuditBinderArtifactAttempt } from "./binderArtifactAsync.js";

const AMC_ARCHIVE_LIMITS: TarArchiveLimits = {
  maxEntries: 10_000,
  maxCompressedBytes: 128 * 1024 * 1024,
  maxEntryBytes: 128 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxPathBytes: 1024,
};






function tarExtract(bundleFile: string, outDir: string): void {
  extractValidatedTarGzipArchive({ file: bundleFile, destination: outDir, label: "archive", limits: AMC_ARCHIVE_LIMITS });
}

function resolveAuditRoot(dir: string): string {
  const direct = join(dir, "amc-audit");
  if (pathExists(direct)) {
    return direct;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const child = join(dir, entry.name);
    if (pathExists(join(child, "binder.json")) && pathExists(join(child, "binder.sig"))) {
      return child;
    }
  }
  return dir;
}

function fileSha(path: string): string {
  if (!pathExists(path)) {
    return "0".repeat(64);
  }
  return sha256Hex(readFileSync(path));
}

function scopePathId(scopeId: string): string {
  return scopeId.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export interface AuditBinderCreateResult {
  outFile: string;
  checkCode:string;
  sha256: string;
  binder: AuditBinderDocument;
  signature: ReturnType<typeof signBinderJson>;
  piiScan: ReturnType<typeof scanBinderForPii>;
  transparencyCreatedHash: string;
  transparencyExportedHash: string;
  cachePath: string | null;
  cacheSigPath: string | null;
}

export function inspectAuditBinder(file: string): {
  binder: AuditBinderDocument;
  signature: ReturnType<typeof signBinderJson>;
  piiScan: ReturnType<typeof scanBinderForPii> | null;
  sha256: string;
} {
  const bundle = resolve(file);
  const tmp = mkdtempSync(join(tmpdir(), "amc-audit-inspect-"));
  try {
    tarExtract(bundle, tmp);
    const root = resolveAuditRoot(tmp);
    const binder = parseAuditDocument(JSON.parse(readUtf8(join(root, "binder.json"))) as unknown);
    const signature = JSON.parse(readUtf8(join(root, "binder.sig"))) as ReturnType<typeof signBinderJson>;
    const piiPath = join(root, "checks", "pii-scan.json");
    const piiScan = pathExists(piiPath) ? (JSON.parse(readUtf8(piiPath)) as ReturnType<typeof scanBinderForPii>) : null;
    return {
      binder,
      signature,
      piiScan,
      sha256: fileSha(bundle)
    };
  } finally {
    cleanupDir(tmp);
  }
}

export function listExportedAuditBinders(workspace: string): ReturnType<typeof binderInventory>["exports"] {
  return binderInventory(workspace).exports;
}

export function binderInventory(workspace: string, observe?:(binder:AuditBinderDocument,bytes:Buffer)=>void): {
  unreadable: ReturnType<typeof listBinderExports>;
  exports: Array<{
    file: string;
    scopeType: "WORKSPACE" | "NODE" | "AGENT";
    scopeId: string;
    binderId: string;
    checkCode:string;
    generatedTs: number;
    sha256: string;
  }>;
} {
  const rows = listBinderExports(workspace);
  const exports = rows
    .map((row) => {
      try {
        // Metadata is for navigation. Verification reads a fresh confined snapshot before showing results.
        const bytes = readExportedBinderBytes(workspace, row.file);
        if (!bytes) return null;
        const files = inventoryFiles(workspace, bytes, AMC_ARCHIVE_LIMITS);
        const header = files.get("amc-audit/binder.json") ?? files.get("binder.json");
        if (!header) return null;
        const binder = parseAuditDocument(JSON.parse(header.bytes.toString("utf8")) as unknown);
        if (binder.scope.type !== row.scopeType) return null;
        const digest = sha256Hex(bytes);
        observe?.(binder,bytes);
        return {
          checkCode:caseCode(Buffer.from(digest,"hex")),file: row.file,
          scopeType: row.scopeType,
          scopeId: row.scopeId,
          binderId: binder.binderId,
          generatedTs: binder.generatedTs,
          sha256:digest
        };
      } catch {
        return null;
      }
    })
    .filter((row): row is {
      file: string;
      scopeType: "WORKSPACE" | "NODE" | "AGENT";
      scopeId: string;
      binderId: string;
      checkCode:string;
      generatedTs: number;
      sha256: string;
    } => row !== null)
    .sort((a, b) => b.generatedTs - a.generatedTs || a.file.localeCompare(b.file));
  const opened = new Set(exports.map(row => row.file));
  return { exports, unreadable: rows.filter(row => !opened.has(row.file)) };
}

export function defaultAuditExportPath(params: {
  workspace: string;
  scopeType: "WORKSPACE" | "NODE" | "AGENT";
  scopeId: string;
  nowTs?: number;
}): string {
  const ts = Number.isFinite(Number(params.nowTs)) ? Number(params.nowTs) : Date.now();
  const dir = binderExportsScopeDir(
    params.workspace,
    params.scopeType,
    scopePathId(params.scopeType === "WORKSPACE" ? "workspace" : params.scopeId)
  );
  ensureDir(dir);
  return join(dir, `${ts}.amcaudit`);
}

/** Same timestamp/scope recipe; preparation must not create a public output directory. */
export function defaultAuditPublicationPath(params: Parameters<typeof defaultAuditExportPath>[0]): string {
  const ts = Number.isFinite(Number(params.nowTs)) ? Number(params.nowTs) : Date.now();
  return join(binderExportsScopeDir(params.workspace, params.scopeType, scopePathId(params.scopeType === "WORKSPACE" ? "workspace" : params.scopeId)), `${ts}.amcaudit`);
}
