import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readBoundedBody } from "../gateway/requestBody.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import { secretEquals } from "../utils/secretEquals.js";
import { packManifestSchema, packRegistryEntrySchema, type PackRegistryEntry } from "./packTypes.js";
import type { PackRegistryStorage } from "./packRegistry.js";

// The CLI builds up to 10 MiB of compressed data, encoded as base64 in one JSON document.
export const MAX_METADATA = 32 * 1024 * 1024;
export function registryMetadata(entry: PackRegistryEntry): Buffer {
  const bytes = Buffer.from(JSON.stringify(packRegistryEntrySchema.parse(entry)));
  if (bytes.length > MAX_METADATA) throw new Error("Registry metadata is too large.");
  return bytes;
}

export const MAX_TARBALL = 10 * 1024 * 1024;
export const MAX_PUBLISH_BYTES = 16 * 1024 * 1024;
export const validPack = (name: string) => packManifestSchema.shape.name.safeParse(name).success;
export const validVersion = (value: string) => value.length <= 128 && packManifestSchema.shape.version.safeParse(value).success;
const localHosts = new Set(["127.0.0.1", "[::1]", "localhost"]);
const tokenPattern = /^[A-Za-z0-9._~-]{32,256}$/;

function digest(value: string) { return createHash("sha256").update(value, "utf8").digest("hex"); }

export function publisherDigest(token: string | undefined, host: string): string | null {
  if (!token) return null;
  if (!tokenPattern.test(token)) throw new Error("Use a private random pack publishing token of 32 to 256 URL-safe characters.");
  if (!localHosts.has(host)) throw new Error("Run the writable pack registry on loopback. Use a TLS proxy for remote publishers.");
  return digest(token);
}

export function publishHeaders(registry: string): Record<string, string> {
  const url = new URL(registry);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:" &&
      !(url.protocol === "http:" && localHosts.has(url.hostname))))
    throw new Error("Use an HTTPS or loopback registry address without credentials, query or fragment.");
  const token = process.env.AMC_PACK_PUBLISH_TOKEN;
  if (!token) return {};
  if (!tokenPattern.test(token) || process.env.AMC_PACK_PUBLISH_ORIGIN !== url.origin)
    throw new Error("Set AMC_PACK_PUBLISH_ORIGIN to the exact trusted registry origin and use a valid publishing token.");
  return { authorization: `Bearer ${token}` };
}

export function registryFailure(res: ServerResponse, status: number, error: string) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", connection: "close" });
  res.end(JSON.stringify({ error }));
}

function decodePublication(body: Buffer, packageName: string, origin: string) {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  assertNoDuplicateJsonKeys(text);
  const data = JSON.parse(text);
  const manifest = packManifestSchema.parse(data);
  const { name, version } = manifest;
  if (name !== packageName || !validVersion(version)) throw new Error("Wrong pack identity.");
  const file = `${name}-${version}.tgz`;
  const attachment = data._attachments?.[file];
  if (!attachment || typeof attachment.data !== "string" || Object.keys(data._attachments).length !== 1)
    throw new Error("Provide one archive.");
  const bytes = Buffer.from(attachment.data, "base64");
  const shasum = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length > MAX_TARBALL || bytes[0] !== 31 || bytes[1] !== 139 || bytes.toString("base64") !== attachment.data ||
      (attachment.length !== undefined && attachment.length !== bytes.length) ||
      (attachment.shasum !== undefined && attachment.shasum !== shasum))
    throw new Error("The archive length, digest or encoding does not match.");
  const dist = { shasum, integrity: "sha256-" + Buffer.from(shasum, "hex").toString("base64"), tarball: `${origin}/${name}/-/${file}` };
  return { bytes, manifest, dist };
}

export async function publishRequest(req: IncomingMessage, res: ServerResponse, storage: PackRegistryStorage,
  name: string, origin: string, expected: string | null) {
  const token = /^Bearer ([A-Za-z0-9._~-]{32,256})$/i.exec(req.headers.authorization ?? "")?.[1];
  if (!expected || !token || !secretEquals(digest(token), expected)) {
    res.setHeader("www-authenticate", "Bearer");
    return registryFailure(res, 401, "This registry requires publishing permission.");
  }
  if (!validPack(name)) return registryFailure(res, 400, "Check the pack name.");
  const tooLarge = () => registryFailure(res, 413, "The pack upload exceeds 16 MiB.");
  if (Number(req.headers["content-length"]) > MAX_PUBLISH_BYTES) return tooLarge();
  if (req.headers.expect?.toLowerCase() === "100-continue") res.writeContinue();
  const body = await readBoundedBody(req, MAX_PUBLISH_BYTES);
  if (!body) return tooLarge();
  let publication: ReturnType<typeof decodePublication>;
  try { publication = decodePublication(body, name, origin); }
  catch { return registryFailure(res, 400, "Check the pack manifest, version and archive."); }
  const { bytes, manifest, dist } = publication;
  const { version, author, description, keywords, license } = manifest;
  const commit = async () => {
    const entry: PackRegistryEntry = (await storage.getPackage(name)) ?? {
      name, versions: {}, "dist-tags": { latest: version }, time: {},
      maintainers: [{ name: author.name, email: author.email ?? "" }], description, keywords, license
    };
    if (entry.name !== name || Object.hasOwn(entry.versions, version)) return false;
    // A crash after exclusive archive creation may leave an unpublished file. Only identical bytes can finish it.
    const pending = await storage.getTarball(name, version);
    if (pending && !pending.equals(bytes)) return false;
    entry.versions[version] = { ...manifest, dist };
    entry.time[version] = new Date().toISOString();
    entry["dist-tags"].latest = version;
    registryMetadata(entry); // Validate before committing the archive.
    if (!pending) await storage.setTarball(name, version, bytes);
    await storage.setPackage(name, entry);
    return true;
  };
  const saved = await storage.withPublishLock(name, commit);
  if (!saved) return registryFailure(res, 409, "This version already exists. Publish a new version.");
  res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ success: true, name, version, integrity: dist.integrity }));
}
