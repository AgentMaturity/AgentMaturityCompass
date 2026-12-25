/** Offline bundle manifest verification against one explicit Ed25519 pin. No workspace or network access. */
import { parseJson } from "./strictJson.js";
import { manifestFiles, manifestSig } from "./bundleSchema.js";
import { anyRecord, arr } from "./schema.js";
import { readTarMembers } from "./tarMembers.js";
import { canonicalize } from "./canonical.js";
import { calculateLevels, failed, unavailable } from "./levelArithmetic.js";

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const digest = async (data: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(data)));
const decode = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const encoded = (value: unknown) => new TextEncoder().encode(canonicalize(value));
async function verifiesDigest(key: CryptoKey, signature: unknown, bytes: Uint8Array<ArrayBuffer>) {
  return typeof signature === "string" && /^[A-Za-z0-9+/]{85}[AQgw]==$/.test(signature) &&
    crypto.subtle.verify("Ed25519", key, decode(signature), bytes);
}

async function verifiedLevels(bytes: Uint8Array | undefined, manifest: Record<string, unknown>, key: CryptoKey) {
  if (!bytes) return unavailable("The bundle has no diagnostic report.");
  try {
    const run = anyRecord(parseJson(bytes), "run.json");
    if (!Object.hasOwn(run, "levelInputs")) return unavailable("This report has no scoring inputs for offline recalculation.");
    const calculated = await digest(encoded({ ...run, reportJsonSha256: "", runSealSig: "" }));
    if (run.reportJsonSha256 !== hex(calculated)) return failed("The diagnostic report digest does not match.");
    if (!await verifiesDigest(key, run.runSealSig, calculated))
      return failed("The report signature did not verify with the supplied key. Check whether the signing key changed.");
    const { hash, ...method } = anyRecord(run.methodology, "method");
    if (hash !== hex(await digest(encoded(method)))) return failed("The recorded scoring method digest does not match.");
    const inputs = anyRecord(run.levelInputs, "scoring inputs");
    return calculateLevels(run, manifest, hex(await digest(encoded(inputs.reach))));
  } catch (error) {
    return failed(error instanceof Error ? error.message.slice(0, 180) : "The scoring inputs could not be read.");
  }
}

export async function checkBundleTar(tar: Uint8Array, pem: string) {
  const { members, appleDouble } = readTarMembers(tar);
  const prefix = members.has("amc-bundle/manifest.json") ? "amc-bundle/" : "";
  const manifest = members.get(prefix + "manifest.json");
  const signature = members.get(prefix + "manifest.sig");
  if (!manifest || !signature) throw Error("Missing manifest or signature.");
  const sig = manifestSig(parseJson(signature));
  const actual = await digest(manifest);
  if (sig.manifestSha256 !== hex(actual)) throw Error("Manifest digest mismatch.");
  const match = /^-----BEGIN PUBLIC KEY-----\s+([A-Za-z0-9+/=\s]+)\s+-----END PUBLIC KEY-----$/.exec(pem.trim());
  if (!match) throw Error("Enter a public key in PEM format.");
  const key = await crypto.subtle.importKey("spki", decode(match[1]!.replace(/\s/g, "")), "Ed25519", false, ["verify"]);
  if (!await verifiesDigest(key, sig.signature, actual)) throw Error("Signature check failed.");
  const metadata = anyRecord(parseJson(manifest), "manifest");
  const files = arr(manifestFiles)(metadata.files, "manifest.files");
  const remaining = new Set(members.keys());
  remaining.delete(prefix + "manifest.json");
  remaining.delete(prefix + "manifest.sig");
  for (const file of files) {
    const path = prefix + file.path;
    const bytes = members.get(path);
    if (!remaining.delete(path) || !bytes || file.size !== bytes.length || file.sha256 !== hex(await digest(bytes))) {
      throw Error("File mismatch. A listed file is missing, repeated or changed.");
    }
  }
  if (remaining.size) throw Error("There are unlisted files.");
  const level = await verifiedLevels(members.get(prefix + "run.json"), metadata, key);
  return { files: files.length, ignoredAttributes: appleDouble, level };
}
