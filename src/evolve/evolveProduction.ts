/**
 * HP-37 part B: which preset production runs. The answer is read from the agent's latest granted version: its grant
 * names the session the quorum approved, and that session's signed composition record (whose declared composition is
 * the granted manifest's) names the preset it was started from. An evolved persona is measured against that preset and
 * reviewed as a change against it, so `propose` and the request builder refuse a base preset that is not it.
 */
import { nativeUpdateApprovals } from "../approvals/nativeUpdateGrant.js";
import { readVerifiedUpdateSession } from "../lifecycle/updateEvidenceReader.js";
import { compositionSource, type CompositionSource } from "../prompt/context/compositionProvenance.js";

/** The preset and override sources of the session's composition record whose declared composition is this version's. */
export function composedPresets(workspace: string, sessionId: string, compositionDigest: string): { presets: CompositionSource[]; overrides: CompositionSource[] } {
  const declared = compositionSource("policy", "declared-composition", compositionDigest).digest;
  const rows = readVerifiedUpdateSession(workspace, sessionId)?.rows ?? [];
  const sources = rows.flatMap((row) => {
    const meta = JSON.parse(row.meta_json) as { auditType?: string; phase?: string; sources?: CompositionSource[] };
    if (meta.auditType !== "NATIVE_COMPOSITION_PROVENANCE" || meta.phase !== "compose" || !Array.isArray(meta.sources)) return [];
    return meta.sources.some((one) => one.id === "declared-composition" && one.digest === declared) ? meta.sources : [];
  });
  return { presets: sources.filter((one) => one.kind === "preset"), overrides: sources.filter((one) => one.kind === "override") };
}

const grantFirst = (agentId: string): string => `Grant the production version first: start it once (amc --agent ${agentId} agent-loop run --preset <production preset> "<a short task>"), `
  + `request approval with amc lifecycle update-status --agent ${agentId} --request <session id> --session-token-file <owner token>, and let the quorum approve it`;

/** The preset (id and composition digest) the agent's current granted version was started from, or a refusal. */
function productionPreset(workspace: string, agentId: string): { id: string; digest: string } {
  const { latest, invalid } = nativeUpdateApprovals(workspace, agentId, "", Date.now());
  if (invalid) throw new Error(`the version grants of agent ${agentId} do not verify, so nothing shows which preset production runs`);
  if (latest === null) throw new Error(`agent ${agentId} has no granted version here, so nothing shows which preset production runs. ${grantFirst(agentId)}`);
  const { current } = nativeUpdateApprovals(workspace, agentId, latest.versionDigest, Date.now());
  if (current === null || current.sessionId === null) throw new Error(`the last version grant of agent ${agentId} was revoked, no longer matches the update policy, or names no session. ${grantFirst(agentId)}`);
  const { presets, overrides } = composedPresets(workspace, current.sessionId, current.manifest.compositionDigest);
  if (presets.length !== 1 || overrides.length > 0) throw new Error(`agent ${agentId}'s granted version was not started from one preset without overriding flags, so it names no production preset. ${grantFirst(agentId)}`);
  return { id: presets[0]!.id, digest: presets[0]!.digest };
}

/** Refuses unless the agent's granted version ran exactly this base preset. */
export function assertProductionBase(workspace: string, agentId: string, base: { id: string; digest: string }): void {
  const production = productionPreset(workspace, agentId);
  if (production.id !== base.id || production.digest !== base.digest) {
    throw new Error(`production runs preset ${production.id} (digest ${production.digest.slice(0, 12)}) for agent ${agentId}, but the loop measured preset ${base.id} (digest ${base.digest.slice(0, 12)}); `
      + `measure a new loop against preset ${production.id} and propose that`);
  }
}
