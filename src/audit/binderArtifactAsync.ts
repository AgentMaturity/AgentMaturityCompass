import { caseCode } from "./caseCode.js";
import { describePolicySigner } from "../crypto/signing/signer.js";
import { matchReviewed, publicCaseScope } from "./caseMembers.js";
import { CaseChanged, type CaseDraft } from "./caseDraft.js";
import { casePapers } from "./casePapers.js";
import { stageMembers } from "./binderArtifactMembers.js";
import { captureAuditOutputAliases } from "./binderOutputAliases.js";
import { KeyProviderError } from "../keys/provider.js";
import { KeyRevokedError } from "../keys/keyRevocations.js";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AuditSelectionError, captureStudioDestination } from "./auditSelection.js";
import { proofFileDigest, restrictBinder } from "./auditDisclosure.js";
import { claimApprovedExport } from "./evidenceRequestFulfillment.js";
import type { AuditBinderJson } from "./binderSchema.js";
import { cleanupDir } from "../utils/archiveFiles.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { captureOrgFiles, captureOrgPairsAuthority, assertOrgPairsCurrent, observedFileMode } from "../org/preparedOrgPairs.js";
import { captureWorkspaceLogAuthority, appendTransparencyEntryAttemptAsync } from "../transparency/asyncWorkspaceAppend.js";
import { benchProofFileBytes } from "../bench/benchProofs.js";
import { captureAuditBinderPolicies, prepareAuditBinderCollection } from "./binderCollectionPlan.js";
import { binderCachePath, prepareBinderCacheAsync } from "./binderStore.js";
import { prepareBinderSignatureAsync } from "./binderSigner.js";
import { BinderPrivateText, scanBinderForPii } from "./binderRedaction.js";
import { publishAuditFiles, AuditBinderPublicationError, type AuditPublicationOptions } from "./binderPublication.js";
import { writeAuditBinderStaging, createStagedAuditTar } from "./binderArtifactMembers.js";
import type { AuditBinderCreateResult } from "./binderArtifact.js";
import type { EvidenceRequest } from "./evidenceRequestSchema.js";
import type { TrustContext } from "../trust/trustContext.js";
import { inCheckPass } from "../utils/checkPass.js";

export interface AuditBinderArtifactAttempt {
  readonly result: AuditBinderCreateResult;
  /** Genuine original intrinsic authority + exact owned artifact/cache identities; no old collection/request/log callback. */
  assertArtifactCurrent(): void;
  /** Last genuine own log state; preparation-only when a successor append will change it. */
  assertLogCurrent(): void;
}
function signingEnabled() { if (process.env.AMC_NO_SIGN === "1") throw new Error("no-sign mode does not authorize policy signing"); }
async function createAuditBinderArtifactOwned(input: { workspace: string; scopeType: "WORKSPACE" | "NODE" | "AGENT"; scopeId?: string;
  outFile: string; review?: CaseDraft; nowTs?: number; request?: EvidenceRequest | null; trust?: TrustContext }, options: AuditPublicationOptions = {}): Promise<AuditBinderArtifactAttempt> {
  options = { ...options }; signingEnabled();
  const reserve = input.request ? claimApprovedExport(input.request) : options.reserveExternalShare;
  const params = structuredClone(input), workspace = resolve(params.workspace), scopeType = params.scopeType;
  const scopeId = scopeType === "WORKSPACE" ? "workspace" : (params.scopeId?.trim() || "default"), cacheId = scopeId.replace(/[^a-zA-Z0-9._-]/g, "_");
  const review = params.review;
  if (review && (params.request || review.selection.externalShare !== Boolean(reserve) || review.selection.scopeType !== scopeType ||
      review.selection.scopeId !== scopeId || params.nowTs !== review.binder.generatedTs || review.outFile !== params.outFile)) throw new CaseChanged();
  const actor = options.beforePublish; actor?.(); signingEnabled();
  const originalBundle = captureOrgPairsAuthority(workspace), originalLog = captureWorkspaceLogAuthority(workspace);
  const policies = captureAuditBinderPolicies(workspace, true), original = inCheckPass(() => { originalBundle(); originalLog.assertCurrent(); policies.assertCurrent(); });
  const outFile = resolve(workspace, params.outFile), cachePath = binderCachePath(workspace, scopeType, cacheId);
  if (new Set([outFile, `${outFile}.sha256`, cachePath, `${cachePath}.sig`]).size !== 4) throw new Error("audit archive and cache destinations must differ");
  const checkPath = options.studioExport ? captureStudioDestination(workspace, scopeType, scopeId, outFile) : undefined;
  const archive = [outFile, `${outFile}.sha256`];
  const cacheFiles = [cachePath, `${cachePath}.sig`];
  const historical = review?.selection.fromTs !== undefined;
  const targets = captureOrgFiles(params.request || historical ? archive : [...archive, ...cacheFiles], options.studioExport ? workspace : undefined);
  if ((options.studioExport || reserve) && targets.members.some(row => archive.includes(row.path) && row.bytes !== null))
    throw new AuditSelectionError("That export or its receipt already exists. Choose a new file name.", 409);
  const archiveMode = observedFileMode(0o600);
  const collection = prepareAuditBinderCollection({ workspace, scope: { type: scopeType, id: scopeId }, policy: policies.policy, map: policies.map,
    nowTs: params.nowTs, fromTs:review?.selection.fromTs, throughTs:review?.selection.throughTs, request: params.request ?? null, trust: params.trust }, original, true);
  const destinations = Object.freeze(targets.members.map(row => row.path)), aliases = captureAuditOutputAliases(destinations, [...policies.inputPaths, ...collection.inputPaths, ...(params.request ? cacheFiles : [])]);
  const stableActor = inCheckPass(() => { signingEnabled(); actor?.(); signingEnabled(); options.assertInputsCurrent?.(); signingEnabled(); options.assertOutputsSafe?.(destinations); signingEnabled(); aliases(); checkPath?.(); });
  let assertPapers = () => {};
  const publicationInputs = inCheckPass(() => { stableActor(); original(); collection.assertCurrent(); assertPapers(); });
  const inputs = inCheckPass(() => { signingEnabled(); options.assertPreparationInputsCurrent?.(); signingEnabled(); publicationInputs(); assertOrgPairsCurrent(targets); });
  inputs();
  let phase = "collection", published: readonly string[] = [], result: AuditBinderCreateResult | undefined;
  const logs: string[] = []; let tmp: string | undefined, failed = false, failure: unknown;
  let artifactCurrent: (() => void) | undefined, logCurrent: (() => void) | undefined;
  try {
    const source = await collection.collect(), proofs = collection.proofs!;
    const { collected, scopeId: publicId } = publicCaseScope({ collected: source, scopeId, policy: policies.policy });
    const proofFiles = benchProofFileBytes(proofs), full = { ...collected.binder, ...(options.terminal ? {terminal:"Made in the terminal of this computer" as const} : {}), proofBindings: { ...collected.binder.proofBindings,
      transparencyRootSha256: proofFiles.transparencyRootSha256, merkleRootSha256: proofFiles.merkleRootSha256,
      includedEventProofIds: proofFiles.proofIds, calculationManifestSha256: sha256Hex(canonicalize(collected.calculationManifest)) } };
    const publicKeyPem = review ? describePolicySigner(workspace,"BUNDLE").publicKeyPem : "";
    const reviewed = review && matchReviewed(workspace,review,{collected:source,publicKeyPem,scopeId,policy:policies.policy,map:policies.map,proofs});
    const binder = reviewed ? reviewed.binder : collection.disclosure ? restrictBinder(full, collection.disclosure, proofFileDigest(proofFiles.files)) : full;
    const piiScan = scanBinderForPii(binder);
    if (piiScan.status !== "PASS") {
      phase = "pii-refusal-log";
      const refused = await appendTransparencyEntryAttemptAsync({ workspace, type: "AUDIT_BINDER_VERIFICATION_FAILED", agentId: scopeType === "AGENT" ? scopeId : "workspace",
        artifact: { kind: "policy", sha256: sha256Hex(canonicalize(piiScan)), id: binder.binderId } }, { beforeCommit: inputs, beforeMember() { stableActor(); original(); assertOrgPairsCurrent(targets); } });
      logs.push(refused.entry.hash); throw new BinderPrivateText(piiScan);
    }
    if (review && reviewed) {
      const index = reviewed.binder.caseFile!;
      assertPapers = () => {
        const papers = casePapers(workspace,review.selection,index.preparedBy,collected,index.fromTs,index.throughTs,policies.policy.auditPolicy.privacy);
        if (papers.some((p,i) => sha256Hex(canonicalize(p)+"\n") !== index.papers[i]?.sha256)) throw new CaseChanged();
      };
    }
    phase = "binder-signature";
    const signed = await prepareBinderSignatureAsync(workspace, binder, inputs);
    if (review && publicKeyPem !== signed.publicKeyPem) throw new CaseChanged();
    const beforeCache = inCheckPass(() => { inputs(); signed.assertCurrent(); });
    phase = "cache-signature";
    const cache = binder.v === 2 || historical ? null : await prepareBinderCacheAsync({ workspace, scopeType, scopeId: cacheId, binder }, { beforePublish: original, assertInputsCurrent: beforeCache }, targets);
    const beforeFiles = inCheckPass(() => { publicationInputs(); signed.assertCurrent(); cache?.assertCurrent(); });
    phase = "private-staging"; tmp = mkdtempSync(join(tmpdir(), "amc-audit-binder-"));
    if (reviewed) stageMembers(join(tmp,"members","amc-audit"),[...reviewed.files,{path:"binder.sig",bytes:Buffer.from(canonicalize(signed.signature)+"\n")}]);
    else writeAuditBinderStaging({ root: join(tmp, "members", "amc-audit"), binder, signature: signed.signature, publicKeyPem: signed.publicKeyPem,
      piiScan, policy: policies.policy, map: policies.map, scopeId: publicId, collected, proofs });
    const stagedArchive = join(tmp, "archive.amcaudit");
    createStagedAuditTar(join(tmp, "members"), stagedArchive,Boolean(reviewed));
    const bytes = readFileSync(stagedArchive), sha256 = sha256Hex(bytes);
    const writes = [{ path: outFile, bytes, mode: archiveMode }, { path: `${outFile}.sha256`, bytes: Buffer.from(`${sha256}\n`), mode: archiveMode }, ...(cache?.writes ?? [])];
    if (reserve) {
      phase = "approval-consumption";
      const prepared = inCheckPass(() => { beforeCache(); cache?.assertCurrent(); });
      // The approval chain briefly has a body without its new sidecar during
      // consumption. Compare papers on both complete sides of that write.
      prepared();
      const completePapers = assertPapers;
      assertPapers = () => {};
      try { await reserve(prepared); } finally { assertPapers = completePapers; }
      prepared();
      // The report is the final member. An orphan checksum alone cannot disclose its contents.
      writes.push(writes.shift()!);
    }
    phase = "files"; const files = publishAuditFiles(workspace, writes, targets, beforeFiles, inputs); published = files.publishedPaths;
    const assertPublished = files.assertCurrent;
    // The report is now an immutable observation. Later valid evidence/log progress is not a reason to rebase it.
    const intrinsicArtifact = inCheckPass(() => { signingEnabled(); aliases(); checkPath?.(); original(); signed.assertCurrent(); cache?.assertCurrent(); assertPublished(); });
    const continuePublication = inCheckPass(() => { stableActor(); intrinsicArtifact(); });
    phase = "created-log";
    const created = await appendTransparencyEntryAttemptAsync({ workspace, type: "AUDIT_BINDER_CREATED", agentId: scopeType === "AGENT" ? scopeId : "workspace",
      artifact: { kind: "policy", sha256: signed.signature.digestSha256, id: binder.binderId } }, { beforeCommit: continuePublication, beforeMember: continuePublication }); logs.push(created.entry.hash);
    phase = "exported-log";
    const exported = await appendTransparencyEntryAttemptAsync({ workspace, type: "AUDIT_BINDER_EXPORTED", agentId: scopeType === "AGENT" ? scopeId : "workspace",
      artifact: { kind: "amcaudit", sha256, id: binder.binderId } }, { beforeCommit() { continuePublication(); created.assertCurrent(); }, beforeMember: continuePublication }); logs.push(exported.entry.hash);
    continuePublication(); exported.assertCurrent();
    artifactCurrent = intrinsicArtifact; logCurrent = () => { intrinsicArtifact(); exported.assertCurrent(); };
    result = { outFile, sha256, checkCode:caseCode(Buffer.from(sha256,"hex")), binder, signature: signed.signature, piiScan, transparencyCreatedHash: created.entry.hash,
      transparencyExportedHash: exported.entry.hash, cachePath: cache ? cachePath : null, cacheSigPath: cache ? `${cachePath}.sig` : null };
  } catch (cause) { failed = true; failure = cause; if (cause instanceof AuditBinderPublicationError) published = cause.publishedPaths; }
  if (tmp !== undefined) try { cleanupDir(tmp); } catch (cause) { failed = true; failure = failure === undefined ? cause : new AggregateError([failure, cause], "audit publication and private cleanup failed"); phase = "private-cleanup"; }
  if (!failed) try { signingEnabled(); actor?.(); signingEnabled(); options.assertInputsCurrent?.(); signingEnabled(); options.assertOutputsSafe?.(destinations); signingEnabled(); artifactCurrent!(); logCurrent!(); }
  catch (cause) { failed = true; failure = cause; phase = "post-cleanup-continuation"; }
  if (failed && published.length === 0 && logs.length === 0 && (failure instanceof AuditSelectionError || failure instanceof KeyProviderError || failure instanceof KeyRevokedError)) throw failure;
  if (failed) throw new AuditBinderPublicationError(phase, published, Object.freeze([...logs]), failure, failure instanceof AuditBinderPublicationError ? failure.attemptedPath : null);
  return Object.freeze({ get result() { return structuredClone(result!); }, assertArtifactCurrent: artifactCurrent!, assertLogCurrent: logCurrent! });
}

export async function createAuditBinderArtifactAttempt(input: Parameters<typeof createAuditBinderArtifactOwned>[0], options: AuditPublicationOptions = {}): Promise<AuditBinderArtifactAttempt> {
  try { return await createAuditBinderArtifactOwned(input, options); }
  catch (cause) { if (cause instanceof AuditSelectionError || cause instanceof AuditBinderPublicationError || cause instanceof KeyProviderError || cause instanceof KeyRevokedError) throw cause;
    throw new AuditBinderPublicationError("prepare", [], [], cause); }
}

/** Compatibility DTO: the real attempt path retains all native/error ordering and returns the existing observation. */
export async function createAuditBinderArtifact(input: Parameters<typeof createAuditBinderArtifactOwned>[0], options: AuditPublicationOptions = {}): Promise<AuditBinderCreateResult & { binder: AuditBinderJson; cachePath: string; cacheSigPath: string }> {
  const result = (await createAuditBinderArtifactAttempt(input, options)).result;
  if (result.binder.v !== 1 || !result.cachePath || !result.cacheSigPath) throw new Error("Expected a full audit report");
  return { ...result, binder: result.binder, cachePath: result.cachePath, cacheSigPath: result.cacheSigPath };
}
