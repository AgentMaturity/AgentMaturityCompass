import YAML from "yaml";
import { sha256Hex } from "../utils/hash.js";

/**
 * One successful parse per schema, like loadOpsPolicy. Callers still read the file and check authority
 * every time. verifyCanonical separately keys signature work by algorithm, key, message and signature.
 * No admission result lives here. Only use with a deterministic schema returning plain data.
 */
export function policyParser<T>(schema: { parse(input: unknown): T }): (scope: string, bytes: Buffer) => T {
  let last: { scope: string; digest: string; value: T } | undefined;
  return (scope, bytes) => {
    const digest = bytes.length <= 64 * 1024 ? sha256Hex(bytes) : null;
    if (last && last.scope === scope && last.digest === digest) return structuredClone(last.value);
    const value = schema.parse(YAML.parse(bytes.toString("utf8")) as unknown);
    if (digest !== null) last = { scope, digest, value: structuredClone(value) };
    return value;
  };
}
