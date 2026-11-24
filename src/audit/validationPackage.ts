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
import { evaluateValidationControl, validationControlEvidence, type ValidationInput } from "../compliance/validationControlEvidence.js";
import { collectValidationEvidence } from "../compliance/validationEvidenceInputs.js";
import { assertAuditCliOwnerMode } from "./auditCli.js";
import { binderSignatureSchema } from "./binderSchema.js";
import { renderValidationBinder } from "./validationBinder.js";

const NOTICE = "AMC records evidence for review. The organisation decides which requirements apply and evaluates whether its system meets them.";
const MAX_BYTES = 32 * 1024 * 1024;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.number().int().min(0).max(8.64e15);
const bodySchema = z.strictObject({
  schemaVersion: z.literal("amc.validation-evidence.v1"),
  type: z.enum(validationTypes),
  agentId: safeIdSchema,
  workspaceSignerId: digest,
  since: time,
  generatedAt: time,
  notice: z.literal(NOTICE),
  controls: z.array(validationControlEvidence).min(1),
  context: validationControlEvidence.shape.references,
  unverifiable: validationControlEvidence.shape.unverifiable,
  binderSha256: digest
});
const packageSchema = z.strictObject({
  body: bodySchema, digestSha256: digest, publicKeyPem: z.string().min(1).max(1024),
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/)
});

interface BuildInput extends ValidationInput {
  type: ValidationType;
  out?: string;
  notApplicable?: { controlId: string; reason: string; sessionTokenFile: string };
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

export async function buildValidationPackage(options: BuildInput) {
  const input = { ...options, workspace: realpathSync(options.workspace) };
  assertAuditCliOwnerMode(input.workspace, "audit binder validation build");
  safeIdSchema.parse(input.agentId);
  if (normalizeAgentId(input.agentId) !== input.agentId || !agentExists(input.workspace, input.agentId)) throw new Error("Agent not found in this workspace.");
  if (time.parse(input.since) > time.parse(input.now)) throw new Error("The evidence window starts after the build time.");
  z.enum(validationTypes).parse(input.type);
  const names = outputNames(input);
  const decision = applicabilityFor(input);
  const evidence = collectValidationEvidence(input);
  const controls = getValidationCatalogue(input.type).map(spec => evaluateValidationControl(spec, input.agentId, evidence, decision));
  const context = evidence.verified.filter(row => row.reference.outcome === "context").map(row => row.reference);
  const base = { type: input.type, agentId: input.agentId, generatedAt: input.now, since: input.since, notice: NOTICE,
    controls, context, unverifiable: evidence.unverifiable };
  const html = renderValidationBinder(base);
  const body = { ...base, schemaVersion: "amc.validation-evidence.v1" as const, binderSha256: sha256Hex(html) };
  // Workspace authority is tied to the signer selected before signing, not to an id claimed by the evidence.
  const signer = describePolicySigner(input.workspace, "BUNDLE");
  const key = canonicalSigningKey(signer.publicKeyPem);
  if (!key) throw new Error("The workspace auditor key is unavailable.");
  const checkedBody = bodySchema.parse({ ...body, workspaceSignerId: sha256Hex(key.pem) });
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
  if (binder && sha256Hex(binder) !== body.binderSha256) return fail("The binder digest does not match the package.");
  return { ok: true as const, digestSha256, signerId: body.workspaceSignerId, binderChecked: binder !== undefined };
}
