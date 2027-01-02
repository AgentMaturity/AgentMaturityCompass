import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { pathExists, writeFileAtomic } from "../utils/fs.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { signDigestWithPolicy } from "../crypto/signing/signer.js";
import { sha256Hex } from "../utils/hash.js";
import { verifyAuditorSignatureBytes } from "../org/orgSignatureBytes.js";
import { prepareFileSignatureWithAuditor } from "../org/orgSigner.js";
import { complianceMapsSchema, type ComplianceMapsFileInput } from "./mappingSchema.js";
import { defaultComplianceMapsFile } from "./builtInMappings.js";

export const complianceMapsPath = (workspace: string): string => join(workspace, ".amc", "compliance-maps.yaml");
interface FileState { bytes: Buffer; mode: number }
function read(path: string): FileState | null {
  try { return { bytes: readFileSync(path), mode: statSync(path).mode & 0o777 }; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
export function readComplianceMapsPair(path: string): { body: FileState | null; sidecar: FileState | null } {
  return { body: read(path), sidecar: read(`${path}.sig`) };
}
export function verifyComplianceMapsBytes(workspace: string, path: string, body: Buffer | null, sidecar: Buffer | null): {
  valid: boolean; signatureExists: boolean; reason: string | null; path: string; sigPath: string;
} {
  const sigPath = `${path}.sig`;
  if (body === null) return { valid: false, signatureExists: false, reason: "compliance maps missing", path, sigPath };
  if (sidecar === null) return { valid: false, signatureExists: false, reason: "compliance maps signature missing", path, sigPath };
  return { ...verifyAuditorSignatureBytes(workspace, "COMPLIANCE_MAPS", body, sidecar), signatureExists: true, path, sigPath };
}
export function verifyComplianceMapsSignature(workspace: string, explicitPath?: string): ReturnType<typeof verifyComplianceMapsBytes> {
  const path = explicitPath ? resolve(workspace, explicitPath) : complianceMapsPath(workspace);
  try { const pair = readComplianceMapsPair(path); return verifyComplianceMapsBytes(workspace, path, pair.body?.bytes ?? null, pair.sidecar?.bytes ?? null); }
  catch { return { valid: false, signatureExists: pathExists(`${path}.sig`), reason: "invalid compliance maps signature", path, sigPath: `${path}.sig` }; }
}
/** What the owner does about maps that AMC does not trust. */
export const complianceMapsNextStep = (reason: string | null): string => reason === "compliance maps missing"
  ? "`amc compliance init --merge` then `amc compliance verify`"
  : "read `.amc/compliance-maps.yaml`, sign it as it stands with `amc fix-signatures`, then `amc compliance verify`";
const equal = (a: FileState | null, b: FileState | null) => a === null ? b === null : b !== null && a.mode === b.mode && a.bytes.equals(b.bytes);
export interface ComplianceMapsPublicationOptions { beforePublish?: () => void }
export class ComplianceMapsPublicationError extends Error {
  readonly code = "COMPLIANCE_MAPS_PARTIAL";
  constructor(readonly publishedPaths: readonly string[], cause: unknown) {
    super("compliance maps publication is incomplete; inspect the published pair before retrying", { cause }); this.name = "ComplianceMapsPublicationError";
  }
}
/** The file as its owner wrote it, comments included. A text that holds no maps is refused. */
function writtenBytes(body: FileState | null): Buffer {
  if (body === null) throw new Error("compliance maps missing");
  try { complianceMapsSchema.parse(YAML.parse(body.bytes.toString("utf8")) as unknown); }
  catch (cause) { throw new Error(".amc/compliance-maps.yaml does not hold compliance maps that AMC can read, so it was not signed. Correct it and try again.", { cause }); }
  return body.bytes;
}
function prepare(workspace: string, file: ComplianceMapsFileInput | "as-written" | undefined, options: ComplianceMapsPublicationOptions) {
  const beforePublish = options.beforePublish; beforePublish?.();
  const path = complianceMapsPath(workspace), previous = readComplianceMapsPair(path);
  // Parse/copy and serialize once, before the first await. Preserve existing YAML bytes/defaults.
  const asWritten = file === "as-written";
  const bytes = asWritten ? writtenBytes(previous.body) : Buffer.from(YAML.stringify(complianceMapsSchema.parse(file ?? defaultComplianceMapsFile())));
  return { workspace, path, previous, bytes, beforePublish, asWritten };
}
function publish(plan: ReturnType<typeof prepare>, signatureBytes: string, assertCurrent: () => void) {
  return withControlFileLock({ root: join(plan.workspace, ".amc"), name: "compliance-maps-pair", operation: () => {
    plan.beforePublish?.(); assertCurrent();
    const current = readComplianceMapsPair(plan.path);
    if (!equal(current.body, plan.previous.body) || !equal(current.sidecar, plan.previous.sidecar)) throw new Error("compliance maps pair changed while signing; retry");
    const published: string[] = [];
    try {
      if (!plan.asWritten) { writeFileAtomic(plan.path, plan.bytes, 0o644); published.push(".amc/compliance-maps.yaml"); }
      writeFileAtomic(`${plan.path}.sig`, signatureBytes, 0o644); published.push(".amc/compliance-maps.yaml.sig");
    } catch (error) { if (published.length > 0) throw new ComplianceMapsPublicationError(Object.freeze([...published]), error); throw error; }
    return { path: plan.path, sigPath: `${plan.path}.sig` };
  } });
}
/** Existing synchronous SDK compatibility; signature refusal occurs before either member is replaced. */
export function publishComplianceMaps(workspace: string, file?: ComplianceMapsFileInput | "as-written"): { path: string; sigPath: string } {
  const plan = prepare(workspace, file, {}), signed = signDigestWithPolicy({ workspace, kind: "COMPLIANCE_MAPS", digestHex: sha256Hex(plan.bytes) });
  const signatureBytes = JSON.stringify({ digestSha256: signed.digestSha256, signature: signed.signature, signedTs: signed.signedTs,
    signer: "auditor", envelope: signed.envelope }, null, 2);
  return publish(plan, signatureBytes, () => {});
}
export async function prepareComplianceMapsPair(workspace: string, file?: ComplianceMapsFileInput | "as-written", options: ComplianceMapsPublicationOptions = {}): Promise<{
  assertCurrent(): void; publish(): { path: string; sigPath: string };
}> {
  const plan = prepare(workspace, file, options);
  const beforeSign = () => {
    plan.beforePublish?.();
    const current = readComplianceMapsPair(plan.path);
    if (!equal(current.body, plan.previous.body) || !equal(current.sidecar, plan.previous.sidecar))
      throw new Error("compliance maps pair changed while signing; retry");
  };
  const prepared = await prepareFileSignatureWithAuditor(workspace, plan.path, plan.bytes, "COMPLIANCE_MAPS", beforeSign);
  return { assertCurrent: prepared.assertCurrent, publish: () => publish(plan, prepared.signatureBytes, prepared.assertCurrent) };
}
export async function publishComplianceMapsAsync(workspace: string, file?: ComplianceMapsFileInput, options: ComplianceMapsPublicationOptions = {}): Promise<{ path: string; sigPath: string }> {
  return (await prepareComplianceMapsPair(workspace, file, options)).publish();
}
