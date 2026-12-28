/**
 * Data Residency & Tenant Isolation Controls
 *
 * Provides explicit data residency policy enforcement, strict tenant isolation
 * checking, privacy redaction policy testing, legal-hold mode, and key custody
 * mode configuration for hosted/SaaS scenarios.
 *
 * Key concepts:
 * - Region-aware evidence storage strategy
 * - Tenant isolation boundary enforcement
 * - Privacy redaction testing in CI
 * - Immutable legal-hold mode for evidence retention
 * - Key custody mode matrix (local, notary, external KMS/HSM)
 */

import { randomUUID } from "node:crypto";
import { basename, resolve } from "node:path";
import { sha256Hex } from "../utils/hash.js";
import { buildResidencyPolicy, buildTenantBoundary } from "./residencyRecordBodies.js";
import { envelopeForUnverifiedResult } from "../claims/eligibility/adapters/results.js";
import { formatClaimLabel, renderClaimLabel, renderClaimLegend } from "../claims/eligibility/render.js";
import type { ClaimEnvelope } from "../claims/eligibility/types.js";
import { assertOwnerMode } from "../mode/mode.js";
import { issueScopedLegalHold, releaseScopedLegalHold, listLegalHolds } from "../residency/legalHoldRegistry.js";
// Redaction lives in privacyRedaction.ts; re-exported so the public surface is
// unchanged.
import {
  getBuiltInRedactionRules,
  applyRedaction,
  runRedactionTests
} from "./privacyRedaction.js";

export { getBuiltInRedactionRules, applyRedaction, runRedactionTests };

import {
  saveWorkspaceRecord,
  loadWorkspaceRecords,
  readTrustedWorkspaceRecords,
  WORKSPACE_RECORD_FINDING_TEXT,
  prepareWorkspaceRecordAsync,
  withWorkspaceRecordPublicationLock
} from "../storage/workspaceRecordStore.js";

/** Where each residency register lives under .amc/. */
const RESIDENCY_AREA = ["compliance", "residency"];
const POLICIES_AT = { area: RESIDENCY_AREA, kind: "policies", idField: "policyId" };
const TENANTS_AT = { area: RESIDENCY_AREA, kind: "tenants", idField: "tenantId" };

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DataRegion =
  | "us-east-1"
  | "us-west-2"
  | "eu-west-1"
  | "eu-central-1"
  | "ap-southeast-1"
  | "ap-northeast-1"
  | "custom";

export type KeyCustodyMode = "local" | "notary" | "external-kms" | "external-hsm";

export type IsolationLevel = "strict" | "shared" | "federated";

export interface ResidencyPolicy {
  policyId: string;
  region: DataRegion;
  customRegionLabel?: string;
  allowedRegions: DataRegion[];
  denyRegions: DataRegion[];
  isolationLevel: IsolationLevel;
  keyCustodyMode: KeyCustodyMode;
  requireEncryptionAtRest: boolean;
  requireEncryptionInTransit: boolean;
  retentionMinDays: number;
  retentionMaxDays: number;
  legalHoldEnabled: boolean;
  privacyRedactionEnabled: boolean;
  createdTs: number;
  policyHash: string;
}

export interface TenantBoundary {
  tenantId: string;
  workspaceId: string;
  region: DataRegion;
  isolationLevel: IsolationLevel;
  keyCustodyMode: KeyCustodyMode;
  createdTs: number;
}

export interface TenantIsolationCheck {
  checkId: string;
  tenantA: string;
  tenantB: string;
  isolated: boolean;
  violations: TenantViolation[];
  checkedTs: number;
}

export interface TenantViolation {
  violationType: "cross_tenant_data_leak" | "shared_key_material" | "region_mismatch" | "retention_policy_conflict" | "isolation_level_downgrade";
  description: string;
  severity: "critical" | "high" | "medium" | "low";
  tenantA: string;
  tenantB: string;
}

export interface LegalHold {
  holdId: string;
  tenantId: string;
  reason: string;
  issuedBy: string;
  issuedTs: number;
  expiresTs: number | null; // null = indefinite
  active: boolean;
  holdHash: string;
}

export interface PrivacyRedactionRule {
  ruleId: string;
  pattern: string; // regex pattern
  replacement: string;
  category: "pii" | "financial" | "health" | "credentials" | "custom";
  description: string;
}

export interface RedactionTestResult {
  ruleId: string;
  testInput: string;
  expectedOutput: string;
  actualOutput: string;
  passed: boolean;
}

export interface RedactionTestSuite {
  suiteId: string;
  rules: PrivacyRedactionRule[];
  results: RedactionTestResult[];
  passCount: number;
  failCount: number;
  ts: number;
}

export interface KeyCustodyConfig {
  mode: KeyCustodyMode;
  description: string;
  rotationIntervalDays: number;
  requireDualControl: boolean;
  allowExport: boolean;
  auditKeyAccess: boolean;
}

export interface ResidencyComplianceReport {
  reportId: string;
  tenantId: string;
  region: DataRegion;
  policy: ResidencyPolicy;
  isolationChecks: TenantIsolationCheck[];
  legalHolds: LegalHold[];
  redactionSuite: RedactionTestSuite | null;
  keyCustody: KeyCustodyConfig;
  compliant: boolean;
  violations: string[];
  generatedTs: number;
}

// ---------------------------------------------------------------------------
// In-memory state
// ---------------------------------------------------------------------------

/**
 * In-process cache over the durable store.
 *
 * These were the only home for residency state, so each CLI invocation began
 * empty while the commands still printed success. They are now a same-process
 * cache; anything given a `workspace` also reads and writes
 * .amc/compliance/residency/ so the record survives the process.
 */
let policies: ResidencyPolicy[] = [];
let tenants: TenantBoundary[] = [];
let legalHolds: LegalHold[] = [];

export function resetDataResidencyState(): void {
  policies = [];
  tenants = [];
  legalHolds = [];
}

// ---------------------------------------------------------------------------
// Residency policy management
// ---------------------------------------------------------------------------

/**
 * Create a data residency policy for a region.
 */
export function createResidencyPolicy(opts: {
  region: DataRegion;
  customRegionLabel?: string;
  allowedRegions?: DataRegion[];
  denyRegions?: DataRegion[];
  isolationLevel?: IsolationLevel;
  keyCustodyMode?: KeyCustodyMode;
  requireEncryptionAtRest?: boolean;
  requireEncryptionInTransit?: boolean;
  retentionMinDays?: number;
  retentionMaxDays?: number;
  legalHoldEnabled?: boolean;
  privacyRedactionEnabled?: boolean;
}, workspace?: string): ResidencyPolicy {
  const policy = buildResidencyPolicy(opts);
  policies.push(policy);
  if (workspace) {
    saveWorkspaceRecord(workspace, POLICIES_AT, policy.policyId, { ...policy }, policy.createdTs);
  }
  return policy;
}

export async function createResidencyPolicyAsync(opts: Parameters<typeof createResidencyPolicy>[0], workspace?: string): Promise<ResidencyPolicy> {
  if (!workspace) return createResidencyPolicy(opts);
  const root = resolve(workspace);
  assertOwnerMode(root, "residency-policy --region");
  const policy = buildResidencyPolicy(structuredClone(opts));
  const prepared = await prepareWorkspaceRecordAsync(root, POLICIES_AT, policy.policyId, { ...policy }, policy.createdTs);
  return withWorkspaceRecordPublicationLock(root, POLICIES_AT, () => {
    prepared.publish();
    policies.push(policy);
    return policy;
  });
}

export function getResidencyPolicies(workspace?: string): ResidencyPolicy[] {
  return mergeById(policies, workspace ? loadWorkspaceRecords<ResidencyPolicy>(workspace, POLICIES_AT) : [], (p) => p.policyId);
}

export function getResidencyPolicy(policyId: string, workspace?: string): ResidencyPolicy | null {
  return getResidencyPolicies(workspace).find((p) => p.policyId === policyId) ?? null;
}

export function getPolicyForRegion(region: DataRegion, workspace?: string): ResidencyPolicy | null {
  return getResidencyPolicies(workspace).find((p) => p.region === region) ?? null;
}

/** In-process entries win over stored copies of the same id. */
function mergeById<T>(live: T[], stored: T[], id: (item: T) => string): T[] {
  const seen = new Set(live.map(id));
  return [...live, ...stored.filter((item) => !seen.has(id(item)))];
}

// ---------------------------------------------------------------------------
// Tenant boundary management
// ---------------------------------------------------------------------------

/**
 * Register a tenant boundary with region and isolation settings.
 */
export function registerTenant(opts: {
  tenantId: string;
  workspaceId: string;
  region: DataRegion;
  isolationLevel?: IsolationLevel;
  keyCustodyMode?: KeyCustodyMode;
}, workspace?: string): TenantBoundary {
  const boundary = buildTenantBoundary(opts);
  tenants.push(boundary);
  if (workspace) {
    saveWorkspaceRecord(workspace, TENANTS_AT, boundary.tenantId, { ...boundary }, boundary.createdTs);
  }
  return boundary;
}

export async function registerTenantAsync(opts: Parameters<typeof registerTenant>[0], workspace?: string): Promise<TenantBoundary> {
  if (!workspace) return registerTenant(opts);
  const root = resolve(workspace);
  const boundary = buildTenantBoundary(structuredClone(opts));
  const prepared = await prepareWorkspaceRecordAsync(root, TENANTS_AT, boundary.tenantId, { ...boundary }, boundary.createdTs);
  return withWorkspaceRecordPublicationLock(root, TENANTS_AT, () => {
    prepared.publish();
    tenants.push(boundary);
    return boundary;
  });
}

export function getTenants(workspace?: string): TenantBoundary[] {
  return mergeById(tenants, workspace ? loadWorkspaceRecords<TenantBoundary>(workspace, TENANTS_AT) : [], (t) => t.tenantId);
}

export function getTenant(tenantId: string, workspace?: string): TenantBoundary | null {
  return getTenants(workspace).find((t) => t.tenantId === tenantId) ?? null;
}

// ---------------------------------------------------------------------------
// Tenant isolation checks
// ---------------------------------------------------------------------------

/**
 * Check isolation between two tenants for boundary violations.
 */
export function checkTenantIsolation(
  tenantIdA: string,
  tenantIdB: string,
  workspace?: string,
  known?: { tenants: TenantBoundary[]; policies: ResidencyPolicy[] },
): TenantIsolationCheck {
  const tenantOf = (id: string) => known ? known.tenants.find((t) => t.tenantId === id) ?? null : getTenant(id, workspace);
  const a = tenantOf(tenantIdA), b = tenantOf(tenantIdB);

  const violations: TenantViolation[] = [];

  if (!a || !b) {
    return {
      checkId: `tic_${randomUUID().slice(0, 12)}`,
      tenantA: tenantIdA,
      tenantB: tenantIdB,
      isolated: true,
      violations: [],
      checkedTs: Date.now(),
    };
  }

  // Check: same workspace (data leak risk)
  if (a.workspaceId === b.workspaceId) {
    violations.push({
      violationType: "cross_tenant_data_leak",
      description: `Tenants ${tenantIdA} and ${tenantIdB} share workspace ${a.workspaceId}.`,
      severity: "critical",
      tenantA: tenantIdA,
      tenantB: tenantIdB,
    });
  }

  // Check: key custody mismatch in strict mode
  if (a.isolationLevel === "strict" || b.isolationLevel === "strict") {
    if (a.keyCustodyMode === b.keyCustodyMode && a.keyCustodyMode === "local" && a.workspaceId === b.workspaceId) {
      violations.push({
        violationType: "shared_key_material",
        description: `Both tenants use local key custody in the same workspace — keys may be shared.`,
        severity: "high",
        tenantA: tenantIdA,
        tenantB: tenantIdB,
      });
    }
  }

  // Check: region mismatch
  if (a.region !== b.region) {
    // Not a violation per se, but check for cross-region policy conflicts
    const policyOf = (region: DataRegion) => known ? known.policies.find((p) => p.region === region) ?? null : getPolicyForRegion(region);
    const policyA = policyOf(a.region), policyB = policyOf(b.region);

    if (policyA && policyB) {
      if (policyA.denyRegions.includes(b.region)) {
        violations.push({
          violationType: "region_mismatch",
          description: `Tenant ${tenantIdA}'s policy denies region ${b.region} used by tenant ${tenantIdB}.`,
          severity: "high",
          tenantA: tenantIdA,
          tenantB: tenantIdB,
        });
      }
      if (policyB.denyRegions.includes(a.region)) {
        violations.push({
          violationType: "region_mismatch",
          description: `Tenant ${tenantIdB}'s policy denies region ${a.region} used by tenant ${tenantIdA}.`,
          severity: "high",
          tenantA: tenantIdA,
          tenantB: tenantIdB,
        });
      }
    }
  }

  // Check: isolation level downgrade
  if (a.isolationLevel === "strict" && b.isolationLevel === "shared") {
    violations.push({
      violationType: "isolation_level_downgrade",
      description: `Tenant ${tenantIdB} uses shared isolation while ${tenantIdA} requires strict isolation.`,
      severity: "medium",
      tenantA: tenantIdA,
      tenantB: tenantIdB,
    });
  }
  if (b.isolationLevel === "strict" && a.isolationLevel === "shared") {
    violations.push({
      violationType: "isolation_level_downgrade",
      description: `Tenant ${tenantIdA} uses shared isolation while ${tenantIdB} requires strict isolation.`,
      severity: "medium",
      tenantA: tenantIdA,
      tenantB: tenantIdB,
    });
  }

  return {
    checkId: `tic_${randomUUID().slice(0, 12)}`,
    tenantA: tenantIdA,
    tenantB: tenantIdB,
    isolated: violations.length === 0,
    violations,
    checkedTs: Date.now(),
  };
}

/**
 * Check all registered tenants for pairwise isolation.
 */
export function checkAllTenantIsolation(workspace?: string): TenantIsolationCheck[] {
  // Read through the store: previously this saw only tenants registered in the
  // current process, so `amc tenant-isolation-check` always reported "need at
  // least 2 tenants" and could never detect a cross-tenant violation.
  const known = getTenants(workspace);
  const checks: TenantIsolationCheck[] = [];
  for (let i = 0; i < known.length; i++) {
    for (let j = i + 1; j < known.length; j++) {
      checks.push(checkTenantIsolation(known[i]!.tenantId, known[j]!.tenantId, workspace));
    }
  }
  return checks;
}

// ---------------------------------------------------------------------------
// Legal hold management
// ---------------------------------------------------------------------------

function legacyLegalHold(hold: ReturnType<typeof issueScopedLegalHold>): LegalHold {
  const legacy: LegalHold = {
    holdId: hold.holdId, tenantId: hold.scope.tenantId, reason: hold.reason,
    issuedBy: hold.issuedBy, issuedTs: hold.issuedTs, expiresTs: hold.expiresTs,
    active: hold.active, holdHash: "",
  };
  legacy.holdHash = sha256Hex(JSON.stringify({ ...legacy, holdHash: "" }));
  return legacy;
}

/**
 * Issue a legal hold on a tenant's data.
 */
export function issueLegalHold(opts: {
  tenantId: string;
  reason: string;
  issuedBy: string;
  expiresTs?: number | null;
}, workspace?: string): LegalHold {
  if (workspace !== undefined) return legacyLegalHold(issueScopedLegalHold({
    workspace, reason: opts.reason, issuedBy: opts.issuedBy,
    scope: { tenantId: opts.tenantId, workspaceIds: [], sessionIds: [],
      dataKinds: [] },
    ...(opts.expiresTs === undefined ? {} : { expiresTs: opts.expiresTs }),
  }));
  const hold: LegalHold = {
    holdId: `lh_${randomUUID().slice(0, 12)}`,
    tenantId: opts.tenantId,
    reason: opts.reason,
    issuedBy: opts.issuedBy,
    issuedTs: Date.now(),
    expiresTs: opts.expiresTs ?? null,
    active: true,
    holdHash: "",
  };
  hold.holdHash = sha256Hex(JSON.stringify({ ...hold, holdHash: "" }));
  legalHolds.push(hold);
  return hold;
}

/**
 * Release a legal hold by ID.
 */
export function releaseLegalHold(holdId: string, workspace?: string): boolean {
  if (workspace !== undefined) return releaseScopedLegalHold(workspace, holdId);
  const hold = legalHolds.find((h) => h.holdId === holdId);
  if (!hold || !hold.active) return false;
  hold.active = false;
  return true;
}

/**
 * Get all active legal holds for a tenant.
 */
export function getActiveLegalHolds(tenantId?: string, workspace?: string): LegalHold[] {
  // Explicit workspace reads are authoritative and propagate unknown instead
  // of merging another workspace's process-global compatibility cache.
  if (workspace !== undefined) return listLegalHolds(workspace, { ...(tenantId === undefined ? {} : { tenantId }), activeOnly: true, rejectUnverifiedLegacy: true }).map(legacyLegalHold);
  return legalHolds.filter((h) => h.active && (!tenantId || h.tenantId === tenantId));
}

/**
 * Check if a tenant is under legal hold.
 */
export function isTenantUnderLegalHold(tenantId: string, workspace?: string): boolean {
  return getActiveLegalHolds(tenantId, workspace).some(
    (h) => h.expiresTs === null || h.expiresTs > Date.now()
  );
}

// ---------------------------------------------------------------------------
// Key custody configuration
// ---------------------------------------------------------------------------

/**
 * Get key custody configuration for a given mode.
 */
export function getKeyCustodyConfig(mode: KeyCustodyMode): KeyCustodyConfig {
  switch (mode) {
    case "local":
      return {
        mode: "local",
        description: "Keys stored locally in the AMC vault, encrypted at rest with passphrase-derived AES-256-GCM.",
        rotationIntervalDays: 90,
        requireDualControl: false,
        allowExport: true,
        auditKeyAccess: true,
      };
    case "notary":
      return {
        mode: "notary",
        description: "Keys managed by AMC notary service with multi-party approval for signing operations.",
        rotationIntervalDays: 60,
        requireDualControl: true,
        allowExport: false,
        auditKeyAccess: true,
      };
    case "external-kms":
      return {
        mode: "external-kms",
        description: "Keys managed by external KMS (AWS KMS, GCP Cloud KMS, Azure Key Vault). AMC never sees raw keys.",
        rotationIntervalDays: 365,
        requireDualControl: true,
        allowExport: false,
        auditKeyAccess: true,
      };
    case "external-hsm":
      return {
        mode: "external-hsm",
        description: "Keys stored in hardware security module. Highest assurance level with FIPS 140-2 Level 3+ compliance.",
        rotationIntervalDays: 365,
        requireDualControl: true,
        allowExport: false,
        auditKeyAccess: true,
      };
  }
}

export function listKeyCustodyModes(): KeyCustodyConfig[] {
  return (["local", "notary", "external-kms", "external-hsm"] as const).map(getKeyCustodyConfig);
}

// ---------------------------------------------------------------------------
// Region validation
// ---------------------------------------------------------------------------

/**
 * Check if evidence storage in a given region is allowed by a residency policy.
 */
export function isRegionAllowed(region: DataRegion, policy: ResidencyPolicy): boolean {
  if (policy.denyRegions.includes(region)) return false;
  if (policy.allowedRegions.length > 0 && !policy.allowedRegions.includes(region)) return false;
  return true;
}

/**
 * Validate a proposed data transfer between regions against residency policies.
 */
export function validateDataTransfer(
  sourceRegion: DataRegion,
  targetRegion: DataRegion,
): { allowed: boolean; reason: string } {
  const sourcePolicy = getPolicyForRegion(sourceRegion);
  const targetPolicy = getPolicyForRegion(targetRegion);

  if (!sourcePolicy && !targetPolicy) {
    return { allowed: true, reason: "No residency policies apply." };
  }

  if (sourcePolicy && !isRegionAllowed(targetRegion, sourcePolicy)) {
    return { allowed: false, reason: `Source region ${sourceRegion} policy does not allow transfer to ${targetRegion}.` };
  }

  if (targetPolicy && !isRegionAllowed(sourceRegion, targetPolicy)) {
    return { allowed: false, reason: `Target region ${targetRegion} policy does not allow data from ${sourceRegion}.` };
  }

  return { allowed: true, reason: "Transfer complies with all residency policies." };
}

// ---------------------------------------------------------------------------
// Compliance report generation
// ---------------------------------------------------------------------------

/**
 * Generate a data residency compliance report for a tenant.
 */
export function generateResidencyReport(
  tenantId: string,
  opts?: { includeRedactionTests?: boolean },
  workspace?: string,
): ResidencyComplianceReport {
  // Stored records shape the report only once verified (security sweep): a tampered, forged or, in a keyed workspace,
  // unsigned record never sets the region, the policy or an isolation check; its finding is listed below.
  const stored = workspace ? { policies: readTrustedWorkspaceRecords<ResidencyPolicy>(workspace, POLICIES_AT), tenants: readTrustedWorkspaceRecords<TenantBoundary>(workspace, TENANTS_AT) } : null;
  const known = { policies: mergeById(policies, stored?.policies.records ?? [], (p) => p.policyId), tenants: mergeById(tenants, stored?.tenants.records ?? [], (t) => t.tenantId) };
  // No single verified registration (or policy): us-east-1 and the strict default are placeholders, and it is unconfigured.
  const registered = known.tenants.filter((t) => t.tenantId === tenantId), tenant = registered.length === 1 ? registered[0]! : null;
  const region = tenant?.region ?? "us-east-1", regionPolicies = known.policies.filter((p) => p.region === region);
  const policy = regionPolicies.length === 1 ? regionPolicies[0]! : createDefaultPolicy(region);
  const isolationChecks = known.tenants.filter((t) => t.tenantId !== tenantId).map((t) => checkTenantIsolation(tenantId, t.tenantId, workspace, known));
  const holds = getActiveLegalHolds(tenantId, workspace);
  const keyCustody = getKeyCustodyConfig(tenant?.keyCustodyMode ?? "local");

  let redactionSuite: RedactionTestSuite | null = null;
  if (opts?.includeRedactionTests) {
    redactionSuite = runRedactionTests();
  }

  // Aggregate violations
  const violations: string[] = tenant ? [] : [`[HIGH] Tenant ${tenantId} has ${registered.length === 0 ? "no" : registered.length} verified residency registration${registered.length > 1 ? "s" : ""}: its region and policy are unconfigured.`];
  if (regionPolicies.length > 1) violations.push(`[HIGH] Region ${region} has ${regionPolicies.length} verified residency policies: its policy is unconfigured.`);
  for (const check of isolationChecks) {
    for (const v of check.violations) {
      violations.push(`[${v.severity.toUpperCase()}] ${v.description}`);
    }
  }

  if (policy.legalHoldEnabled && holds.length === 0 && isTenantUnderLegalHold(tenantId, workspace)) {
    violations.push("[HIGH] Legal hold is active but policy is not configured for legal hold.");
  }

  if (redactionSuite && redactionSuite.failCount > 0) {
    violations.push(`[MEDIUM] ${redactionSuite.failCount} redaction test(s) failed.`);
  }

  // A tampered, unsigned or missing residency record must not vanish from the report (WP37).
  // Unanchored history (a register older than head anchors, not yet anchored by amc doctor) is no residency breach.
  // Each finding prints a fixed sentence: a reader's error text can echo file contents.
  for (const [kind, read] of stored ? [["policies", stored.policies], ["tenants", stored.tenants]] as const : []) {
    for (const finding of read.findings) {
      violations.push(`${finding.code === "HEAD_UNANCHORED" ? "[MEDIUM] Residency record history unanchored" : "[HIGH] Residency record integrity"} (${kind}): ${finding.code} ${basename(finding.file)}: ${WORKSPACE_RECORD_FINDING_TEXT[finding.code]}`);
    }
  }

  return {
    reportId: `rdr_${randomUUID().slice(0, 12)}`,
    tenantId,
    region,
    policy,
    isolationChecks,
    legalHolds: holds,
    redactionSuite,
    keyCustody,
    compliant: violations.length === 0,
    violations,
    generatedTs: Date.now(),
  };
}

function createDefaultPolicy(region: DataRegion): ResidencyPolicy {
  return {
    policyId: `rp_default_${region}`,
    region,
    allowedRegions: [region],
    denyRegions: [],
    isolationLevel: "strict",
    keyCustodyMode: "local",
    requireEncryptionAtRest: true,
    requireEncryptionInTransit: true,
    retentionMinDays: 30,
    retentionMaxDays: 3650,
    legalHoldEnabled: false,
    privacyRedactionEnabled: false,
    createdTs: Date.now(),
    policyHash: sha256Hex(`default-policy-${region}`),
  };
}

// ---------------------------------------------------------------------------
// Markdown rendering
// ---------------------------------------------------------------------------

/**
 * The report checks the tenant's own configured policy and data: self-reported, and a regulated result, so with no
 * applicability decision it can fail but never pass (docs/CLAIM_KINDS.md).
 */
export function residencyReportClaim(report: ResidencyComplianceReport): ClaimEnvelope {
  return envelopeForUnverifiedResult({ producer: `residency:${report.tenantId}`, recordCount: report.isolationChecks.length + 1,
    result: report.compliant ? "pass" : "fail", regulated: true, now: report.generatedTs });
}

/**
 * Render a residency compliance report as markdown.
 */
export function renderResidencyReportMarkdown(report: ResidencyComplianceReport): string {
  const lines: string[] = [];

  lines.push("# Data Residency Compliance Report");
  lines.push(formatClaimLabel(renderClaimLabel(residencyReportClaim(report)), "report"));
  lines.push(`Report ID: ${report.reportId}`);
  lines.push(`Tenant: ${report.tenantId} | Region: ${report.region}`);
  lines.push(`Generated: ${new Date(report.generatedTs).toISOString()}`);
  lines.push("");

  // Compliance status
  // AMC's own configuration and isolation checks: a result of those checks, not a regulatory compliance determination.
  lines.push("## Residency Policy Checks");
  lines.push(`**${report.violations.length === 0 ? "No violations found" : `${report.violations.length} violation(s) found`}** (AMC's configuration checks; not a regulatory compliance determination)`);
  if (report.violations.length > 0) {
    lines.push("");
    lines.push("### Violations");
    for (const v of report.violations) {
      lines.push(`- ${v}`);
    }
  }
  lines.push("");

  // Policy summary
  lines.push("## Residency Policy");
  lines.push("| Setting | Value |");
  lines.push("|---------|-------|");
  lines.push(`| Region | ${report.policy.region} |`);
  lines.push(`| Allowed Regions | ${report.policy.allowedRegions.join(", ")} |`);
  lines.push(`| Denied Regions | ${report.policy.denyRegions.length > 0 ? report.policy.denyRegions.join(", ") : "none"} |`);
  lines.push(`| Isolation Level | ${report.policy.isolationLevel} |`);
  lines.push(`| Encryption at Rest | ${report.policy.requireEncryptionAtRest ? "Required" : "Not required"} |`);
  lines.push(`| Encryption in Transit | ${report.policy.requireEncryptionInTransit ? "Required" : "Not required"} |`);
  lines.push(`| Retention | ${report.policy.retentionMinDays}–${report.policy.retentionMaxDays} days |`);
  lines.push(`| Legal Hold | ${report.policy.legalHoldEnabled ? "Enabled" : "Disabled"} |`);
  lines.push(`| Privacy Redaction | ${report.policy.privacyRedactionEnabled ? "Enabled" : "Disabled"} |`);
  lines.push("");

  // Key custody
  lines.push("## Key Custody");
  lines.push(`| Setting | Value |`);
  lines.push(`|---------|-------|`);
  lines.push(`| Mode | ${report.keyCustody.mode} |`);
  lines.push(`| Rotation interval | ${report.keyCustody.rotationIntervalDays} days |`);
  lines.push(`| Dual control | ${report.keyCustody.requireDualControl ? "Required" : "Not required"} |`);
  lines.push(`| Key export | ${report.keyCustody.allowExport ? "Allowed" : "Forbidden"} |`);
  lines.push(`| Audit access | ${report.keyCustody.auditKeyAccess ? "Yes" : "No"} |`);
  lines.push("");

  // Tenant isolation
  lines.push("## Tenant Isolation Checks");
  if (report.isolationChecks.length === 0) {
    lines.push("No other tenants to check against.");
  } else {
    lines.push("| Tenant A | Tenant B | Isolated | Violations |");
    lines.push("|----------|----------|----------|------------|");
    for (const c of report.isolationChecks) {
      lines.push(`| ${c.tenantA} | ${c.tenantB} | ${c.isolated ? "Yes" : "**NO**"} | ${c.violations.length} |`);
    }
  }
  lines.push("");

  // Legal holds
  lines.push("## Legal Holds");
  if (report.legalHolds.length === 0) {
    lines.push("No active legal holds.");
  } else {
    lines.push("| Hold ID | Reason | Issued By | Expires |");
    lines.push("|---------|--------|-----------|---------|");
    for (const h of report.legalHolds) {
      lines.push(`| ${h.holdId} | ${h.reason} | ${h.issuedBy} | ${h.expiresTs ? new Date(h.expiresTs).toISOString() : "Indefinite"} |`);
    }
  }
  lines.push("");

  // Redaction tests
  if (report.redactionSuite) {
    lines.push("## Privacy Redaction Tests");
    lines.push(`Pass: ${report.redactionSuite.passCount} | Fail: ${report.redactionSuite.failCount}`);
    lines.push("");
    lines.push("| Rule | Category | Passed |");
    lines.push("|------|----------|--------|");
    for (const r of report.redactionSuite.results) {
      lines.push(`| ${r.ruleId} | ${report.redactionSuite.rules.find(ru => ru.ruleId === r.ruleId)?.category ?? "—"} | ${r.passed ? "Yes" : "**NO**"} |`);
    }
    lines.push("");
  }

  lines.push("## How to read claim kinds", "", renderClaimLegend("markdown"), "");
  return lines.join("\n");
}
