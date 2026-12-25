import { createPrivateKey, sign } from "node:crypto";
import { verifyWithKey } from "../keys/algorithmPolicy.js";
import { copyFileSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join, relative, resolve } from "node:path";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { assertNoRegistryYet, assertRegistryKeyMatches, listenRegistryServer, moveLegacyRegistryKey, newRegistryKeyPair, readRegistryFile, registryEntryPath, RegistryRefused, resolveRegistryRequest, rotateRegistryKey, storeRegistryKey } from "../registry/staticRegistry.js";
import { z } from "zod";
import { ensureDir, pathExists, readUtf8, writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { assertDistinctPath } from "../utils/pathSafety.js";
import { verifyPluginPackage } from "./pluginPackage.js";
import { checkSignature, loadTrustContext, untrustedReasons, verdictExitCode, buildVerifierReport, type TrustContext, type VerifierReportV1 } from "../trust/index.js";
import {
  pluginRegistryIndexSchema,
  pluginRegistryIndexSignatureSchema,
  type PluginRegistryIndex
} from "./pluginRegistrySchema.js";
import { publisherFingerprintFromPublicPem } from "./pluginSigner.js";

const PLUGIN_LAYOUT = { content: "packages", artifact: "plugin.amcplug" } as const;

function registryIndexPath(dir: string): string {
  return join(dir, "index.json");
}

function registryIndexSigPath(dir: string): string {
  return join(dir, "index.sig");
}

function registryPubPath(dir: string): string {
  return join(dir, "registry.pub");
}

function signIndex(index: PluginRegistryIndex, privatePem: string) {
  const payload = Buffer.from(canonicalize(index), "utf8");
  const digest = sha256Hex(payload);
  const signature = sign(null, payload, createPrivateKey(privatePem)).toString("base64");
  return pluginRegistryIndexSignatureSchema.parse({
    digestSha256: digest,
    signature,
    signedTs: Date.now(),
    signer: "registry"
  });
}

function verifyIndex(index: PluginRegistryIndex, sigB64: string, pubPem: string): boolean {
  try {
    return verifyWithKey(
      Buffer.from(canonicalize(index), "utf8"),
      pubPem,
      Buffer.from(sigB64, "base64")
    );
  } catch {
    return false;
  }
}

function loadIndex(dir: string): PluginRegistryIndex {
  const indexPath = registryIndexPath(dir);
  if (!pathExists(indexPath)) {
    throw new Error(`registry index missing: ${indexPath}`);
  }
  return pluginRegistryIndexSchema.parse(JSON.parse(readUtf8(indexPath)) as unknown);
}

/** The index as its own signature admits it: nothing is added to, or signed again over, a list that was edited. */
function loadSignedIndex(dir: string): PluginRegistryIndex {
  const index = loadIndex(dir);
  const sig = pluginRegistryIndexSignatureSchema.parse(JSON.parse(readUtf8(registryIndexSigPath(dir))) as unknown);
  if (!verifyIndex(index, sig.signature, readUtf8(registryPubPath(dir)))) {
    throw new RegistryRefused("registry index signature does not verify under registry.pub. Nothing was changed. If a key change was interrupted, "
      + "put your copies of registry.pub, index.json and index.sig back and run it again.");
  }
  return index;
}

/** `init`, `publish` and `rotate-key` read and write one registry after another, never at the same time. */
function withPluginRegistryLock<T>(dir: string, operation: () => T): T {
  return withControlFileLock({ root: dir, name: "plugin-registry-publication", operation });
}

function saveIndex(dir: string, index: PluginRegistryIndex, privatePem: string): void {
  const indexPath = registryIndexPath(dir);
  const sigPath = registryIndexSigPath(dir);
  writeFileAtomic(indexPath, `${canonicalize(index)}\n`, 0o644);
  const signature = signIndex(index, privatePem);
  writeFileAtomic(sigPath, `${canonicalize(signature)}\n`, 0o644);
}

function packageTargetPath(dir: string, pluginId: string, version: string): string {
  return join(dir, "packages", pluginId, version, "plugin.amcplug");
}

interface PluginRegistryInit { dir: string; registryId?: string; registryName?: string; keyOut?: string }

/** The private key is written outside `dir` (see storeRegistryKey), so `serve` can never publish it. */
export function initPluginRegistry(params: PluginRegistryInit): ReturnType<typeof createPluginRegistry> {
  const dir = resolve(params.dir);
  return withPluginRegistryLock(dir, () => createPluginRegistry({ ...params, dir }));
}

function createPluginRegistry(params: PluginRegistryInit): {
  dir: string;
  indexPath: string;
  sigPath: string;
  pubPath: string;
  keyPath: string;
  fingerprint: string;
  movedLegacyKeyTo: string | null;
} {
  const { dir } = params;
  assertNoRegistryYet("plugin", dir);
  ensureDir(join(dir, "packages"));
  const movedLegacyKeyTo = moveLegacyRegistryKey("plugin", dir);
  const { privatePem, publicPem } = newRegistryKeyPair();
  const keyPath = storeRegistryKey("plugin", dir, privatePem, params.keyOut);
  const pubPath = registryPubPath(dir);
  writeFileAtomic(pubPath, publicPem, 0o644);

  const index = pluginRegistryIndexSchema.parse({
    v: 1,
    registry: {
      id: params.registryId ?? `amc.registry.${Date.now()}`,
      name: params.registryName ?? "AMC Registry",
      issuerFingerprint: publisherFingerprintFromPublicPem(publicPem),
      updatedTs: Date.now()
    },
    plugins: []
  });
  saveIndex(dir, index, privatePem);
  return {
    dir,
    indexPath: registryIndexPath(dir),
    sigPath: registryIndexSigPath(dir),
    pubPath,
    keyPath,
    fingerprint: index.registry.issuerFingerprint,
    movedLegacyKeyTo
  };
}

/**
 * Verifies a plugin registry directory. registry.pub and --pubkey only locate the signer; index.sig needs a key the
 * trust context admits for artifact-seal (P0-09). ok equals report.trusted.
 */
export function verifyPluginRegistry(dirRaw: string, trust: TrustContext, pubkeyPath?: string): {
  ok: boolean;
  errors: string[];
  index: PluginRegistryIndex | null;
  report: VerifierReportV1;
} {
  const dir = resolve(dirRaw);
  const errors: string[] = [];
  const signatures: VerifierReportV1["issuerAdmission"]["signatures"] = [];
  const indexPath = registryIndexPath(dir);
  const sigPath = registryIndexSigPath(dir);
  const pubPath = registryPubPath(dir);
  let index: PluginRegistryIndex | null = null;
  const finish = () => {
    const report = buildVerifierReport({ artifact: { kind: "plugin-registry", path: dir, sha256: pathExists(indexPath) ? sha256Hex(readFileSync(indexPath)) : "0".repeat(64) },
      context: trust, integrityErrors: errors, signatures, anchoring: { status: "not-applicable", detail: null } });
    return { ok: report.trusted, errors, index, report };
  };
  if (!pathExists(indexPath) || !pathExists(sigPath) || !pathExists(pubPath)) {
    errors.push("registry missing index/index.sig/registry.pub");
    return finish();
  }
  try {
    index = loadIndex(dir);
  } catch (error) {
    errors.push(`invalid index.json: ${String(error)}`);
  }
  try {
    const sig = pluginRegistryIndexSignatureSchema.parse(JSON.parse(readUtf8(sigPath)) as unknown);
    const parsed = index;
    if (parsed) {
      const payloadDigest = sha256Hex(Buffer.from(canonicalize(parsed), "utf8"));
      if (payloadDigest !== sig.digestSha256) {
        errors.push("index signature digest mismatch");
      }
      const check = checkSignature({ signature: "index.sig", purpose: "artifact-seal", context: trust, claimedSignedAt: sig.signedTs,
        candidates: [pubkeyPath ? readUtf8(resolve(pubkeyPath)) : null, readUtf8(pubPath)], verify: (pem) => verifyIndex(parsed, sig.signature, pem) });
      signatures.push(check.admission);
      if (!check.verified) {
        errors.push("index signature verification failed");
      }
      if (parsed.registry.issuerFingerprint !== check.admission.keyId) {
        errors.push("index issuer fingerprint does not match registry.pub");
      }
    }
  } catch (error) {
    errors.push(`invalid index.sig: ${String(error)}`);
  }
  if (index) {
    for (const plugin of index.plugins) {
      for (const version of plugin.versions) {
        let packagePath: string;
        try {
          packagePath = join(dir, registryEntryPath(version.url));
        } catch (error) {
          errors.push((error as Error).message);
          continue;
        }
        const shaPath = `${packagePath}.sha256`;
        if (!pathExists(packagePath)) {
          errors.push(`missing package file: ${version.url}`);
          continue;
        }
        const digest = sha256Hex(readFileSync(packagePath));
        if (digest !== version.sha256) {
          errors.push(`package sha mismatch: ${version.url}`);
        }
        if (pathExists(shaPath)) {
          const shaFile = readUtf8(shaPath).trim();
          if (shaFile !== digest) {
            errors.push(`package sha file mismatch: ${version.url}.sha256`);
          }
        }
      }
    }
  }
  return finish();
}

interface PluginRegistryPublish { dir: string; pluginFile: string; registryKeyPath: string; /** The list also says its name and what it is for. */ words?: boolean }

export function publishPluginToRegistry(params: PluginRegistryPublish): ReturnType<typeof publishUnderLock> {
  const dir = resolve(params.dir);
  loadIndex(dir);
  return withPluginRegistryLock(dir, () => publishUnderLock({ ...params, dir }));
}

function publishUnderLock(params: PluginRegistryPublish): {
  pluginId: string;
  version: string;
  targetPath: string;
  indexPath: string;
  sigPath: string;
} {
  const { dir } = params;
  const pluginFile = resolve(params.pluginFile);
  const registryKey = readUtf8(resolve(params.registryKeyPath));
  const issuer = assertRegistryKeyMatches(dir, registryKey);
  // Integrity only: publishing is the registry operator vouching for this publisher, by signing the index that names it.
  const verified = verifyPluginPackage({ file: pluginFile, trust: { ...loadTrustContext(), allowUnpinned: true } });
  if (verdictExitCode(verified.report) === 1 || !verified.manifest || !verified.publisherFingerprint) {
    throw new Error(`plugin verify failed before publish: ${untrustedReasons(verified.report).join("; ")}`);
  }
  const index = loadSignedIndex(dir);
  if (index.registry.issuerFingerprint !== issuer) throw new RegistryRefused("registry index issuer does not match registry.pub");
  const pluginId = verified.manifest.plugin.id;
  const version = verified.manifest.plugin.version;
  const target = packageTargetPath(dir, pluginId, version);
  assertDistinctPath(dir, target);
  ensureDir(dirname(target));
  copyFileSync(pluginFile, target);
  const digest = sha256Hex(readFileSync(target));
  writeFileAtomic(`${target}.sha256`, `${digest}\n`, 0o644);

  const rel = relative(dir, target).replace(/\\/g, "/");
  const pluginEntry = index.plugins.find((row) => row.id === pluginId);
  if (!pluginEntry) {
    index.plugins.push({
      id: pluginId,
      versions: [
        {
          version,
          sha256: digest,
          url: rel,
          publisherFingerprint: verified.publisherFingerprint,
          riskCategory: verified.manifest.plugin.risk.category
        }
      ]
    });
  } else {
    const existingVersion = pluginEntry.versions.find((row) => row.version === version);
    if (existingVersion) {
      existingVersion.sha256 = digest;
      existingVersion.url = rel;
      existingVersion.publisherFingerprint = verified.publisherFingerprint;
      existingVersion.riskCategory = verified.manifest.plugin.risk.category;
    } else {
      pluginEntry.versions.push({
        version,
        sha256: digest,
        url: rel,
        publisherFingerprint: verified.publisherFingerprint,
        riskCategory: verified.manifest.plugin.risk.category
      });
      pluginEntry.versions.sort((a, b) => a.version.localeCompare(b.version));
    }
  }
  if (params.words) {
    const { name, description } = verified.manifest.plugin;
    Object.assign(index.plugins.find((row) => row.id === pluginId)!, { name: name.slice(0, 200), about: description.slice(0, 2_000) });
  }
  index.plugins.sort((a, b) => a.id.localeCompare(b.id));
  index.registry.updatedTs = Date.now();
  saveIndex(dir, pluginRegistryIndexSchema.parse(index), registryKey);
  return {
    pluginId,
    version,
    targetPath: target,
    indexPath: registryIndexPath(dir),
    sigPath: registryIndexSigPath(dir)
  };
}

function staticContentType(path: string): string {
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  if (path.endsWith(".sig")) return "application/json; charset=utf-8";
  if (path.endsWith(".pub")) return "text/plain; charset=utf-8";
  if (path.endsWith(".sha256")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

export async function servePluginRegistry(params: {
  dir: string;
  port: number;
  host?: string;
}): Promise<{
  host: string;
  port: number;
  movedLegacyKeyTo: string | null;
  close: () => Promise<void>;
}> {
  const dir = resolve(params.dir);
  const host = params.host ?? "127.0.0.1";
  const movedLegacyKeyTo = moveLegacyRegistryKey("plugin", dir);
  const server = createServer((req, res) => {
    const method = (req.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.statusCode = 405;
      res.end("method not allowed");
      return;
    }
    const file = resolveRegistryRequest(dir, PLUGIN_LAYOUT, req.url);
    if (file === null) {
      res.statusCode = 404;
      res.end("not found");
      return;
    }
    const body = readRegistryFile(file, res);
    if (body === null) return;
    res.statusCode = 200;
    res.setHeader("content-type", staticContentType(file));
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("cache-control", "no-store");
    if (method === "HEAD") {
      res.end();
      return;
    }
    res.end(body);
  });
  const port = await listenRegistryServer(server, params.port, host);
  return {
    host,
    port,
    movedLegacyKeyTo,
    close: () =>
      new Promise<void>((resolvePromise, rejectPromise) =>
        server.close((error) => (error ? rejectPromise(error) : resolvePromise()))
      )
  };
}

/** `plugin registry rotate-key`: the current index must verify under registry.pub before it is re-signed. */
export function rotatePluginRegistryKey(params: { dir: string; registryKeyPath: string; keyOut?: string }) {
  const dir = resolve(params.dir);
  loadIndex(dir);
  return withPluginRegistryLock(dir, () => rotateRegistryKey({ kind: "plugin", dir, registryKeyPath: params.registryKeyPath, keyOut: params.keyOut,
    index: loadSignedIndex(dir), prepare: (next, keys) => {
      const parsed = pluginRegistryIndexSchema.parse(next);
      const signature = signIndex(parsed, keys.privatePem);
      return () => {
        writeFileAtomic(registryPubPath(dir), keys.publicPem, 0o644);
        writeFileAtomic(registryIndexPath(dir), `${canonicalize(parsed)}\n`, 0o644);
        writeFileAtomic(registryIndexSigPath(dir), `${canonicalize(signature)}\n`, 0o644);
      };
    } }));
}

export function readRegistryPublicKey(dirRaw: string): string {
  return readUtf8(registryPubPath(resolve(dirRaw)));
}

export function readRegistryIndex(dirRaw: string): PluginRegistryIndex {
  return loadIndex(resolve(dirRaw));
}

export function registryFingerprintFromPub(pubPem: string): string {
  return publisherFingerprintFromPublicPem(pubPem);
}

export function parsePluginRef(input: string): { pluginId: string; version: string | null } {
  const trimmed = input.trim();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0) {
    return {
      pluginId: trimmed,
      version: null
    };
  }
  return {
    pluginId: trimmed.slice(0, at),
    version: trimmed.slice(at + 1)
  };
}

export const pluginRegistryBrowseSchema = z.object({
  plugins: z.array(
    z.object({
      id: z.string().min(1),
      versions: z.array(
        z.object({
          version: z.string().min(1),
          sha256: z.string().length(64),
          publisherFingerprint: z.string().length(64),
          riskCategory: z.string().min(1),
          url: z.string().min(1)
        })
      )
    })
  )
});
