import { realpathSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";
import { z } from "zod";
import { describePolicySigner } from "../crypto/signing/signer.js";
import { agentExists, normalizeAgentId } from "../fleet/paths.js";
import { sessionPrincipal } from "../governor/boundRecords.js";
import { canonicalSigningKey } from "../keys/algorithmPolicy.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { prepareFileSignatureWithAuditor } from "../org/orgSigner.js";
import { checkDigestSignature, envelopePublicKey, type TrustContext } from "../trust/index.js";
import { containedExists, ensureContainedDir, readContained, removeContained, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { containedPath, safeIdSchema } from "../utils/pathSafety.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { getValidationCatalogue, validationTypes, type ValidationType } from "../compliance/validationCatalogues.js";
import { consistentValidationControl, evaluateValidationControl, validationControlEvidence, type ValidationInput } from "../compliance/validationControlEvidence.js";
import { collectValidationEvidence } from "../compliance/validationEvidenceInputs.js";
import { captureValidationEvidenceKeys, validationEvidenceKeySchema, validationKeyAnchorAttribution } from "../compliance/validationEvidenceKeys.js";
import { checkInstalledRelease, installationObservations, installationRecordSchema, type InstallationRecord } from "../compliance/validationInstallation.js";
import { buildProviderSection, providerObservations, providerSectionSchema } from "../compliance/validationProviders.js";
import type { ValidationEvidenceAuthority } from "../compliance/validationEvidenceKeys.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { assertAuditCliOwnerMode } from "./auditCli.js";
import { binderSignatureSchema } from "./binderSchema.js";
import { renderValidationBinder } from "./validationBinder.js";

const NOTICE = "AMC records evidence for review. The organisation decides which requirements apply and evaluates whether its system meets them.";
const MAX_BYTES = 32 * 1024 * 1024;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.number().int().min(0).max(8.64e15);
const contentSchema = z.strictObject({
  schemaVersion: z.literal("amc.validation-evidence.v2"),
  type: z.enum(validationTypes),
  agentId: safeIdSchema,
  workspaceId: safeIdSchema,
  workspaceSignerId: digest,
  issuance: z.literal("self-issued"),
  since: time,
  generatedAt: time,
  notice: z.literal(NOTICE),
  controls: z.array(validationControlEvidence).min(1),
  context: validationControlEvidence.shape.references,
  unverifiable: validationControlEvidence.shape.unverifiable,
  evidenceKeys: z.array(validationEvidenceKeySchema).length(3),
  // HP-41, optional so earlier v2 packages still verify; the content digest and signature cover them when present.
  installation: installationRecordSchema.optional(),
  providers: providerSectionSchema.optional()
});
const bodySchema = contentSchema.extend({
  packageDigestSha256: digest,
  binderSha256: digest
});
const packageSchema = z.strictObject({
  body: bodySchema, digestSha256: digest, publicKeyPem: z.string().min(1).max(1024),
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/)
});

interface BuildInput extends ValidationInput {
  type: ValidationType;
  out?: string;
  trust?: TrustContext;
  notApplicable?: { controlId: string; reason: string; sessionTokenFile: string };
  /** HP-41: the signed .amcrelease this host was installed from, checked against the installed package (IQ only). */
  release?: { file: string; trust: TrustContext; pubkey?: string };
}

function applicabilityFor(input: BuildInput) {
  if (!input.notApplicable) return undefined;
  if (!interactiveOperator({ workspace: input.workspace }).ok) {
    throw new Error("Recording a control as not applicable requires an interactive operator in owner mode.");
  }
  const { controlId, reason, sessionTokenFile } = input.notApplicable;
  if (!getValidationCatalogue(input.type).some(spec => spec.mapping.id === controlId)) {
    throw new Error("The named control is not in this package. Copy the control ID from a built package.");
  }
  const { userId, username, roles } = sessionPrincipal(input.workspace, sessionTokenFile);
  if (roles.includes("AGENT") || !roles.some(role => role === "OWNER" || role === "AUDITOR")) {
    throw new Error("Recording this decision requires an active owner or auditor login.");
  }
  return validationControlEvidence.shape.applicability.parse({ controlId, reason, userId, username, recordedAt: input.now })!;
}

function outputNames(input: BuildInput) {
  const out = input.out ?? `evidence-${input.type}-${input.agentId}-${input.now}.json`;
  const path = containedPath(input.workspace, "the workspace", out);
  const file = relative(input.workspace, path);
  if (!file.endsWith(".json") || file.split("/").some(part => !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,254}$/.test(part))) {
    throw new Error("Use a .json output path inside the workspace, with plain directory and file names.");
  }
  return { file, binder: file.slice(0, -5) + ".html" };
}

function publish(workspace: string, names: ReturnType<typeof outputNames>, json: string, html: string, assertCurrent: () => void) {
  if (Buffer.byteLength(json) > MAX_BYTES || Buffer.byteLength(html) > MAX_BYTES) {
    throw new Error("Evidence package exceeds 32 MiB. Use --since to select a smaller window.");
  }
  const root = ensureContainedDir(workspace, ".amc/audit");
  withControlFileLock({ root, name: "validation-package", operation: () => {
    if (containedExists(workspace, names.file) || containedExists(workspace, names.binder)) {
      throw new Error("The package or binder file already exists. Choose a new --out path.");
    }
    assertCurrent();
    writeContained(workspace, names.binder, html, 0o600);
    try {
      assertCurrent();
      writeContained(workspace, names.file, json, 0o600);
    } catch (error) {
      removeContained(workspace, names.binder);
      throw error;
    }
  } });
}

interface Sections { installation?: InstallationRecord; providerRecords: boolean }

async function collectContents(input: ValidationInput & { type: ValidationType; validationAuthority: ValidationEvidenceAuthority },
  decision: ReturnType<typeof applicabilityFor>, sections: Sections) {
  const evidence = await collectValidationEvidence(input);
  const providers = sections.providerRecords ? buildProviderSection(input.workspace, input.validationAuthority, evidence, input.now) : undefined;
  const derived = [installationObservations(sections.installation), providerObservations(providers)];
  const scored = { ...evidence, verified: [...evidence.verified, ...derived.flatMap(item => item.verified)],
    unverifiable: [...evidence.unverifiable, ...derived.flatMap(item => item.unverifiable)] };
  return {
    controls: getValidationCatalogue(input.type, sections.providerRecords).map(spec => evaluateValidationControl(spec, input.agentId, scored, decision)),
    context: evidence.verified.filter(row => row.reference.outcome === "context")
      .map(row => ({ ...row.reference, verification: "verified" as const })),
    unverifiable: evidence.unverifiable,
    ...(sections.installation === undefined ? {} : { installation: sections.installation }),
    ...(providers === undefined ? {} : { providers })
  };
}

export async function buildValidationPackage(options: BuildInput) {
  const input = { ...options, workspace: realpathSync(options.workspace) };
  assertAuditCliOwnerMode(input.workspace, "audit binder validation build");
  safeIdSchema.parse(input.agentId);
  if (normalizeAgentId(input.agentId) !== input.agentId || !agentExists(input.workspace, input.agentId)) throw new Error("Agent not found in this workspace.");
  if (time.parse(input.since) > time.parse(input.now)) throw new Error("The evidence window starts after the build time.");
  z.enum(validationTypes).parse(input.type);
  if (input.release !== undefined && input.type !== "iq-oq-pq") throw new Error("--release applies to an iq-oq-pq package only.");
  const names = outputNames(input);
  const decision = applicabilityFor(input);
  const signer = describePolicySigner(input.workspace, "BUNDLE");
  const key = canonicalSigningKey(signer.publicKeyPem);
  const validationAuthority = captureValidationEvidenceKeys(input.workspace, input.trust);
  if (signer.mode !== "VAULT" || !key || canonicalSigningKey(validationAuthority.publicKey("artifact-seal"))?.pem !== key.pem) {
    throw new Error("A validation package requires the assessed workspace's auditor key.");
  }
  const installation = input.type === "iq-oq-pq" ? checkInstalledRelease(input.release) : undefined;
  const content = contentSchema.parse({ ...await collectContents({ ...input, validationAuthority }, decision, { installation, providerRecords: true }),
    schemaVersion: "amc.validation-evidence.v2", type: input.type, agentId: input.agentId,
    workspaceId: workspaceIdFromDirectory(input.workspace), workspaceSignerId: sha256Hex(key.pem),
    issuance: "self-issued", generatedAt: input.now, since: input.since, notice: NOTICE,
    evidenceKeys: validationAuthority.evidenceKeys.map(record => ({ ...record, anchorAttribution: validationKeyAnchorAttribution(record) })) });
  const withDigest = { ...content, packageDigestSha256: sha256Hex(canonicalize(content)) };
  const html = renderValidationBinder(withDigest);
  const checkedBody = { ...withDigest, binderSha256: sha256Hex(html) };
  const assertDecision = () => {
    assertAuditCliOwnerMode(input.workspace, "audit binder validation build");
    if (canonicalize(applicabilityFor(input) ?? null) !== canonicalize(decision ?? null)) {
      throw new Error("The identity that recorded applicability changed before publication.");
    }
  };
  const prepared = await prepareFileSignatureWithAuditor(input.workspace, names.file, Buffer.from(canonicalize(checkedBody)), "BUNDLE", assertDecision);
  const signed = binderSignatureSchema.parse(JSON.parse(prepared.signatureBytes));
  const usedKey = envelopePublicKey(signed.envelope);
  if (!usedKey || canonicalSigningKey(usedKey)?.pem !== key.pem) throw new Error("The workspace auditor key changed during the build.");
  const artifact = packageSchema.parse({ body: checkedBody, digestSha256: signed.digestSha256, publicKeyPem: key.pem, signature: signed.signature });
  publish(input.workspace, names, canonicalize(artifact), html, () => { prepared.assertCurrent(); assertDecision(); });
  return { packagePath: resolve(input.workspace, names.file), binderPath: resolve(input.workspace, names.binder), artifact };
}

export function readValidationFile(file: string): Buffer {
  const path = resolve(file);
  return readContained(realpathSync(dirname(path)), basename(path), MAX_BYTES);
}

function consistentPackage(body: z.infer<typeof bodySchema>): boolean {
  const { binderSha256, packageDigestSha256, ...content } = body;
  const specs = getValidationCatalogue(body.type, body.providers !== undefined);
  const decisions = body.controls.flatMap(control => control.applicability === null ? [] : [control.applicability]);
  const inWindow = (ref: { ts: number | null }) => ref.ts === null || (ref.ts >= body.since && ref.ts <= body.generatedAt);
  const key = body.evidenceKeys.find(record => record.purpose === "artifact-seal");
  // Earlier v2 packages did not carry labels. Render those records as originally signed.
  const attributionsAgree = body.evidenceKeys.every(record => record.anchorAttribution === undefined) ||
    body.evidenceKeys.every(record => record.anchorAttribution === validationKeyAnchorAttribution(record));
  return body.since <= body.generatedAt && body.controls.length === specs.length &&
    body.controls.every((control, index) => consistentValidationControl(specs[index]!, control) && control.references.every(inWindow)) &&
    decisions.length <= 1 && decisions.every(decision => decision.recordedAt === body.generatedAt) &&
    body.context.every(ref => ref.outcome === "context" && inWindow(ref)) &&
    new Set(body.evidenceKeys.map(record => record.purpose)).size === body.evidenceKeys.length && attributionsAgree &&
    key?.fingerprint === body.workspaceSignerId && key.refusal === null &&
    (body.installation === undefined || body.type === "iq-oq-pq") && sectionsAgree(body, specs) &&
    sha256Hex(canonicalize(content)) === packageDigestSha256 && sha256Hex(renderValidationBinder(body)) === binderSha256;
}

/** HP-41: each control that asks for an installation or provider record carries exactly what its section derives. */
function sectionsAgree(body: z.infer<typeof bodySchema>, specs: ReturnType<typeof getValidationCatalogue>): boolean {
  const derived = [["installed-release", installationObservations(body.installation)], ["provider-record", providerObservations(body.providers)]] as const;
  return body.controls.every((control, index) => {
    const kinds = new Set(specs[index]!.requirements.flatMap(requirement => requirement.kinds ?? []));
    return derived.every(([kind, expected]) => {
      const references = expected.verified.map(row => ({ ...row.reference, verification: "verified" as const }));
      const want = kinds.has(kind) ? { references, unverifiable: expected.unverifiable } : { references: [], unverifiable: [] };
      return canonicalize(control.references.filter(ref => ref.kind === kind)) === canonicalize(want.references) &&
        canonicalize(control.unverifiable.filter(ref => ref.kind === kind)) === canonicalize(want.unverifiable);
    });
  });
}

export function verifyValidationPackage(bytes: Buffer, trust: TrustContext, binder?: Buffer) {
  const fail = (reason: string) => ({ ok: false as const, reason });
  if (bytes.length > MAX_BYTES || (binder && binder.length > MAX_BYTES)) return fail("Package or binder exceeds 32 MiB.");
  let artifact: z.infer<typeof packageSchema>;
  try {
    artifact = packageSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  } catch {
    return fail("Package is not a readable evidence package.");
  }
  if (!bytes.equals(Buffer.from(canonicalize(artifact)))) return fail("Package bytes are not canonical.");
  const { body, digestSha256, publicKeyPem, signature } = artifact;
  const publicKey = canonicalSigningKey(publicKeyPem);
  if (!publicKey || publicKey.pem !== publicKeyPem || sha256Hex(publicKeyPem) !== body.workspaceSignerId
    || Buffer.from(signature, "base64").toString("base64") !== signature
    || sha256Hex(canonicalize(body)) !== digestSha256) return fail("Package digest or signing identity does not match.");
  const checked = checkDigestSignature({
    signature: "evidence package", purpose: "artifact-seal", digestHex: digestSha256, signatureB64: signature,
    candidates: [publicKeyPem], context: trust, claimedSignedAt: body.generatedAt
  });
  if (!checked.verified) return fail("Package signature does not match.");
  if (checked.admission.status !== "admitted") return fail("The signer was not admitted. Use a public key pinned independently of the package.");
  if (!consistentPackage(body)) return fail("Package evidence states, content digest or binder do not agree.");
  if (binder && sha256Hex(binder) !== body.binderSha256) return fail("The binder digest does not match the package.");
  return { ok: true as const, digestSha256, signerId: body.workspaceSignerId, binderChecked: binder !== undefined, body };
}

export async function compareValidationWorkspace(body: z.infer<typeof bodySchema>, directory: string, trust: TrustContext) {
  const workspace = realpathSync(directory);
  const validationAuthority = captureValidationEvidenceKeys(workspace, trust);
  const signer = validationAuthority.evidenceKeys.find(key => key.purpose === "artifact-seal");
  if (workspaceIdFromDirectory(workspace) !== body.workspaceId || signer?.fingerprint !== body.workspaceSignerId ||
    signer?.refusal !== null || !agentExists(workspace, body.agentId)) {
    throw new Error("The comparison workspace does not match the package's workspace, auditor key and agent.");
  }
  const decision = body.controls.find(control => control.applicability !== null)?.applicability ?? undefined;
  // The installation record describes the build host at build time: it is carried forward, not re-checked here.
  const observed = await collectContents({ workspace, agentId: body.agentId, since: body.since, now: body.generatedAt,
    type: body.type, validationAuthority }, decision, { installation: body.installation, providerRecords: body.providers !== undefined });
  const differences = body.controls.flatMap((expected, index) => {
    const actual = observed.controls[index]!;
    const fields = (["state", "references", "unmet", "unverifiable"] as const)
      .filter(field => canonicalize(expected[field]) !== canonicalize(actual[field]));
    return fields.length === 0 ? [] : [{ controlId: expected.controlId, expected: expected.state, actual: actual.state, fields }];
  });
  const providerChange = body.providers !== undefined && canonicalize(observed.providers) !== canonicalize(body.providers)
    ? [{ controlId: "provider-records", expected: "recorded", actual: "changed", fields: ["providers"] }] : [];
  const changes = [...differences, ...providerChange];
  return { matches: changes.length === 0, differences: changes, installationCarriedForward: body.installation !== undefined };
}
