/** Offline bundle manifest verification against one explicit Ed25519 pin. No workspace or network access. */
import { parseJson } from "./strictJson.js";
import { manifestFiles, manifestSig } from "./bundleSchema.js";
import { anyRecord, arr } from "./schema.js";
import { readTarMembers } from "./tarMembers.js";

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const digest = async (data: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(data)));
const decode = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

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
  if (!/^[A-Za-z0-9+/]{86}==$/.test(sig.signature) ||
      !(await crypto.subtle.verify("Ed25519", key, decode(sig.signature), actual))) throw Error("Signature check failed.");
  const files = arr(manifestFiles)(anyRecord(parseJson(manifest), "manifest").files, "manifest.files");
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
  return { files: files.length, ignoredAttributes: appleDouble };
}
