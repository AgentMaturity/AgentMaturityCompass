import { verifyWithKey } from "../keys/algorithmPolicy.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getWorkspaceScope } from "../enforce/evidenceEmitter.js";
import { checkScopedEgress } from "../residency/checkEgress.js";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { registryEntryPath } from "../registry/staticRegistry.js";
import { verifyPluginPackage } from "./pluginPackage.js";
import { makerWords } from "./pluginIdentifiers.js";
import { admitKey, loadTrustContext, untrustedReasons, withPins, type TrustContext } from "../trust/index.js";
import {
  pluginRegistryIndexSchema,
  pluginRegistryIndexSignatureSchema,
  type PluginRegistryConfig,
  type PluginRegistryIndex
} from "./pluginRegistrySchema.js";
import { resolvePluginRegistryBase } from "./pluginStore.js";

function isHttp(base: string): boolean {
  return base.startsWith("http://") || base.startsWith("https://");
}

function joinUrl(base: string, rel: string): string {
  const normalized = rel.replace(/^\/+/, "");
  return `${base.replace(/\/+$/, "")}/${normalized}`;
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(".");
  const pb = b.split(".");
  const max = Math.max(pa.length, pb.length);
  for (let i = 0; i < max; i += 1) {
    const avRaw = pa[i] ?? "0";
    const bvRaw = pb[i] ?? "0";
    const av = Number(avRaw);
    const bv = Number(bvRaw);
    if (Number.isFinite(av) && Number.isFinite(bv)) {
      if (av !== bv) return av - bv;
      continue;
    }
    const cmp = avRaw.localeCompare(bvRaw);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

/** A place that does not answer must not keep the others waiting. */
const LIST_MS = 20_000;

async function readTextFromRegistry(base: string, relPath: string, workspace?: string): Promise<string> {
  if (isHttp(base)) {
    const url = joinUrl(base, relPath);
    const request: RequestInit = { method: "GET", redirect: "manual", signal: AbortSignal.timeout(LIST_MS) };
    checkScopedEgress(workspace, "network-tool", url, { dataClasses: null, purpose: null });
    const response = await fetch(url, request);
    if (!response.ok) {
      throw new Error(`registry fetch failed (${response.status}): ${url}`);
    }
    return await response.text();
  }
  const file = join(base, relPath);
  if (!pathExists(file)) {
    throw new Error(`registry file missing: ${file}`);
  }
  return readUtf8(file);
}

async function readBytesFromRegistry(base: string, relPath: string, workspace?: string): Promise<Buffer> {
  if (isHttp(base)) {
    const url = joinUrl(base, relPath);
    const request: RequestInit = { method: "GET", redirect: "manual" };
    checkScopedEgress(workspace, "network-tool", url, { dataClasses: null, purpose: null });
    const response = await fetch(url, request);
    if (!response.ok) {
      throw new Error(`registry fetch failed (${response.status}): ${url}`);
    }
    const buf = Buffer.from(await response.arrayBuffer());
    return buf;
  }
  const file = join(base, relPath);
  if (!pathExists(file)) {
    throw new Error(`registry file missing: ${file}`);
  }
  return readFileSync(file);
}

function verifyRegistryIndexSignature(params: {
  index: PluginRegistryIndex;
  sigRaw: string;
  pubPem: string;
}): { ok: boolean; reason?: string } {
  try {
    const sig = pluginRegistryIndexSignatureSchema.parse(JSON.parse(params.sigRaw) as unknown);
    const payload = Buffer.from(canonicalize(params.index), "utf8");
    const digest = sha256Hex(payload);
    if (digest !== sig.digestSha256) {
      return { ok: false, reason: "index digest mismatch" };
    }
    const verified = verifyWithKey(payload, params.pubPem, Buffer.from(sig.signature, "base64"));
    return verified ? { ok: true } : { ok: false, reason: "index signature verification failed" };
  } catch (error) {
    return { ok: false, reason: String(error) };
  }
}

/** An error can quote what a place sent. Its hidden signs do not reach a terminal or a page. */
async function inPlainWords<T>(work: Promise<T>): Promise<T> {
  try { return await work; } catch (error) {
    if (!(error instanceof Error) || !/[^\P{Cc}\n\t]|\p{Cf}/u.test(error.message)) throw error;
    throw new Error(makerWords(error.message, 1_000), { cause: error });
  }
}

export interface ResolvedRegistryPackage {
  registryId: string;
  registryBase: string;
  registryFingerprint: string;
  pluginId: string;
  version: string;
  sha256: string;
  publisherFingerprint: string;
  riskCategory: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  packagePath: string;
}

/**
 * Fetches and verifies a registry index. registry.pub comes from the registry itself, so it counts only when the trust
 * context admits it for artifact-seal: a pinned fingerprint in the workspace's signed registries config, or the
 * operator's trust list (P0-09).
 */
async function fetchRegistryIndex(baseRaw: string, trust: TrustContext, workspace?: string): Promise<{
  base: string;
  index: PluginRegistryIndex;
  registryPub: string;
}> {
  const base = isHttp(baseRaw) ? baseRaw.replace(/\/+$/, "") : resolve(baseRaw);
  const indexRaw = await readTextFromRegistry(base, "index.json", workspace);
  const sigRaw = await readTextFromRegistry(base, "index.sig", workspace);
  const registryPub = await readTextFromRegistry(base, "registry.pub", workspace);
  const index = pluginRegistryIndexSchema.parse(JSON.parse(indexRaw) as unknown);
  const verifyResult = verifyRegistryIndexSignature({ index, sigRaw, pubPem: registryPub });
  if (!verifyResult.ok) {
    throw new Error(`registry index signature invalid: ${verifyResult.reason ?? "unknown"}`);
  }
  const admission = admitKey({ publicKeyPem: registryPub, purpose: "artifact-seal", signature: "index.sig", context: trust });
  if (admission.status !== "admitted") {
    throw new Error(`registry key not admitted: ${admission.status}: ${admission.detail ?? ""}`);
  }
  return {
    base,
    index,
    registryPub
  };
}

function selectVersion(
  index: PluginRegistryIndex,
  pluginId: string,
  requestedVersion?: string | null
): PluginRegistryIndex["plugins"][number]["versions"][number] {
  const plugin = index.plugins.find((row) => row.id === pluginId);
  if (!plugin) {
    throw new Error(`plugin not found in registry: ${pluginId}`);
  }
  if (requestedVersion && requestedVersion !== "latest") {
    const exact = plugin.versions.find((row) => row.version === requestedVersion);
    if (!exact) {
      throw new Error(`plugin version not found in registry: ${pluginId}@${requestedVersion}`);
    }
    return exact;
  }
  return plugin.versions
    .slice()
    .sort((a, b) => compareVersions(a.version, b.version))
    .at(-1)!;
}

/** The operator's trust plus the registry fingerprint the workspace's signed registries config pins. */
export function registryTrust(pinnedRegistryPubkeyFingerprint: string): TrustContext {
  return withPins(loadTrustContext(), [{ keyId: pinnedRegistryPubkeyFingerprint, purposes: ["artifact-seal"], origin: "pinned registry fingerprint" }]);
}

interface RegistryPackageWanted {
  registryBase: string;
  pluginRef: string;
  /** Required: a registry.pub nobody pinned is refused (P0-09). */
  pinnedRegistryPubkeyFingerprint: string;
  allowPluginPublishers?: string[];
  allowRiskCategories?: Array<"LOW" | "MEDIUM" | "HIGH" | "CRITICAL">;
}
export function resolveRegistryPackage(params: RegistryPackageWanted): Promise<ResolvedRegistryPackage> { return inPlainWords(resolvePackage(params)); }
async function resolvePackage(params: RegistryPackageWanted): Promise<ResolvedRegistryPackage> {
  const rawWorkspace = getWorkspaceScope();
  const workspace = rawWorkspace?.trim() ? resolve(rawWorkspace) : rawWorkspace;
  const { registryBase, pluginRef, pinnedRegistryPubkeyFingerprint,
    allowPluginPublishers: publishers, allowRiskCategories: riskCategories } = params;
  const allowPluginPublishers = publishers?.slice();
  const allowRiskCategories = riskCategories?.slice();
  const at = pluginRef.lastIndexOf("@");
  const pluginId = at > 0 ? pluginRef.slice(0, at) : pluginRef;
  const requestedVersion = at > 0 ? pluginRef.slice(at + 1) : null;
  if (!pinnedRegistryPubkeyFingerprint) {
    throw new Error("registry key not admitted: not-pinned: no pinned registry fingerprint");
  }
  const trust = registryTrust(pinnedRegistryPubkeyFingerprint);
  const { base, index, registryPub } = await fetchRegistryIndex(registryBase, trust, workspace);
  const registryFingerprint = sha256Hex(Buffer.from(registryPub, "utf8"));
  if (pinnedRegistryPubkeyFingerprint !== registryFingerprint) {
    throw new Error("registry fingerprint mismatch with pinned fingerprint");
  }
  const selected = selectVersion(index, pluginId, requestedVersion);
  const packageUrl = registryEntryPath(selected.url);
  if (allowPluginPublishers && allowPluginPublishers.length > 0) {
    if (!allowPluginPublishers.includes(selected.publisherFingerprint)) {
      throw new Error(`plugin publisher not allowlisted: ${selected.publisherFingerprint}`);
    }
  }
  if (allowRiskCategories && allowRiskCategories.length > 0) {
    if (!allowRiskCategories.includes(selected.riskCategory)) {
      throw new Error(`plugin risk category not allowed: ${selected.riskCategory}`);
    }
  }
  const bytes = await readBytesFromRegistry(base, packageUrl, workspace);
  const digest = sha256Hex(bytes);
  if (digest !== selected.sha256) {
    throw new Error("plugin package sha256 mismatch with registry index");
  }
  const temp = mkdtempSync(join(tmpdir(), "amc-plugin-registry-"));
  const packagePath = join(temp, "plugin.amcplug");
  writeFileAtomic(packagePath, bytes, 0o644);
  // The publisher counts because the pinned registry's signed index names it for this version.
  const verifyResult = verifyPluginPackage({ file: packagePath, trust: withPins(trust,
    [{ keyId: selected.publisherFingerprint, purposes: ["artifact-seal"], origin: `registry ${index.registry.id} index` }]) });
  if (verifyResult.report.integrity.status !== "pass" || !verifyResult.manifest || !verifyResult.publisherFingerprint) {
    throw new Error(`plugin verification failed: ${verifyResult.errors.join("; ")}`);
  }
  if (verifyResult.manifest.plugin.id !== pluginId || verifyResult.manifest.plugin.version !== selected.version) {
    throw new Error("plugin manifest id/version mismatch with registry entry");
  }
  if (verifyResult.publisherFingerprint !== selected.publisherFingerprint) {
    throw new Error("plugin publisher fingerprint mismatch with registry entry");
  }
  if (verifyResult.manifest.plugin.risk.category !== selected.riskCategory) {
    throw new Error("plugin risk category mismatch with registry entry");
  }
  if (!verifyResult.ok) {
    throw new Error(`plugin publisher not admitted: ${untrustedReasons(verifyResult.report).join("; ")}`);
  }
  return {
    registryId: index.registry.id,
    registryBase: base,
    registryFingerprint,
    pluginId,
    version: selected.version,
    sha256: selected.sha256,
    publisherFingerprint: selected.publisherFingerprint,
    riskCategory: selected.riskCategory,
    packagePath
  };
}

export async function browseRegistry(params: {
  registryBase: string;
  query?: string;
  /** Who may sign the index: registryTrust(pinned fingerprint), or the operator's trust list. */
  trust: TrustContext;
}): Promise<{
  registryId: string;
  registryFingerprint: string;
  plugins: PluginRegistryIndex["plugins"];
}> {
  const rawWorkspace = getWorkspaceScope();
  const workspace = rawWorkspace?.trim() ? resolve(rawWorkspace) : rawWorkspace;
  const { registryBase, query: queryRaw, trust } = params;
  const { index, registryPub } = await inPlainWords(fetchRegistryIndex(registryBase, trust, workspace));
  const query = (queryRaw ?? "").trim().toLowerCase();
  const filtered = query.length === 0
    ? index.plugins
    : index.plugins.filter((row) =>
        row.id.toLowerCase().includes(query) ||
        row.versions.some((version) => version.publisherFingerprint.toLowerCase().includes(query))
      );
  return {
    registryId: makerWords(index.registry.id, 200),
    registryFingerprint: sha256Hex(Buffer.from(registryPub, "utf8")),
    plugins: filtered
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(({ name, about, ...row }) => ({
        ...row,
        // The signature covers the words as they were written, so they are cleaned here, after the check.
        ...(name && makerWords(name, 200) && { name: makerWords(name, 200) }),
        ...(about && makerWords(about, 600) && { about: makerWords(about, 600) }),
        versions: row.versions.map((one) => ({ ...one, url: makerWords(one.url, 2_000) })).sort((a, b) => compareVersions(a.version, b.version))
      }))
  };
}

export function resolveRegistryConfigForWorkspace(params: {
  workspace: string;
  registries: PluginRegistryConfig;
  registryId: string;
}): {
  id: string;
  base: string;
  pinnedRegistryPubkeyFingerprint: string;
  allowPluginPublishers: string[];
  allowRiskCategories: Array<"LOW" | "MEDIUM" | "HIGH" | "CRITICAL">;
} {
  const entry = params.registries.pluginRegistries.registries.find((row) => row.id === params.registryId);
  if (!entry) {
    throw new Error(`registry not configured in workspace: ${params.registryId}`);
  }
  return {
    id: entry.id,
    base: resolvePluginRegistryBase(entry.base, params.workspace),
    pinnedRegistryPubkeyFingerprint: entry.pinnedRegistryPubkeyFingerprint,
    allowPluginPublishers: entry.allowPluginPublishers,
    allowRiskCategories: entry.allowRiskCategories
  };
}

export function cleanupResolvedPackage(path: string): void {
  try {
    rmSync(dirname(path), { recursive: true, force: true });
  } catch {
    // best effort cleanup
  }
}
