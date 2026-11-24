import { basename, relative, sep } from "node:path";
import YAML from "yaml";
import { discoverConfigFile } from "../config/amcConfigLoader.js";
import { amcDeclarativeConfigSchema } from "../config/amcConfigSchema.js";
import { verifyRawConfigSignature } from "../config/configSignaturePair.js";
import { agentRunFiles, readRunReportBytes } from "../diagnostic/runReportResolution.js";
import { sealedRunReportVerifies } from "../diagnostic/reportSeal.js";
import { assertKeysetComplete, boundProviderKey, keysetAnchoring } from "../keys/keyset.js";
import { CONFIG_REL } from "../keys/keysConfig.js";
import { getSigningPublicKeyPem } from "../keys/signingKeys.js";
import type { Ledger } from "../ledger/ledger.js";
import { managedFloorReport } from "../managed/managedReport.js";
import { opsPolicySchema } from "../ops/policy.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import { amcVersion } from "../version.js";
import type { ValidationCollection, ValidationInput, ValidationReference } from "./validationControlEvidence.js";
import { openValidationLedgerSnapshot } from "./validationSessionStore.js";

const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_SIDECAR_BYTES = 64 * 1024;
const MAX_DIAGNOSTIC_FILES = 256;
const MAX_DIAGNOSTIC_BYTES = 64 * 1024 * 1024;
const OPS_REL = ".amc/ops-policy.yaml";
const DIAGNOSTIC = "diagnostic";
const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:/@+-]{0,255}$/;

function record(kind: string, id: string, digestSha256: string, facts: ValidationReference["facts"],
  outcome: ValidationReference["outcome"] = "support", ts: number | null = null) {
  return { reference: { kind, id, digestSha256, ts, outcome, facts } };
}

function parseRecord(bytes: Buffer): Record<string, unknown> {
  const text = bytes.toString("utf8"), data: unknown = JSON.parse(text);
  if (data === null || typeof data !== "object" || Array.isArray(data)) throw new Error("Expected a JSON record");
  assertNoDuplicateJsonKeys(text);
  return data as Record<string, unknown>;
}

function requireLocalAuthority(workspace: string, purpose: "artifact-seal" | "config-signature"): void {
  if (keysetAnchoring(workspace).state !== "committed" || assertKeysetComplete(workspace) === null ||
    boundProviderKey(workspace, purpose) !== null) {
    throw new Error("The signing purpose is not committed to this workspace on this machine.");
  }
}

function readConfig(workspace: string, rel: string): { digest: string; config: unknown } | null {
  const bytes = readContainedOrNull(workspace, rel, MAX_CONFIG_BYTES);
  if (bytes === null) return null;
  requireLocalAuthority(workspace, "config-signature");
  const sidecar = readContainedOrNull(workspace, `${rel}.sig`, MAX_SIDECAR_BYTES);
  if (sidecar === null) throw new Error("Configuration signature is missing");
  const digest = sha256Hex(bytes), proof = parseRecord(sidecar);
  const claimed = rel === CONFIG_REL ? proof.configSha256 : proof.digestSha256 ?? proof.configSha256;
  if (claimed !== digest || typeof proof.signature !== "string" || !verifyRawConfigSignature(workspace, digest, proof.signature)) {
    throw new Error("Configuration signature does not verify");
  }
  const config: unknown = YAML.parse(bytes.toString("utf8"));
  if (config === null || typeof config !== "object" || Array.isArray(config)) throw new Error("Expected a YAML record");
  return { digest, config };
}

function addModel(input: ValidationInput, result: ValidationCollection, id: string, signed: NonNullable<ReturnType<typeof readConfig>>): void {
  const parsed = amcDeclarativeConfigSchema.safeParse(signed.config);
  if (!parsed.success) return;
  const agents = parsed.data.agents.filter(agent => agent.id === input.agentId);
  if (agents.length !== 1 || !agents[0]?.provider) return;
  const providers = parsed.data.providers?.filter(provider => provider.id === agents[0]?.provider);
  const provider = providers?.length === 1 ? providers[0] : undefined;
  if (!provider?.model || !MODEL_ID.test(provider.id) || !MODEL_ID.test(provider.model)) return;
  result.verified.push(record("model-inventory", id, signed.digest, { provider: provider.id, model: provider.model, description: "Declared evaluation route" }));
}

function addConfig(input: ValidationInput, result: ValidationCollection): void {
  let workspaceConfig: ReturnType<typeof readConfig> = null;
  try {
    workspaceConfig = readConfig(input.workspace, CONFIG_REL);
    if (workspaceConfig !== null) result.verified.push(record("signed-config", CONFIG_REL, workspaceConfig.digest, { description: "Signed workspace configuration" }));
  } catch {
    result.unverifiable.push({ kind: "signed-config", id: CONFIG_REL, reason: "The bounded configuration read or signature check failed." });
  }
  const declared = discoverConfigFile(input.workspace);
  if (declared === null) return;
  const rel = relative(input.workspace, declared).split(sep).join("/");
  try {
    const signed = rel === CONFIG_REL ? workspaceConfig : readConfig(input.workspace, rel);
    if (signed !== null) addModel(input, result, rel, signed);
  } catch {
    result.unverifiable.push({ kind: "model-inventory", id: rel, reason: "The evaluation configuration or its signature could not be verified." });
  }
}

function addFloor(result: ValidationCollection): void {
  const report = managedFloorReport();
  if (report.state === "refused") {
    result.unverifiable.push({ kind: "floor", id: "organisation-floor", reason: "The organisation floor did not verify under its installed key pin." });
  } else if (report.policy !== null) {
    const { policyId, sha256, sequence, issuedAt, expiresAt } = report.policy;
    result.verified.push(record("floor", policyId, sha256, { sequence, issuedAt, expiresAt }));
  }
}

function addRetention(input: ValidationInput, result: ValidationCollection): void {
  try {
    const body = readContainedOrNull(input.workspace, OPS_REL, MAX_CONFIG_BYTES);
    if (body === null) return;
    requireLocalAuthority(input.workspace, "config-signature");
    const sidecar = readContainedOrNull(input.workspace, `${OPS_REL}.sig`, MAX_SIDECAR_BYTES);
    if (sidecar === null || !verifyAuditorSignatureBytes(input.workspace, "OPS_POLICY", body, sidecar, { workspacePurposeOnly: true }).valid) {
      throw new Error("Retention signature does not verify");
    }
    const policy = opsPolicySchema.parse(YAML.parse(body.toString("utf8")) as unknown), digest = sha256Hex(body);
    const { pruneGuardEventsAfterDays, ...retention } = policy.opsPolicy.retention;
    result.verified.push(record("retention", OPS_REL, digest, { ...retention, pruneGuardEventsAfterDays: pruneGuardEventsAfterDays ?? null,
      rotateLogsDays: policy.opsPolicy.maintenance.rotateLogsDays, regimeComparison: "not evidenced" }));
  } catch {
    result.unverifiable.push({ kind: "retention", id: OPS_REL, reason: "The bounded retention policy read or signature check failed." });
  }
}

function diagnosticReference(input: ValidationInput, ledger: Ledger, id: string, proof: Record<string, unknown>, keys: readonly string[]) {
  const { ts, status, runSealSig, reportJsonSha256, agentId, runId, trustBoundaryViolated } = proof;
  if (runId !== id || agentId !== input.agentId || typeof ts !== "number" || !Number.isSafeInteger(ts) || ts < 0 || ts > input.now
    || (status !== "VALID" && status !== "INVALID")) throw new Error("Diagnostic subject or run fields disagree");
  if (!sealedRunReportVerifies(input.workspace, proof, keys)) throw new Error("Diagnostic seal does not verify");
  const existing = ledger.getRun(id);
  if (typeof reportJsonSha256 !== "string" || existing === null || existing.report_json_sha256 !== reportJsonSha256
    || existing.run_seal_sig !== runSealSig || existing.status !== status) throw new Error("Diagnostic has no matching local run record");
  if (ts < input.since) return null;
  const outcome = trustBoundaryViolated === true ? "violation" : status === "VALID" && trustBoundaryViolated === false ? "support" : "context";
  return record(DIAGNOSTIC, id, reportJsonSha256, { status, trustBoundaryViolated: typeof trustBoundaryViolated === "boolean" ? trustBoundaryViolated : null }, outcome, ts);
}

function readDiagnostics(input: ValidationInput, result: ValidationCollection, files: readonly string[], ledger: Ledger, keys: readonly string[]): void {
  let readBytes = 0;
  for (const file of files) {
    const filenameId = basename(file, ".json"), id = RUN_ID.test(filenameId) ? filenameId : `sha256:${sha256Hex(filenameId)}`;
    try {
      const bytes = readRunReportBytes(input.workspace, file);
      readBytes += bytes.length;
      if (readBytes > MAX_DIAGNOSTIC_BYTES) {
        result.unverifiable.push({ kind: DIAGNOSTIC, id: "run-directory", reason: "The diagnostic read limit was reached." });
        return;
      }
      const reference = diagnosticReference(input, ledger, id, parseRecord(bytes), keys);
      if (reference !== null) result.verified.push(reference);
    } catch {
      result.unverifiable.push({ kind: DIAGNOSTIC, id, reason: "The contained report, subject, seal or local run record did not verify." });
    }
  }
}

function addDiagnostics(input: ValidationInput, result: ValidationCollection): void {
  try {
    const files = agentRunFiles(input.workspace, input.agentId);
    if (files.length === 0) return;
    if (files.length > MAX_DIAGNOSTIC_FILES) {
      result.unverifiable.push({ kind: DIAGNOSTIC, id: "run-directory", reason: "The diagnostic file count exceeds the safe scan limit." });
      return;
    }
    requireLocalAuthority(input.workspace, "artifact-seal");
    const keys = [getSigningPublicKeyPem(input.workspace, "artifact-seal")];
    const read = openValidationLedgerSnapshot(input.workspace, ledger => readDiagnostics(input, result, files, ledger, keys));
    if (read === null) throw new Error("No local diagnostic ledger");
  } catch {
    result.unverifiable.push({ kind: DIAGNOSTIC, id: "run-directory", reason: "The diagnostic directory or local evidence ledger could not be safely read." });
  }
}

/** Re-read signed configuration and diagnostic artifacts without creating or repairing workspace state. */
export function collectValidationArtifacts(input: ValidationInput): ValidationCollection {
  const result: ValidationCollection = { verified: [], unverifiable: [] };
  if (amcVersion !== "unknown") result.verified.push(record("installed-version", "amc", sha256Hex(amcVersion), { version: amcVersion }, "context"));
  addConfig(input, result);
  addFloor(result);
  addRetention(input, result);
  addDiagnostics(input, result);
  return result;
}
