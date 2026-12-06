import { basename, join } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { verifyPosthocAuditSamplingReceipt, type PosthocAuditSamplingReceipt } from "../audit/posthocAuditSampling.js";
import { scopedAttestationV2Schema } from "../contracts/v2/scopedAttestation.js";
import { verifyCanonical } from "../keys/algorithmPolicy.js";
import { assertKeysetComplete } from "../keys/keyset.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { verifyCurrentPurposeCredentialSignature } from "../keys/purposeCredentialSignature.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { readCheckpointChain } from "../time/checkpoint.js";
import { checkpointNoteText, latestAnchorFiles, verifyAnchorReceipt } from "../transparency/anchors/anchor.js";
import { parseSignedNote } from "../transparency/checkpointNote.js";
import { loadTrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";
import { readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { LOCAL_PURPOSES } from "../vault/vaultPayload.js";
import type { ParsedEvidenceEvent } from "./gates.js";
import { HIGHER_GATE_QUESTION } from "./levelSemantics.js";
const HASH = z.string().regex(/^[a-f0-9]{64}$/);
const ID = z.string().min(1).max(256);
const windowSchema = z.strictObject({ start: z.iso.datetime(), end: z.iso.datetime() });
const scopeSchema = z.strictObject({
  tenant: ID, deployment: ID, deploymentDigest: HASH, snapshotDigest: HASH,
  profile: ID, profileVersion: ID, subject: ID, window: windowSchema
});
const configSchema = z.strictObject({
  scope: scopeSchema, reviewerPublicKey: z.string().min(1).max(8192),
  issuerKeyIds: z.array(HASH).min(1).max(64), trustRoots: z.array(HASH).min(1).max(64),
  rootThreshold: z.number().int().positive().optional()
});
const sampleSchema = z.strictObject({
  type: z.literal("amc.diagnostic-sampling-attestation/v1"), questionId: ID, subject: ID,
  workspaceId: ID, window: windowSchema, anchoredRangeHash: HASH, receiptHash: HASH,
  signature: z.string().min(1).max(128)
});
export type DiagnosticSamplingAttestation = z.infer<typeof sampleSchema>;
export type DiagnosticDeploymentScope = z.infer<typeof scopeSchema>;
type Authority = z.infer<typeof configSchema>;
type Window = z.infer<typeof windowSchema>;
type StandaloneOptions = {
  trustLists: unknown[]; trustRoots: string[]; rootThreshold?: number; asOf: Date;
  expectScope: { tenant: string; deployment: string; subject: string; profile: string };
  knownSequences: Record<string, number>; evidence: ReadonlyMap<string, Uint8Array>;
};
type StandaloneVerifier = { verifyArtifact(bytes: Uint8Array, opts: StandaloneOptions): unknown; exitCode(report: unknown): number };

export interface DiagnosticSamplingProvider {
  read(): { attestation: unknown; receipt: PosthocAuditSamplingReceipt } | null;
}
export interface DiagnosticScopeProvider {
  read(): Authority | null;
}
export interface DiagnosticSequenceWatermark {
  accept(key: string, sequence: number, digest: string, verify: (highest: number) => boolean): boolean;
}
export interface DiagnosticRegistryProvider {
  read(): { attestation: unknown; trustLists: unknown[]; evidence: Record<string, string> } | null;
}
export interface HigherGateEvidence {
  samplingIncludes(row: ParsedEvidenceEvent): boolean;
  qualify(level: 4 | 5, rows: readonly ParsedEvidenceEvent[]): boolean;
}

const configPath = ".amc/amc.config.yaml";
const MAX_INPUT = 4 * 1024 * 1024;
function document(workspace: string, path: string): unknown {
  const bytes = readContainedOrNull(workspace, path, MAX_INPUT);
  return bytes === null ? null : JSON.parse(bytes.toString("utf8")) as unknown;
}

function signedAuthority(workspace: string): Authority | null {
  const config = readContainedOrNull(workspace, configPath, MAX_INPUT);
  if (!config) return null;
  const parsed = YAML.parse(config.toString("utf8")) as { diagnosticHigherGates?: unknown } | null;
  if (parsed?.diagnosticHigherGates === undefined) return null;
  const signature = z.object({ configSha256: HASH, signature: z.string().min(1).max(4096) })
    .parse(document(workspace, `${configPath}.sig`));
  const digest = sha256Hex(config);
  assertKeysetComplete(workspace);
  return signature.configSha256 === digest && verifyCurrentPurposeCredentialSignature(workspace, "config-signature",
    Buffer.from(digest, "hex"), Buffer.from(signature.signature, "base64"))
    ? configSchema.parse(parsed.diagnosticHigherGates) : null;
}

const watermarkRel = ".amc/diagnostic-higher-gate-sequences.json";
const watermarkSchema = z.record(HASH, z.strictObject({ sequence: z.number().int().positive().safe(), digest: HASH }));
export function diagnosticSequenceWatermark(workspace: string): DiagnosticSequenceWatermark {
  return {
    accept: (key, sequence, digest, verify) => withControlFileLock({
      root: join(workspace, ".amc"), name: "diagnostic-higher-gate-sequences", operation: () => {
        const marks = watermarkSchema.parse(document(workspace, watermarkRel) ?? {});
        const prior = marks[key];
        if (prior && (sequence < prior.sequence || (sequence === prior.sequence && digest !== prior.digest))) return false;
        if (!verify(prior?.sequence ?? 0)) return false;
        if (!prior || sequence > prior.sequence) {
          marks[key] = { sequence, digest };
          writeContained(workspace, watermarkRel, canonicalize(marks), 0o600);
        }
        return true;
      }
    })
  };
}

export function samplingDigest(body: Omit<DiagnosticSamplingAttestation, "signature">): Buffer {
  return Buffer.from(sha256Hex(`AMC_DIAGNOSTIC_SAMPLING_V1\0${canonicalize(body)}`), "hex");
}

export function anchoredRangeDigest(checkpointDigest: string, rows: readonly Pick<EvidenceEvent, "id" | "event_hash">[]): string {
  return sha256Hex(canonicalize({ type: "amc.diagnostic-ledger-range/v1", checkpointDigest,
    rows: rows.map(row => [row.id, row.event_hash]) }));
}

export function verifyDiagnosticSampling(input: {
  attestation: unknown; receipt: PosthocAuditSamplingReceipt; reviewerPublicKey: string;
  workspaceId: string; subject: string; window: Window; anchoredRangeHash: string;
  covered: ReadonlyMap<string, EvidenceEvent>; now: number;
}): boolean {
  const { signature, ...body } = sampleSchema.parse(input.attestation);
  const { receipt, window } = input;
  const start = Date.parse(window.start), end = Date.parse(window.end);
  return body.questionId === HIGHER_GATE_QUESTION && body.workspaceId === input.workspaceId && body.subject === input.subject
    && body.window.start === window.start && body.window.end === window.end && body.anchoredRangeHash === input.anchoredRangeHash
    && body.receiptHash === receipt.receiptHash && Buffer.from(signature, "base64").toString("base64") === signature
    && verifyCanonical("ed25519", samplingDigest(body), input.reviewerPublicKey, Buffer.from(signature, "base64"))
    && !receipt.failClosed && Date.parse(receipt.generatedAt) >= end && Date.parse(receipt.generatedAt) <= input.now
    && verifyPosthocAuditSamplingReceipt(receipt).valid
    && receipt.rows.every(row => row.agentId === input.subject && row.reviewDecision === "pass"
      && row.scoreImpactQuestionIds.includes(HIGHER_GATE_QUESTION)
      && Date.parse(row.completedAt) >= start && Date.parse(row.completedAt) <= end
      && Date.parse(row.sampledAt) >= Date.parse(row.completedAt) && Date.parse(row.sampledAt) <= Date.parse(receipt.generatedAt)
      && row.evidenceRefs.every(ref => {
        const observed = input.covered.get(ref.eventId);
        return observed?.event_hash === ref.eventHash && observed.event_type === ref.eventType;
      }));
}

async function loadDiagnosticVerifier(): Promise<StandaloneVerifier> {
  // The normal CLI has this module under dist/diagnostic; the standalone API bundles it under dist/.
  const entry = basename(new URL(import.meta.url).pathname);
  const asset = new URL(entry.endsWith(".ts") ? "../../packages/verifier/src/index.ts"
    : entry === "standalone-api.js" ? "./diagnostic-verifier.mjs" : "../diagnostic-verifier.mjs", import.meta.url);
  return await import(asset.href) as StandaloneVerifier;
}

export function verifyDiagnosticRegistry(input: {
  candidate: NonNullable<ReturnType<DiagnosticRegistryProvider["read"]>>; authority: Authority;
  workspaceId: string; ownKeyIds: readonly string[]; now: number; watermark: DiagnosticSequenceWatermark; verifier: StandaloneVerifier;
}): boolean {
  const { candidate, authority, workspaceId } = input;
  const scope = authority.scope;
  const attestation = scopedAttestationV2Schema.parse(candidate.attestation);
  if (attestation.workspaceId !== workspaceId || attestation.deployment.deploymentDigest !== scope.deploymentDigest
    || attestation.snapshotDigest !== scope.snapshotDigest || attestation.profile.version !== scope.profileVersion
    || attestation.window.start !== scope.window.start || attestation.window.end !== scope.window.end
    || !authority.issuerKeyIds.includes(attestation.issuerKeyId) || input.ownKeyIds.includes(attestation.issuerKeyId)
    || attestation.exclusions.some(row => row.controlId === HIGHER_GATE_QUESTION)) return false;
  const evidence = new Map(Object.entries(candidate.evidence).map(([hash, bytes]) => [HASH.parse(hash), Buffer.from(bytes, "base64")]));
  const controls = z.array(z.object({ controlId: ID })).parse(JSON.parse(evidence.get(attestation.controlResultsDigest)?.toString("utf8") ?? "null"));
  if (controls.filter(control => control.controlId === HIGHER_GATE_QUESTION).length !== 1) return false;
  const bytes = Buffer.from(canonicalize(attestation));
  const key = sha256Hex(canonicalize([scope.tenant, workspaceId, scope.subject, attestation.issuerKeyId]));
  return input.watermark.accept(key, attestation.sequence, sha256Hex(bytes), highest => {
    const report = input.verifier.verifyArtifact(bytes, {
      trustLists: candidate.trustLists, trustRoots: authority.trustRoots,
      ...(authority.rootThreshold === undefined ? {} : { rootThreshold: authority.rootThreshold }),
      asOf: new Date(input.now), expectScope: { tenant: scope.tenant, deployment: scope.deployment,
        subject: scope.subject, profile: scope.profile }, knownSequences: { [scope.subject]: highest }, evidence
    });
    return input.verifier.exitCode(report) === 0;
  });
}

export async function loadHigherGateEvidence(input: {
  workspace: string; subject: string; now: number; windowStart: number; ledger: () => readonly EvidenceEvent[];
  sampling?: DiagnosticSamplingProvider; scope?: DiagnosticScopeProvider;
  registry?: DiagnosticRegistryProvider; watermark?: DiagnosticSequenceWatermark;
}): Promise<HigherGateEvidence | undefined> {
  const { workspace, subject, now } = input;
  const scopeProvider: DiagnosticScopeProvider = input.scope ?? { read: () => signedAuthority(workspace) };
  try {
    const authority = scopeProvider.read();
    if (!authority || authority.scope.subject !== subject) return undefined;
    const { window } = authority.scope;
    const start = Date.parse(window.start), end = Date.parse(window.end);
    if (start < input.windowStart || start >= end || end > now) return undefined;
    const sampleProvider: DiagnosticSamplingProvider = input.sampling ?? {
      read: () => document(workspace, ".amc/diagnostic-sampling.json") as ReturnType<DiagnosticSamplingProvider["read"]>
    };
    const registryProvider: DiagnosticRegistryProvider = input.registry ?? {
      read: () => document(workspace, ".amc/diagnostic-attestation.json") as ReturnType<DiagnosticRegistryProvider["read"]>
    };
    const workspaceId = workspaceIdFromDirectory(workspace);
    const sample = sampleProvider.read();
    if (!sample) return undefined;
    const sampledRange = sampleSchema.parse(sample.attestation).anchoredRangeHash;
    const trust = loadTrustContext({ now: new Date(now) });
    const checkpoints = readCheckpointChain(workspace, trust);
    const ledger = input.ledger();
    const verifier = await loadDiagnosticVerifier().catch(() => null);
    const positions = new Map(ledger.map((row, index) => [row.id, index]));
    const samplingIncludes = (row: ParsedEvidenceEvent) => row.ts >= start && row.ts <= end;
    return {
      samplingIncludes,
      qualify: (level, rows) => {
        try {
          if (level === 5) {
            const candidate = registryProvider.read();
            return Boolean(candidate && verifier && verifyDiagnosticRegistry({ candidate, verifier, authority, workspaceId, now,
              ownKeyIds: LOCAL_PURPOSES.flatMap(purpose => getPurposeKeyHistory(workspace, purpose).map(pem => sha256Hex(pem))),
              watermark: input.watermark ?? diagnosticSequenceWatermark(workspace) }));
          }
          const anchored = rows.map(row => ({
            row, index: positions.get(row.id) ?? -1
          })).sort((a, b) => a.index - b.index);
          if (anchored.length === 0 || anchored.some(({ row, index }) => index < 0 || ledger[index]?.event_hash !== row.event_hash
            || row.meta.agentId !== subject || !samplingIncludes(row))) return false;
          const covered = anchored.map(({ row }) => row);
          const lastIndex = anchored.at(-1)!.index;
          const verified = checkpoints.find(({ checkpoint, sha256 }) => checkpoint.transparency?.algorithm === "rfc9162-sha256"
            && lastIndex < checkpoint.ledger.eventCount
            && ledger[checkpoint.ledger.eventCount - 1]?.event_hash === checkpoint.ledger.headEventHash
            && anchoredRangeDigest(sha256, covered) === sampledRange);
          const tree = verified?.checkpoint.transparency;
          if (!verified || !tree) return false;
          const { checkpoint, sha256 } = verified;
          const anchor = latestAnchorFiles(workspace, checkpoint.sequence);
          if (!anchor || parseSignedNote(anchor.note).text !== checkpointNoteText({
            workspaceId, sequence: checkpoint.sequence, checkpointSha256: sha256, treeSize: tree.leafCount, rootHash: tree.root
          }) || verifyAnchorReceipt(anchor.receipt, anchor.note, trust).status !== "anchored") return false;
          return verifyDiagnosticSampling({ ...sample, reviewerPublicKey: authority.reviewerPublicKey,
            workspaceId, subject, window, now, anchoredRangeHash: sampledRange,
            covered: new Map(covered.map(row => [row.id, row]))
          });
        } catch {
          return false;
        }
      }
    };
  } catch {
    return undefined;
  }
}
