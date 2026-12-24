import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import type { Server, ServerResponse } from "node:http";
import { dirname, join, posix, resolve } from "node:path";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { signingKeyId } from "../keys/algorithmPolicy.js";
import { isWithin, physicalPathWithMissingSuffix } from "../utils/pathSafety.js";

/** Shared by the plugin and bench static registries: what they serve, and where their signing key lives. */
export type RegistryKind = "plugin" | "bench";

/** The one content folder a registry's publish writes, and the fixed name of each published artifact in it. */
export interface RegistryLayout { content: string; artifact: string }

const ROOT_FILES = new Set(["index.json", "index.sig", "registry.pub"]);
const LEGACY_KEY_FILE = "registry.key";

/** One path segment the servers will serve: not empty, no leading dot, no separator. Publish refuses any other. */
export const isRegistrySegment = (segment: string) => segment.length > 0 && !segment.startsWith(".") && !/[\\/\0]/.test(segment);

function published(rel: readonly string[], layout: RegistryLayout): boolean {
  if (rel.length === 1) return ROOT_FILES.has(rel[0]!);
  return rel.length === 4 && rel[0] === layout.content && isRegistrySegment(rel[1]!) && isRegistrySegment(rel[2]!)
    && (rel[3] === layout.artifact || rel[3] === `${layout.artifact}.sha256`);
}

/**
 * The file a request names, or null. Only the files a registry publishes are served: the index (also at `/`), its
 * signature, registry.pub and the artifacts publish writes. Anything else, a malformed path, or a path that reaches
 * another file through a symbolic link is null, so a key or other stray file in the directory is never served.
 */
export function resolveRegistryRequest(dir: string, layout: RegistryLayout, rawUrl: string | undefined): string | null {
  try {
    const pathname = (rawUrl ?? "/").split(/[?#]/)[0] ?? "";
    if (!pathname.startsWith("/")) return null;
    const segments = decodeURIComponent(pathname).split("/").slice(1);
    const rel = segments.length === 1 && segments[0] === "" ? ["index.json"] : segments;
    if (!published(rel, layout)) return null;
    const file = join(realpathSync.native(dir), ...rel);
    return realpathSync.native(file) === file && lstatSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

/**
 * The path of a file that a registry's index names. It stays inside the registry, also where a web address reads `%2e`
 * as a dot. The clients and the verifiers of both registries read an entry through this.
 */
export function registryEntryPath(url: string): string {
  const normalized = url.replace(/\\/g, "/").trim();
  if (!normalized || normalized.startsWith("/") || normalized.includes("://")) {
    throw new Error(`registry entry url must be a relative path: ${url}`);
  }
  const plain = posix.normalize(normalized.replace(/%2e/gi, "."));
  if (plain === "." || plain === ".." || plain.startsWith("../")) {
    throw new Error(`registry entry url escapes registry root: ${url}`);
  }
  return posix.normalize(normalized);
}

/** What a registry, as it stands, does not allow. The message says what to do next, and nothing was changed. */
export class RegistryRefused extends Error {}

/** `init` makes a new registry only: one that is there keeps its key and its list. */
export function assertNoRegistryYet(kind: RegistryKind, dir: string): void {
  const held = [...ROOT_FILES].find((name) => existsSync(join(dir, name)));
  if (held === undefined) return;
  throw new RegistryRefused(`That folder already holds a registry (${held}). Nothing was changed. Name another folder for a new registry, `
    + `or run \`amc ${kind} registry rotate-key\` to change the key of this one.`);
}

/** The bytes to serve, read before any header is sent. Null after a 500 when this account may not read the file. */
export function readRegistryFile(file: string, res: ServerResponse): Buffer | null {
  try {
    return readFileSync(file);
  } catch (error) {
    process.stderr.write(`AMC cannot read ${file}: ${(error as NodeJS.ErrnoException).code ?? "unknown reason"}\n`);
    res.statusCode = 500;
    res.end("This registry cannot read the file. Ask the person who runs it to check who may read it.");
    return null;
  }
}

/** Listens and returns the bound port; a listen error (a port in use) rejects instead of escaping as an uncaught error. */
export async function listenRegistryServer(server: Server, port: number, host: string): Promise<number> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(port, host, () => resolvePromise());
  });
  const address = server.address();
  return typeof address === "object" && address ? address.port : port;
}

/** AMC key id of the public half of a private key PEM; throws when the text is not a private key. */
function registryKeyFingerprint(privatePem: string): string {
  const id = signingKeyId(createPublicKey(privatePem).export({ format: "pem", type: "spki" }).toString());
  if (id === null) throw new Error("registry key is not an Ed25519 or P-256 private key");
  return id;
}

export function newRegistryKeyPair(): { privatePem: string; publicPem: string } {
  const pair = generateKeyPairSync("ed25519");
  return {
    privatePem: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicPem: pair.publicKey.export({ format: "pem", type: "spki" }).toString()
  };
}

/** Where AMC keeps the keys of the registries it made: outside each registry's folder, which is served to others. */
export const registryKeysFolder = (): string => join(resolveAmcHome(), "registry-keys");

function defaultRegistryKeyPath(kind: RegistryKind, fingerprint: string): string {
  return join(registryKeysFolder(), `${kind}-registry-${fingerprint}.key`);
}

function prepareKeyPath(dir: string, keyPath: string, defaultFolder: boolean): void {
  if (isWithin(physicalPathWithMissingSuffix(dir), physicalPathWithMissingSuffix(keyPath))) {
    throw new Error(`the registry key must be stored outside the registry directory it signs for: ${keyPath}`);
  }
  const folder = dirname(keyPath);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (defaultFolder) chmodSync(folder, 0o700);
}

/** Writes a new private key outside `dir` (default: the AMC home's registry-keys folder), mode 0600, never over a file. */
export function storeRegistryKey(kind: RegistryKind, dir: string, privatePem: string, keyOut?: string): string {
  const keyPath = keyOut ? resolve(keyOut) : defaultRegistryKeyPath(kind, registryKeyFingerprint(privatePem));
  prepareKeyPath(dir, keyPath, !keyOut);
  try {
    writeFileSync(keyPath, privatePem, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`refusing to replace an existing key file: ${keyPath}`);
    throw error;
  }
  chmodSync(keyPath, 0o600);
  return keyPath;
}

/**
 * Earlier builds wrote registry.key into the served directory. Moves it to its default location (before a server
 * listens, or before init writes a new registry), prints where it went at once, so a later failure cannot hide the
 * move, and returns the new path (null when there is none). Refuses, leaving the file in place, when a different
 * file already holds that path or the move fails, so a server never starts with a private key in its directory.
 */
export function moveLegacyRegistryKey(kind: RegistryKind, dir: string, warnToRotate = true): string | null {
  const legacy = join(resolve(dir), LEGACY_KEY_FILE);
  const stat = lstatSync(legacy, { throwIfNoEntry: false });
  if (stat === undefined) return null;
  try {
    if (!stat.isFile()) throw new Error("it is not a regular file");
    const bytes = readFileSync(legacy);
    let fingerprint: string;
    try { fingerprint = registryKeyFingerprint(bytes.toString("utf8")); } catch { throw new Error("it is not a readable private key"); }
    const target = defaultRegistryKeyPath(kind, fingerprint);
    prepareKeyPath(dir, target, true);
    const existing = lstatSync(target, { throwIfNoEntry: false });
    if (existing !== undefined && (!existing.isFile() || !readFileSync(target).equals(bytes))) throw new Error(`a different file already exists at ${target}`);
    renameSync(legacy, target);
    chmodSync(target, 0o600);
    console.log(`Moved the registry private key out of the served directory to ${target}.`);
    if (warnToRotate) console.log(`Warning: if this registry was ever served to another machine, treat that key as exposed and run \`amc ${kind} registry rotate-key\`.`);
    return target;
  } catch (error) {
    throw new Error(`refusing to serve ${dir}: it holds a private registry key (${LEGACY_KEY_FILE}) that could not be moved out: ${(error as Error).message}. `
      + `Move ${LEGACY_KEY_FILE} out of the directory by hand to a private location, then try again.`);
  }
}

/** Proves possession: the private key must be the one registry.pub publishes. Returns its fingerprint. */
export function assertRegistryKeyMatches(dir: string, privatePem: string): string {
  let fingerprint: string;
  try { fingerprint = registryKeyFingerprint(privatePem); } catch { throw new Error("registry key file is not a readable private key"); }
  if (signingKeyId(readFileSync(join(resolve(dir), "registry.pub"), "utf8")) !== fingerprint) {
    throw new Error("registry key does not match this registry's registry.pub");
  }
  return fingerprint;
}

interface RotatableIndex { registry: { issuerFingerprint: string; updatedTs: number } }

/**
 * The shared half of `registry rotate-key`: proves possession of the current key and hands the caller the index with
 * the new issuer fingerprint and time. `prepare` signs it, makes the caller's own checks and returns the step that
 * writes it. The new key is stored outside the directory after that, so a refused change leaves no key file behind.
 */
export function rotateRegistryKey<I extends RotatableIndex>(params: {
  kind: RegistryKind; dir: string; registryKeyPath: string; keyOut?: string; index: I;
  prepare: (index: I, keys: { privatePem: string; publicPem: string }) => () => void;
}): { keyPath: string; pubPath: string; fingerprint: string; retiredFingerprint: string } {
  const dir = resolve(params.dir);
  const retiredFingerprint = assertRegistryKeyMatches(dir, readFileSync(resolve(params.registryKeyPath), "utf8"));
  if (params.index.registry.issuerFingerprint !== retiredFingerprint) throw new Error("registry index issuer does not match registry.pub");
  // A key an earlier build left in the directory moves out too; this rotation already answers the warning serve would print.
  moveLegacyRegistryKey(params.kind, dir, false);
  const keys = newRegistryKeyPair(), fingerprint = registryKeyFingerprint(keys.privatePem), now = Date.now();
  const write = params.prepare({ ...params.index, registry: { ...params.index.registry, issuerFingerprint: fingerprint, updatedTs: now } }, keys);
  const keyPath = storeRegistryKey(params.kind, dir, keys.privatePem, params.keyOut);
  write();
  return { keyPath, pubPath: join(dir, "registry.pub"), fingerprint, retiredFingerprint };
}
