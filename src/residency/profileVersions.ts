/**
 * Reuse signed location settings for another signed deployment profile without
 * touching the active profile, destinations or rules. The active control journal
 * selects the exact profile that can govern a live session. A prepared copy here
 * has no power to select itself or to replace the original registry file.
 */
import { z } from "zod";
import { parseDeploymentProfile } from "../catalog/compiler/compile.js";
import type { DeploymentProfile } from "../catalog/compiler/types.js";
import { captureConfigSignatureAuthority, withConfigSignaturePairLock } from "../config/configSignaturePair.js";
import { getPublicKeyHistory, getSigningKey, signHexDigest, verifyHexDigestAny } from "../crypto/keys.js";
import { assertOwnerMode } from "../mode/mode.js";
import { readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { DestinationRegistryV1 } from "./types.js";

const MAX_BYTES = 1_048_576;
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const record = z.strictObject({ schema: z.literal("amc.residency-profile/v1"), registrySha256: hash, originalSha256: hash, profileSha256: hash,
  profile: z.unknown(), signature: z.string().min(1).max(1024).regex(/^[A-Za-z0-9+/]+={0,2}$/) });
const digest = (value: unknown) => sha256Hex(canonicalize(value));

function slot(registry: DestinationRegistryV1, originalSha256: string, profileSha256: string) {
  const binding = { schema: "amc.residency-profile/v1" as const, registrySha256: digest(registry), originalSha256, profileSha256 };
  return { binding, file: `.amc/residency/versions/${digest(binding)}.json` };
}

export function readPreparedProfile(workspace: string, registry: DestinationRegistryV1, originalSha256: string, expectedSha256: string) {
  const { binding, file } = slot(registry, originalSha256, expectedSha256);
  const bytes = readContainedOrNull(workspace, file, MAX_BYTES);
  if (!bytes) throw new Error("profile_unverifiable");
  const { signature, profile: raw, ...saved } = record.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  const profile = parseDeploymentProfile(raw);
  if (digest(saved) !== digest(binding) || digest(profile) !== expectedSha256 || digest(raw) !== expectedSha256 ||
    !verifyHexDigestAny(digest({ ...binding, profile }), signature, getPublicKeyHistory(workspace, "auditor"))) {
    throw new Error("profile_unverifiable");
  }
  return profile;
}

/** Idempotent for the same bytes. A damaged or differently signed record stays in place for investigation. */
export function prepareProfileVersion(workspace: string, registry: DestinationRegistryV1, originalSha256: string,
  profile: DeploymentProfile, assertCurrent: () => void) {
  assertOwnerMode(workspace, "residency init");
  const { binding, file } = slot(registry, originalSha256, digest(profile));
  const authority = captureConfigSignatureAuthority(workspace, assertCurrent);
  withConfigSignaturePairLock(workspace, () => {
    authority.assertCurrent();
    if (readContainedOrNull(workspace, file, MAX_BYTES) === null) {
      const payload = { ...binding, profile };
      const signature = signHexDigest(digest(payload), getSigningKey(workspace, "config-signature"));
      const output = Buffer.from(canonicalize({ ...payload, signature }));
      if (output.length > MAX_BYTES) throw new Error("profile_unverifiable");
      authority.assertCurrent();
      writeContained(workspace, file, output, 0o600, "create");
    }
    readPreparedProfile(workspace, registry, originalSha256, binding.profileSha256);
    authority.assertCurrent();
  });
}
