import { z } from "zod";
import { dirname, relative, resolve, sep } from "node:path";
import { normalizeAgentId } from "../fleet/paths.js";
import { binderExportsScopeDir } from "./binderStore.js";
import { physicalPathWithMissingSuffix, safeIdSchema } from "../utils/pathSafety.js";
import { evidenceRequestItemSchema, exportFilename } from "./evidenceRequestSchema.js";

export class AuditSelectionError extends Error {
  constructor(message: string, readonly status: 400 | 409 = 400) {
    super(message);
    this.name = "AuditSelectionError";
  }
}

const scope = {
  scopeType: z.string().toUpperCase().pipe(z.enum(["WORKSPACE", "NODE", "AGENT"])).optional(),
  scopeId: safeIdSchema.optional()
};
const scopeSelection = z.strictObject(scope);

export function parseAuditInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AuditSelectionError("Check the audit scope, required items and field names. Use one complete value for each item.");
  return result.data;
}

export function parseScope(input: { scopeType?: string | null; scopeId?: string | null }) {
  const selected = parseAuditInput(scopeSelection, { scopeType: input.scopeType, scopeId: input.scopeId });
  const scopeType = selected.scopeType ?? "WORKSPACE";
  const id = selected.scopeId;
  if (scopeType === "WORKSPACE" ? id !== undefined && id !== "workspace" : !id || id === "workspace") {
    throw new AuditSelectionError("Use workspace for the whole workspace, or choose an agent or node and give its ID.");
  }
  if (scopeType === "AGENT") {
    try {
      if (id && normalizeAgentId(id) === id) return { scopeType, scopeId: id };
    } catch { /* All punctuation produces no agent ID. */ }
    throw new AuditSelectionError("Use the exact agent ID from the Agents page.");
  }
  return { scopeType, scopeId: id ?? "workspace" };
}

export function requireSeparateFulfillment(requestId: string | null | undefined): void {
  if (requestId !== undefined && requestId !== null) {
    throw new AuditSelectionError("Use Fulfill on an approved evidence request to export only the requested items.", 409);
  }
}

const proofId = z.string().regex(/^inc_[a-f0-9]{16}$/);
const artifactId = z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,127}$/i);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/i).toLowerCase();
const selectedItem = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("CONTROL"), controlId: safeIdSchema }),
  z.strictObject({ kind: z.literal("PROOF"), id: proofId }),
  z.strictObject({ kind: z.literal("ARTIFACT_HASH"), id: artifactId, sha256 })
]);

function parseItem(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  const parts = /^(control|proof|artifact|artifact_hash):(.+)$/i.exec(trimmed);
  if (!parts) return null;
  const kind = parts[1]!.toUpperCase(), key = parts[2]!;
  if (kind === "CONTROL") return { kind, controlId: key };
  if (kind === "PROOF") return { kind, id: key };
  const [id, hash, ...extra] = key.split("@");
  return extra.length ? null : { kind: "ARTIFACT_HASH", id, sha256: hash };
}

export const requestedItems = z.array(z.preprocess(parseItem, selectedItem.pipe(evidenceRequestItemSchema)))
  .min(1).max(40).refine(items => new Set(items.map(item => JSON.stringify(item))).size === items.length);

export const requestSelection = z.strictObject({ ...scope, expectedMapSha256: sha256.optional(), requestedItems: requestedItems.optional(), items: requestedItems.optional() })
  .refine(body => (body.requestedItems === undefined) !== (body.items === undefined));

export const fulfillmentSelection = z.strictObject({ outFile: exportFilename.optional() });
export const exportSelection = fulfillmentSelection.extend({ ...scope, externalShare: z.boolean().optional(),
  approvalRequestId: safeIdSchema.optional() }).refine(body => !body.approvalRequestId
    || (body.scopeType === undefined && body.scopeId === undefined && body.outFile === undefined && body.externalShare === undefined));
export const approvalSelection = z.strictObject({ expectedEvidenceDigestSha256: sha256.optional(), agentId: safeIdSchema.optional(), reason: z.string().trim().min(1).max(4096).optional() });
export const binderSelection = scopeSelection;

export function parseAuditBody<T>(schema: z.ZodType<T>, body: string): T {
  let value: unknown;
  try { value = body ? JSON.parse(body) : {}; }
  catch { throw new AuditSelectionError("Send a complete JSON object."); }
  return parseAuditInput(schema, value);
}

export function auditRequestId(encoded: string): string {
  try { return safeIdSchema.parse(decodeURIComponent(encoded)); }
  catch { throw new AuditSelectionError("Choose a valid evidence request ID."); }
}

export function captureStudioDestination(workspace: string, scopeType: "WORKSPACE" | "AGENT" | "NODE", scopeId: string, outFile: string) {
  const root = physicalPathWithMissingSuffix(workspace);
  const names = [outFile, outFile + ".sha256"];
  const rel = relative(workspace, outFile).split(sep).join("/");
  if (!exportFilename.safeParse(rel).success || dirname(outFile) !== resolve(binderExportsScopeDir(workspace, scopeType, scopeId)))
    throw new AuditSelectionError("Choose a new .amcaudit file in the export folder for this scope.");
  const check = () => {
    if (physicalPathWithMissingSuffix(workspace) !== root ||
      names.some(name => physicalPathWithMissingSuffix(name) !== resolve(root, relative(workspace, name))))
      throw new AuditSelectionError("Export paths must stay in the original workspace and cannot use shortcuts.", 409);
  };
  check();
  return check;
}
