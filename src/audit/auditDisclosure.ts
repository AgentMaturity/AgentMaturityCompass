import type { BenchInclusionProof, BenchProofBundle } from "../bench/benchProofs.js";
import { verifiedTransparencyLog } from "../transparency/logChain.js";
import { verifyTransparencyMerkle } from "../transparency/merkleIndexStore.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { AuditSelectionError, parseAuditInput, parseScope, requestedItems } from "./auditSelection.js";
import { buildBinderProofs, verifyBinderProofs } from "./binderProofs.js";
import { restrictedBinderSchema, type AuditBinderJson, type RestrictedBinder } from "./binderSchema.js";
import type { EvidenceRequest } from "./evidenceRequestSchema.js";

type Disclosure = RestrictedBinder["disclosure"];
function refuse(): never {
  throw new AuditSelectionError("AMC could not verify every requested item in this scope and reporting window. Check the items before exporting.", 409);
}
const eventId = (hash: string) => "inc_" + hash.slice(0, 16);
const sorted = (ids: readonly string[]) => [...ids].sort();
const same = (a: string[], b: string[]) => canonicalize(sorted(a)) === canonicalize(sorted(b));

/** Choose from the same 30-day observation as the controls. Filter by exact
 * event before generating any proofs. Node membership cannot be inferred from
 * the event type or from a user-supplied node name. */
export function requestedProofs(workspace: string, scope: { type: string; id: string },
  request: EvidenceRequest, windowHashes: string[]): { disclosure: Disclosure; proofs: BenchProofBundle } {
  const target = parseScope({ scopeType: request.scope.type, scopeId: request.scope.id });
  if (scope.type !== target.scopeType || scope.id !== target.scopeId) refuse();
  const items = parseAuditInput(requestedItems, request.requestedItems);
  const disclosure: Disclosure = { requestId: request.requestId, requestSha256: sha256Hex(canonicalize(request)),
    controlMapSha256: request.controlMapSha256, controlIds: [], proofIds: [], artifacts: [], sourceEventHashes: [] };
  const hashes = new Set<string>(), kinds = new Set<string>();
  const inWindow = new Set(windowHashes);
  const log = verifiedTransparencyLog(workspace, { readOnly: true });
  if (!log.ok) refuse();
  const available = log.entries.filter(row => inWindow.has(row.hash) &&
    (scope.type === "WORKSPACE" || (scope.type === "AGENT" && row.agentId === scope.id)));
  for (const item of items) {
    if (item.kind === "CONTROL") {
      disclosure.controlIds.push(item.controlId);
      continue;
    }
    const matches = available.filter(row => item.kind === "PROOF" ? eventId(row.hash) === item.id
      : row.artifact.id === item.id && row.artifact.sha256.toLowerCase() === item.sha256);
    if (matches.length !== 1) refuse();
    const row = matches[0]!;
    if (item.kind === "PROOF") disclosure.proofIds.push(item.id);
    else disclosure.artifacts.push({ idSha256: sha256Hex(item.id), sha256: item.sha256, eventHash: row.hash });
    hashes.add(row.hash);
    kinds.add(row.type);
  }
  disclosure.sourceEventHashes = sorted([...hashes]);
  if (hashes.size === 0) return { disclosure, proofs: { transparencyRoot: null, merkleRoot: null, proofs: [] } };
  const tree = verifyTransparencyMerkle(workspace);
  if (!tree.ok || tree.leafCount !== log.entryCount) refuse();
  const selected = buildBinderProofs({ workspace, includeEventKinds: [...kinds], includeEventHashes: disclosure.sourceEventHashes });
  // Only the signed Merkle root is needed to check the paths. Omit the workspace log's last event.
  const proofs = { ...selected, transparencyRoot: null };
  if (proofs.merkleRoot === null || !verifyBinderProofs(proofs).ok || !matchesDisclosure(disclosure, proofs.proofs)) refuse();
  return { disclosure, proofs };
}

export function matchesDisclosure(disclosure: Disclosure, proofs: readonly BenchInclusionProof[]): boolean {
  const ids = new Set(proofs.map(proof => proof.proofId));
  const hashes = new Set(proofs.map(proof => proof.eventHash));
  const requested = new Set([...disclosure.proofIds, ...disclosure.artifacts.map(row => eventId(row.eventHash))]);
  return ids.size === proofs.length && hashes.size === proofs.length
    && same([...ids], [...requested]) && same([...hashes], disclosure.sourceEventHashes)
    && disclosure.artifacts.every(row => hashes.has(row.eventHash))
    && proofs.every(row => row.proofId === eventId(row.eventHash));
}

export function disclosureManifest(disclosure: Disclosure) {
  return { v: 2, requestSha256: disclosure.requestSha256, controlIds: disclosure.controlIds,
    sourceEventHashes: disclosure.sourceEventHashes };
}

export function proofFileDigest(files: { path: string; bytes: Buffer }[]): string {
  const hashes = files.filter(row => row.path.startsWith("proofs/")).map(row => [row.path, sha256Hex(row.bytes)]);
  return sha256Hex(canonicalize(hashes.sort(([a], [b]) => a! < b! ? -1 : a === b ? 0 : 1)));
}

export function restrictBinder(source: AuditBinderJson, disclosure: Disclosure, proofFilesSha256: string): RestrictedBinder {
  const { binderId, scope, generatedTs } = source;
  const { mapId, families } = source.sections.controls;
  const requested = new Set(disclosure.controlIds);
  const included = families.flatMap(({ familyId, controls }) => {
    const selected = controls.filter(row => requested.has(row.controlId)).map(({ controlId, status }) => ({ controlId, status }));
    if (!selected.length) return [];
    return [{ familyId, controls: selected, statusSummary: {
      pass: selected.filter(row => row.status === "PASS").length,
      fail: selected.filter(row => row.status === "FAIL").length,
      insufficient: selected.filter(row => row.status === "INSUFFICIENT_EVIDENCE").length
    } }];
  });
  if (!same(included.flatMap(row => row.controls.map(control => control.controlId)), disclosure.controlIds)) refuse();
  const proofBindings = { ...source.proofBindings, calculationManifestSha256: sha256Hex(canonicalize(disclosureManifest(disclosure))) };
  return restrictedBinderSchema.parse({ v: 2, binderId, scope, generatedTs, disclosure, proofBindings, proofFilesSha256,
    sections: { controls: { mapId, families: included } } });
}
