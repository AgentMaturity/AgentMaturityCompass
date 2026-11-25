/**
 * HP-37 part B: what reviewers of an evolved persona see, bound into the version approval they decide.
 *
 * When an owner raises the version approval for a session that ran a preset `amc evolve propose` wrote (the existing
 * `amc lifecycle update-status --request <session>`), the request builder calls `bindEvolveReview`. It checks the links:
 * the session's signed composition record names exactly the proposed preset, with no flag overriding it, for the
 * proposed agent; both presets are still the ones the proposal recorded; the agent's latest granted version still ran
 * the base preset. It builds the review content and binds its digest into the request's review as `contentDigest`, with
 * `contentSchema: "amc.evolve-review/v1"`. The request digest every approver passes to
 * `amc approvals approve --expect-request-digest` covers both fields, so approving the request approves that content.
 *
 * The review content is a list of lines, each already escaped for the terminal: the full candidate persona, its line
 * diff against the persona production runs today, and the production harness diff the request carries. Its digest is
 * the SHA-256 of the lines joined with newlines, which is byte for byte what `amc evolve show <loop> --approval <id>`
 * prints. A session that ran a proposed preset in any other way is refused a request, never given one without the digest.
 */
import { approvalRequestBindingDigest } from "../approvals/approvalChainStore.js";
import { getApprovalInboxItem } from "../approvals/approvalInbox.js";
import { nativeUpdateApprovalIntentSchema } from "../approvals/nativeUpdateGrant.js";
import { manifestDigest, type AgentVersionManifest } from "../contracts/v1/agentVersionManifest.js";
import { readNativeUpdatePolicy } from "../approvals/nativeUpdatePolicyRecord.js";
import type { ApprovalRequestRecord } from "../approvals/approvalSchemas.js";
import { presetCompositionDigest, resolvePreset } from "../presets/agentPresets.js";
import { unifiedDiff } from "../tools/builtin/lineDiff.js";
import { sha256Hex } from "../utils/hash.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { assertProductionBase, composedPresets } from "./evolveProduction.js";
import { proposals, type ProposalRecord } from "./evolveTrust.js";

const REVIEW_SCHEMA = "amc.evolve-review/v1";

/** The review content: every line escaped for the terminal, so what is shown is what is digested. */
function reviewLines(input: { proposal: ProposalRecord; versionDigest: string; basePersona: string; candidatePersona: string; harnessDiff: readonly string[] }): string[] {
  const { proposal: p } = input, n = p.numbers;
  const diff = unifiedDiff("persona", input.basePersona, input.candidatePersona, { context: 3, maxOutputLines: 5000 });
  if (diff.truncated) throw new Error("the persona change is too large to show in full, so it cannot be reviewed");
  return [
    `Evolved persona review (${REVIEW_SCHEMA})`,
    `Agent ${p.agentId}, version ${input.versionDigest}, preset ${p.derivedPreset.id} (from ${p.basePreset.id}), loop ${p.loopId}.`,
    `Receipt ${p.receiptDigest}, evaluator key ${p.evaluatorKey}, safety suite ${p.safetySuitePin}.`,
    `Verdict IMPROVED: ${n.families} test families, ${n.wins} better, ${n.losses} worse, ${n.ties} the same; sign test p ${n.pValue === null ? "n/a" : n.pValue.toFixed(4)} against ${n.alpha}.`,
    `Isolation: ${p.isolation}. ${p.note}`,
    "Full candidate persona (model-written text; control and bidi characters are shown as \\uXXXX):",
    ...input.candidatePersona.split("\n").map((line) => `| ${line}`),
    `Change against the persona production runs today (preset ${p.basePreset.id}):`,
    ...(diff.text === "" ? ["(no change)"] : diff.text.split("\n")),
    "Production harness change against the last approved version:",
    ...(input.harnessDiff.length === 0 ? ["(none recorded: no approved version with a harness record to compare with)"] : input.harnessDiff)
  ].map(escapeTerminalControls);
}

const reviewDigest = (lines: readonly string[]): string => sha256Hex(lines.join("\n"));

/** The persona of a preset the proposal recorded, refused when the preset is gone or changed since. */
function recordedPersona(workspace: string, preset: { id: string; digest: string }): string {
  const resolved = resolvePreset(workspace, preset.id);
  if (!resolved.ok || presetCompositionDigest(resolved.preset) !== preset.digest || resolved.preset.persona === undefined) {
    throw new Error(`preset ${preset.id} changed since the evolved persona was proposed. A loop id lands once: measure a new loop against the preset as it is now and propose that`);
  }
  return resolved.preset.persona;
}

/** The proposal a session's composition ran, refused when the session ran a proposed preset in any way but as proposed. */
function proposalRun(workspace: string, manifest: AgentVersionManifest, sessionId: string): ProposalRecord | null {
  const { presets, overrides } = composedPresets(workspace, sessionId, manifest.compositionDigest);
  // Every derived preset is named evolve-<loop> (and the source digest covers the id): any other request reads no proposals.
  if (!presets.some((one) => one.id.startsWith("evolve-"))) return null;
  const matched = proposals(workspace).filter((p) => presets.some((one) => one.id === p.derivedPreset.id || one.digest === p.derivedPreset.digest));
  if (matched.length === 0) return null;
  const p = matched.at(-1)!;
  const exact = presets.length === 1 && presets[0]!.id === p.derivedPreset.id && presets[0]!.digest === p.derivedPreset.digest;
  if (!exact || overrides.length > 0 || manifest.agentId !== p.agentId || new Set(matched.map((one) => one.derivedPreset.digest)).size > 1) {
    throw new Error(`session ${sessionId} ran evolved preset ${p.derivedPreset.id} but not exactly as proposed (another agent, another preset digest, or a flag overriding it). Start it again with amc --agent ${p.agentId} agent-loop run --preset ${p.derivedPreset.id} and no flag that overrides the preset, and request approval for that session`);
  }
  return p;
}

/** For the version approval request builder: the review with the evolve review content digest bound, or unchanged when the session ran no proposed preset. */
export function bindEvolveReview<R extends { sessionId: string; harnessDiff?: readonly string[] }>(workspace: string, manifest: AgentVersionManifest, review: R):
  R & { contentDigest?: string; contentSchema?: typeof REVIEW_SCHEMA } {
  const p = proposalRun(workspace, manifest, review.sessionId);
  if (p === null) return review;
  assertProductionBase(workspace, p.agentId, p.basePreset);
  const lines = reviewLines({ proposal: p, versionDigest: manifestDigest(manifest),
    basePersona: recordedPersona(workspace, p.basePreset), candidatePersona: recordedPersona(workspace, p.derivedPreset), harnessDiff: review.harnessDiff ?? [] });
  return { ...review, contentDigest: reviewDigest(lines), contentSchema: REVIEW_SCHEMA };
}

/** The evolve landing a version approval request is, read from its review: the loop and the bound content digest; null for any other request. */
export function evolveLandingOf(workspace: string, request: ApprovalRequestRecord): { loopId: string; contentDigest: string } | null {
  const intent = nativeUpdateApprovalIntentSchema.safeParse(request.authorizationIntent);
  const review = intent.success ? intent.data.review : null;
  if (!intent.success || review === null || review.contentSchema !== REVIEW_SCHEMA || review.contentDigest === undefined) return null;
  const preset = composedPresets(workspace, review.sessionId, intent.data.manifest.compositionDigest).presets.find((one) => one.id.startsWith("evolve-"));
  return preset === undefined ? null : { loopId: preset.id.slice("evolve-".length), contentDigest: review.contentDigest };
}

export interface EvolveReview {
  readonly lines: string[];
  readonly digest: string;
  readonly agentId: string;
  readonly requestDigest: string;
  /** Null when the request can be decided now; otherwise why it cannot (and no approve command is shown). */
  readonly notApprovable: string | null;
  /** The update policy as it is now: `block`, `notify`, `require-suite`, `absent` or `invalid`. */
  readonly policy: string;
}

/**
 * What reviewers of an evolve version approval see: the review content rebuilt from this workspace (the proposal, both
 * presets, the request's version and harness diff), refused unless the request binds it (`contentSchema` and
 * `contentDigest`, both required for an evolve landing) with exactly this digest.
 */
export function evolveReviewFor(workspace: string, loopId: string, approvalId: string): EvolveReview {
  const p = proposals(workspace).filter((one) => one.loopId === loopId).at(-1);
  if (p === undefined) throw new Error(`no evolved persona of loop ${loopId} was proposed in this workspace`);
  const item = getApprovalInboxItem({ workspace, agentId: p.agentId, approvalRequestId: approvalId });
  if (!item.requestIntegrity.valid || !item.chainIntegrity.valid) throw new Error(`approval ${approvalId} does not verify (${item.requestIntegrity.reasonCode ?? item.chainIntegrity.reasonCode ?? "unknown"}); do not decide it`);
  const intent = nativeUpdateApprovalIntentSchema.safeParse(item.request.authorizationIntent);
  const review = intent.success ? intent.data.review : null;
  if (!intent.success || review === null || review.contentSchema !== REVIEW_SCHEMA || review.contentDigest === undefined) {
    throw new Error(`approval ${approvalId} does not bind an evolve review (contentSchema and contentDigest); do not approve it as the evolved persona`);
  }
  const lines = reviewLines({ proposal: p, versionDigest: intent.data.versionDigest, basePersona: recordedPersona(workspace, p.basePreset),
    candidatePersona: recordedPersona(workspace, p.derivedPreset), harnessDiff: review.harnessDiff ?? [] });
  const digest = reviewDigest(lines);
  if (digest !== review.contentDigest) throw new Error(`the review content of loop ${loopId} is not what approval ${approvalId} binds; do not approve it`);
  const policy = readNativeUpdatePolicy(workspace);
  const notApprovable = !item.contextIntegrity.valid ? `its context does not verify (${item.contextIntegrity.reasonCode ?? "unknown"})`
    : item.status !== "PENDING" ? `its status is ${item.status}, not PENDING` : null;
  return { lines, digest, agentId: p.agentId, requestDigest: approvalRequestBindingDigest(item.request), notApprovable,
    policy: policy.state === "verified" ? policy.outcome : policy.state };
}
