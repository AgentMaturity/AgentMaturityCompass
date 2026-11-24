import { z } from "zod";
import { sha256Hex } from "../../utils/hash.js";
import { canonicalize } from "../../utils/json.js";

export interface AgentVersionManifest {
  v: 1; agentId: string; deploymentId: string;
  /** `fallbacks` (HP-09): the signed fallback routes, in order; absent when none, so a manifest without them keeps its digest. */
  model: { providerId: string; model: string; providerReportedVersion: string | null; fallbacks?: { providerId: string; model: string }[] };
  systemPromptSha256: string; toolsDigest: string | null; policyDigest: string;
  compiledPlanDigest: string; harnessVersion: string; compositionDigest: string;
  corpusDigests: string[];
}

const text = z.string().min(1);
/** Parses a manifest read from a file, a request body or a ledger row. Strict: an unknown key is refused. */
export const agentVersionManifestSchema = z.strictObject({
  v: z.literal(1), agentId: text, deploymentId: text,
  model: z.strictObject({ providerId: text, model: text, providerReportedVersion: text.nullable(),
    fallbacks: z.array(z.strictObject({ providerId: text, model: text })).min(1).optional() }),
  systemPromptSha256: text, toolsDigest: text.nullable(), policyDigest: text,
  compiledPlanDigest: text, harnessVersion: text, compositionDigest: text,
  corpusDigests: z.array(text)
});

/** sha256 of canonicalize(m), prefixed like the plan digests. */
export function manifestDigest(m: AgentVersionManifest): string {
  return `sha256:${sha256Hex(canonicalize(m))}`;
}
