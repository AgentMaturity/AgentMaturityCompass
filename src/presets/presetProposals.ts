import { z } from "zod";
import { STUB_PROVIDER_ID, STUB_PROVIDER_MODEL } from "../agent/stubProvider.js";
import { assertOwnerMode } from "../mode/mode.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { preparePresetsAsync, presetCompositionDigest, readPresets, resolvePreset, type AgentPreset } from "./agentPresets.js";

const name = z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/);
const request = z.object({
  id: name,
  description: z.string().trim().min(1).max(240).regex(/^[^\p{Cc}\p{Cf}]+$/u).optional(),
  clone: name.optional(),
  approve: z.string().regex(/^[0-9a-f]{64}$/).optional()
}).strict();

export class ProposalError extends Error {}

/** Reconstruct the whole proposal at approval time. No unsigned, caller-supplied composition is ever loaded. */
export async function reviewPresetProposal(workspace: string, raw: unknown, revalidate?: () => void) {
  const owner = () => { assertOwnerMode(workspace, "agent add"); revalidate?.(); };
  owner();
  const parsed = request.safeParse(raw);
  if (!parsed.success) throw new ProposalError("Use a lowercase preset ID and a short description. Capability overrides are not allowed.");
  const { id, description, clone, approve } = parsed.data;
  if (!description && !clone) throw new ProposalError("Describe this preset or choose a signed preset to clone.");
  if (/^(?:evolve-|a4-)/.test(id)) throw new ProposalError("Choose a name outside the managed preset namespaces.");
  const read = readPresets(workspace);
  if (!read.ok) throw new ProposalError("Verify the workspace's signed preset file before continuing.");
  if (read.presets.some(p => p.id === id)) throw new ProposalError("That preset already exists. Choose another name.");
  const source = read.presets.filter(p => p.id === clone);
  if (clone && (source.length !== 1 || /^(?:evolve-|a4-)/.test(clone))) {
    throw new ProposalError("Select one existing, unmanaged signed preset.");
  }
  const base: AgentPreset = source[0] ?? {
    id, description: description!, providerId: STUB_PROVIDER_ID, model: STUB_PROVIDER_MODEL,
    maxSteps: 2, maxTokens: 512, tools: "none", toolMode: "native"
  };
  // A clone inherits every execution setting. Never return secrets or hidden execution settings to a browser.
  if (base.fallbacks || base.persona || base.compaction || base.delegate || base.approveTools ||
      base.providerId !== STUB_PROVIDER_ID || base.model !== STUB_PROVIDER_MODEL || base.tools !== "none" || base.toolMode !== "native") {
    throw new ProposalError("Only local stub presets with no tools, delegation or custom policies can be cloned here.");
  }
  const preset: AgentPreset = { ...base, id, description: description ?? base.description };
  const digest = sha256Hex(canonicalize({ schema: "amc.preset-preview/1", preset, clone: clone ?? null, source: read.sha256 }));
  if (!approve) return { approved: false, digest, preset };
  if (approve !== digest) throw new ProposalError("The proposed settings or signed presets changed. Review a new preview.");
  const prepared = await preparePresetsAsync(workspace, [...read.presets, preset], {
    beforePublish: owner,
    assertInputsCurrent() {
      const current = readPresets(workspace);
      if (!current.ok || current.sha256 !== read.sha256) throw new ProposalError("Signed presets changed during approval. Review again.");
    }
  });
  prepared.publish();
  const saved = resolvePreset(workspace, id);
  if (!saved.ok || presetCompositionDigest(saved.preset) !== presetCompositionDigest(preset)) {
    throw new ProposalError("The saved preset could not be verified. Inspect the signed file before running.");
  }
  return { approved: true, digest, preset };
}
