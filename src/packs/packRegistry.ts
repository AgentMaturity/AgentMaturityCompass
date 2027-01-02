/**
 * packs/packRegistry.ts — NPM-style registry for community assurance packs
 *
 * Implements the core registry functionality for publishing, installing, and managing
 * community assurance packs with versioning, ratings, and dependency resolution.
 */

import { withControlFileLockAsync } from "../lifecycle/controlFileLock.js";
import { ensureContainedDir, listContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { MAX_METADATA, MAX_TARBALL, registryMetadata, publisherDigest, publishRequest, registryFailure, validPack, validVersion } from "./packPublication.js";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync, existsSync, statSync } from "node:fs";
import { createServer, type Server, type IncomingMessage, type ServerResponse } from "node:http";
import { URL } from "node:url";
import type {
  PackRegistryEntry,
  PackSearchParams,
  PackValidationResult
} from "./packTypes.js";
import {
  packManifestSchema,
  packRegistryEntrySchema,
  packSearchParamsSchema
} from "./packTypes.js";
import { ensureDir } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";

/* ── Registry storage interface ──────────────────────────────── */

export interface PackRegistryStorage {
  withPublishLock<T>(name: string, operation: () => Promise<T>): Promise<T>;
  // Package metadata
  getPackage(name: string): Promise<PackRegistryEntry | null>;
  setPackage(name: string, entry: PackRegistryEntry): Promise<void>;
  listPackages(): Promise<string[]>;
  
  // Package tarballs
  getTarball(name: string, version: string): Promise<Buffer | null>;
  setTarball(name: string, version: string, tarball: Buffer): Promise<void>;
  
  // Search and metadata
  search(params: PackSearchParams): Promise<PackRegistryEntry[]>;
  getDownloadCount(name: string, version?: string): Promise<number>;
  incrementDownloadCount(name: string, version: string): Promise<void>;
}

/* ── File system storage implementation ──────────────────────── */

export class FileSystemPackRegistryStorage implements PackRegistryStorage {
  constructor(private readonly registryDir: string, mode: "create" | "existing" = "create") {
    if (mode === "existing") return;
    ensureDir(registryDir);
    ensureContainedDir(registryDir, "packages");
    ensureContainedDir(registryDir, "tarballs");
  }

  async withPublishLock<T>(name: string, operation: () => Promise<T>) {
    return withControlFileLockAsync({ root: this.registryDir, name: "publish-" + sha256Hex(name), operation });
  }

  async getPackage(name: string): Promise<PackRegistryEntry | null> {
    if (!validPack(name)) return null;
    const data = readContainedOrNull(this.registryDir, `packages/${name}.json`, MAX_METADATA);
    if (!data) return null;
    const entry = packRegistryEntrySchema.parse(JSON.parse(data.toString("utf8")));
    if (entry.name !== name) throw new Error("Inconsistent package metadata.");
    return entry;
  }

  async setPackage(name: string, entry: PackRegistryEntry): Promise<void> {
    if (!validPack(name) || entry.name !== name) throw new Error("Invalid package name.");
    const bytes = registryMetadata(entry);
    writeContained(this.registryDir, `packages/${name}.json`, bytes, 0o600);
  }

  async listPackages(): Promise<string[]> {
    return listContainedDir(this.registryDir, "packages").filter(file => file.endsWith(".json"))
      .map(file => file.slice(0, -5)).filter(validPack);
  }

  async getTarball(name: string, version: string): Promise<Buffer | null> {
    if (!validPack(name) || !validVersion(version)) return null;
    return readContainedOrNull(this.registryDir, `tarballs/${name}/${version}.tgz`, MAX_TARBALL);
  }

  async setTarball(name: string, version: string, tarball: Buffer): Promise<void> {
    if (!validPack(name) || !validVersion(version) || tarball.length > MAX_TARBALL) throw new Error("Invalid archive.");
    const dir = ensureContainedDir(this.registryDir, `tarballs/${name}`);
    writeFileSync(join(dir, `${version}.tgz`), tarball, { flag: "wx", mode: 0o600, flush: true });
  }

  async search(params: PackSearchParams): Promise<PackRegistryEntry[]> {
    const validated = packSearchParamsSchema.parse(params);
    const packages = await this.listPackages();
    const results: PackRegistryEntry[] = [];

    for (const packageName of packages) {
      const entry = await this.getPackage(packageName);
      if (!entry) continue;

      // Apply filters
      if (validated.query && !this.matchesQuery(entry, validated.query)) {
        continue;
      }
      
      if (validated.category && !this.matchesCategory(entry, validated.category)) {
        continue;
      }
      
      if (validated.author && !this.matchesAuthor(entry, validated.author)) {
        continue;
      }
      
      if (validated.keywords && !this.matchesKeywords(entry, validated.keywords)) {
        continue;
      }

      results.push(entry);
    }

    // Sort results
    this.sortResults(results, validated.sortBy ?? 'name');

    // Apply pagination
    const start = validated.offset ?? 0;
    const end = start + (validated.limit ?? 20);
    return results.slice(start, end);
  }

  private downloadCounts(name: string): Record<string, number> {
    if (!validPack(name)) throw new Error("Invalid package name.");
    const data = readContainedOrNull(this.registryDir, `stats/${name}.json`, 1024 * 1024);
    return data ? JSON.parse(data.toString("utf8")) : {};
  }

  async getDownloadCount(name: string, version?: string): Promise<number> {
    const stats = this.downloadCounts(name);
    return version ? stats[version] ?? 0 : Object.values(stats).reduce((sum, count) => sum + count, 0);
  }

  async incrementDownloadCount(name: string, version: string): Promise<void> {
    if (!validVersion(version)) throw new Error("Invalid version.");
    const stats = this.downloadCounts(name);
    stats[version] = (stats[version] ?? 0) + 1;
    writeContained(this.registryDir, `stats/${name}.json`, JSON.stringify(stats), 0o600);
  }

  private matchesQuery(entry: PackRegistryEntry, query: string): boolean {
    const searchText = `${entry.name} ${entry.description} ${entry.keywords.join(' ')}`.toLowerCase();
    return searchText.includes(query.toLowerCase());
  }

  private matchesCategory(entry: PackRegistryEntry, category: string): boolean {
    // Extract category from latest version manifest
    const latestVersion = entry["dist-tags"].latest;
    if (!latestVersion || !entry.versions[latestVersion]) {
      return false;
    }
    
    const manifest = entry.versions[latestVersion];
    return manifest.amcPack?.type === category;
  }

  private matchesAuthor(entry: PackRegistryEntry, author: string): boolean {
    return entry.maintainers.some(m => 
      m.name.toLowerCase().includes(author.toLowerCase()) ||
      m.email.toLowerCase().includes(author.toLowerCase())
    );
  }

  private matchesKeywords(entry: PackRegistryEntry, keywords: string[]): boolean {
    return keywords.some(keyword => 
      entry.keywords.some(k => k.toLowerCase().includes(keyword.toLowerCase()))
    );
  }

  private sortResults(results: PackRegistryEntry[], sortBy: string): void {
    switch (sortBy) {
      case "name":
        results.sort((a, b) => a.name.localeCompare(b.name));
        break;
      case "downloads":
        // Would need to implement download tracking
        break;
      case "updated":
        results.sort((a, b) => {
          const aTime = Math.max(...Object.values(a.time).map(t => new Date(t).getTime()));
          const bTime = Math.max(...Object.values(b.time).map(t => new Date(t).getTime()));
          return bTime - aTime;
        });
        break;
      default:
        // Keep original order for relevance
        break;
    }
  }
}

/* ── Pack registry server ────────────────────────────────────── */

/** HTTP clients may omit the default port in the Host field. Do not apply URL parsing to the untrusted header. */
export function registryHostMatches(received: string | undefined, authority: string): boolean {
  return received === authority || (authority.endsWith(":80") && received === authority.slice(0, -3));
}

export class PackRegistryServer {
  private storage: PackRegistryStorage;
  private server: Server | null = null;
  private port: number;
  private host: string;
  private readonly publisher: string | null;

  constructor(storage: PackRegistryStorage, options: { port?: number; host?: string; publishToken?: string } = {}) {
    this.storage = storage;
    this.port = options.port ?? 4873;
    this.host = options.host || "127.0.0.1";
    this.publisher = publisherDigest(options.publishToken, this.host === "::1" ? "[::1]" : this.host);
  }

  async start(): Promise<{ host: string; port: number; url: string }> {
    return new Promise((resolve, reject) => {
      const serve = (req: IncomingMessage, res: ServerResponse) => {
        this.handleRequest(req, res).catch(() => {
          if (!res.headersSent) registryFailure(res, 500, "The registry could not complete this request.");
          else res.destroy();
        });
      };
      this.server = createServer(serve);
      this.server.on("checkContinue", serve);
      this.server.listen(this.port, this.host, () => {
        const address = this.server?.address();
        if (!address || typeof address === "string") return reject(new Error("No listening address for registry."));
        this.port = address.port;
        const url = `http://${this.authority()}`;
        console.log(`Pack registry server listening on ${url}`);
        resolve({ host: this.host, port: this.port, url });
      });

      this.server.on("error", reject);
    });
  }

  async stop(): Promise<void> {
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => resolve());
      } else {
        resolve();
      }
    });
  }

  private authority(): string {
    return `${this.host.includes(":") ? `[${this.host}]` : this.host}:${this.port}`;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const authority = this.authority();
    const origin = new URL(`http://${authority}`).origin;
    res.setHeader("x-content-type-options", "nosniff");
    if (!registryHostMatches(req.headers.host, authority) || (req.headers.origin !== undefined && req.headers.origin !== origin) ||
        !req.url?.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\")) {
      return registryFailure(res, 403, "Use the configured registry address.");
    }
    const url = new URL(req.url, origin);
    const parts = url.pathname.slice(1).split("/");
    if (req.method === "PUT") return publishRequest(req, res, this.storage, url.pathname.slice(1), origin, this.publisher);
    if (req.method !== "GET") return registryFailure(res, 405, "Unsupported method.");
    if (url.pathname === "/") return this.handleRegistryInfo(res);
    if (url.pathname === "/-/search") return this.handleSearch(url, res);
    if (parts.length === 3 && parts[0] === "-" && parts[1] === "package") return this.handlePackageInfo(parts[2]!, res);
    if (parts.length === 3 && parts[1] === "-" && parts[2]!.endsWith(".tgz"))
      return this.handleTarballDownload(parts[0]!, parts[2]!, res);
    registryFailure(res, 404, "Not found");
  }

  private async handleRegistryInfo(res: ServerResponse): Promise<void> {
    const packages = await this.storage.listPackages();
    const info = {
      name: "AMC Pack Registry",
      version: "1.0.0",
      packages: packages.length,
      uptime: process.uptime()
    };
    
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(info, null, 2));
  }

  private async handleSearch(url: URL, res: ServerResponse): Promise<void> {
    const params: PackSearchParams = {
      query: url.searchParams.get("text") || undefined,
      limit: parseInt(url.searchParams.get("size") || "20"),
      offset: parseInt(url.searchParams.get("from") || "0")
    };

    const results = await this.storage.search(params);
    const response = {
      objects: results.map(entry => ({
        package: {
          name: entry.name,
          description: entry.description,
          keywords: entry.keywords,
          version: entry["dist-tags"].latest,
          date: entry.time[entry["dist-tags"].latest]
        }
      })),
      total: results.length
    };

    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(response));
  }

  private async handlePackageInfo(packageName: string, res: ServerResponse): Promise<void> {
    const entry = await this.storage.getPackage(packageName);
    
    if (!entry) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Package not found" }));
      return;
    }

    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(entry, null, 2));
  }

  private async handleTarballDownload(packageName: string, filename: string, res: ServerResponse): Promise<void> {
    const stem = filename.slice(0, -4);
    const version = validVersion(stem) ? stem : stem.startsWith(packageName + "-") ? stem.slice(packageName.length + 1) : "";
    const entry = await this.storage.getPackage(packageName);
    if (!entry || !Object.hasOwn(entry.versions, version)) return registryFailure(res, 404, "Tarball not found.");
    const tarball = await this.storage.getTarball(packageName, version);
    if (!tarball) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "Tarball not found" }));
      return;
    }

    const shasum = entry.versions[version]?.dist?.shasum;
    if (!shasum || shasum !== sha256Hex(tarball)) return registryFailure(res, 409, "The archive no longer matches this version.");
    await this.storage.incrementDownloadCount(packageName, version);

    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.end(tarball);
  }


}

/* ── Pack validation utilities ───────────────────────────────── */

export function validatePackManifest(manifest: unknown): PackValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  try {
    const validated = packManifestSchema.parse(manifest);
    
    // Additional validation rules
    if (validated.amcPack.type === "assurance" && !validated.amcPack.scenarios) {
      warnings.push("Assurance packs should define scenarios");
    }
    
    if (validated.amcPack.riskLevel === "high" && validated.amcPack.executionMode !== "sandbox") {
      warnings.push("High risk packs should use sandbox execution mode");
    }

    if (errors.length === 0) {
      return {
        valid: true as const,
        warnings,
        manifest: validated,
        integrity: sha256Hex(JSON.stringify(validated))
      };
    }
    return {
      valid: false as const,
      errors,
      warnings,
    };
  } catch (error: any) {
    return {
      valid: false,
      errors: error.errors?.map((e: any) => `${e.path.join('.')}: ${e.message}`) || [error.message],
      warnings
    };
  }
}

export function createPackTarball(packDir: string): Buffer {
  if (!existsSync(packDir) || !statSync(packDir).isDirectory()) {
    throw new Error(`pack directory not found: ${packDir}`);
  }

  const result = spawnSync("tar", ["-czf", "-", "--exclude=.amc", "--exclude=.git", "--exclude=.env*",
    "--exclude=.npmrc", "--exclude=node_modules", "-C", packDir, "."], {
    env: { PATH: process.env.PATH },
    encoding: null,
    maxBuffer: MAX_TARBALL,
  });

  if (result.status !== 0 || !result.stdout) {
    const errorText = Buffer.isBuffer(result.stderr)
      ? result.stderr.toString("utf8")
      : String(result.stderr ?? "unknown tar error");
    throw new Error(`failed to create pack tarball: ${errorText.trim()}`);
  }

  return result.stdout;
}
