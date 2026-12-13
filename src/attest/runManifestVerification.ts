import jcs from "canonicalize";
import { sha256Hex } from "../utils/hash.js";
import { verifyDsse } from "./dsse.js";
import { fileSchema, runDigest, MANIFEST_PAYLOAD, runManifestSchema, type RunManifest } from "./runManifestSchema.js";
export { MANIFEST_PAYLOAD, runManifestSchema, type RunManifest } from "./runManifestSchema.js";

/** This verifier never loads a workspace, calls a provider or accepts a trust decision from the file. */
export function runCheckCode(keyFingerprint: string, payload: string): string {
  return `AMC1-${runDigest.parse(keyFingerprint)}-${sha256Hex(payload)}`;
}

export function verifyRunCode(input: unknown, code: string) {
  const file = fileSchema.parse(input);
  const key = /^AMC1-([0-9a-f]{64})-[0-9a-f]{64}$/.exec(code)?.[1];
  if (!key || runCheckCode(key, file.envelope.payload) !== code) throw new Error("The file does not match this run code.");
  return { run: verifyRunManifest(file, key), key, publicKeyPem: file.publicKeyPem };
}

export function verifyRunManifest(input: unknown, expectedKeyFingerprint: string): RunManifest {
  const file = fileSchema.parse(input);
  const key = runDigest.parse(expectedKeyFingerprint);
  if (key !== sha256Hex(file.publicKeyPem)) throw new Error("This file uses a different signing key.");
  const result = verifyDsse(file.envelope, MANIFEST_PAYLOAD, new Map([[key, file.publicKeyPem]]));
  if (!result.ok) throw new Error("The run signature did not verify.");
  const run = runManifestSchema.parse(JSON.parse(result.payload.toString("utf8")));
  if (!result.payload.equals(Buffer.from(jcs(run)!))) throw new Error("The signed content is not canonical.");
  return run;
}
