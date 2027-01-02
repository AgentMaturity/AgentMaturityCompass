/** Reserved destination for the built-in, entirely in-process A4 rehearsal. */
export const OFFLINE_REHEARSAL = "a4-offline-check";
export const EGRESS_CHANNELS = ["provider", "mcp-http", "bridge", "network-tool", "callback", "storage"] as const;
export type EgressChannel = typeof EGRESS_CHANNELS[number];

export interface DestinationRecordV1 {
  readonly destinationId: string;
  /** Without `pathPrefixes` every path of these hosts counts, without `port` every port. */
  readonly match: { readonly hosts: readonly string[]; readonly pathPrefixes?: readonly string[]; readonly port?: number };
  readonly channels: readonly EgressChannel[];
  readonly region: { readonly jurisdiction: string; readonly code: string } | null;
  /** An operator declaration, never proof of a lawful transfer or independent legal approval. */
  readonly transferBasis: { readonly kind: string; readonly reference: string; readonly reviewedBy: string } | null;
}
export interface ResidencyRuleV1 {
  readonly ruleId: string;
  readonly controlId: string;
  readonly appliesTo: { readonly dataClasses: readonly string[]; readonly jurisdictions: readonly string[] };
  readonly allowedJurisdictions: readonly string[];
  readonly acceptsTransferBasis: boolean;
}
/** The single deployment profile whose normalized digest the active plan pins. Storage remains an operator declaration. */
export interface ResidencyProfileReferenceV1 {
  readonly path: string;
  readonly storageUrl: string;
}
export interface DestinationRegistryV1 {
  readonly schemaVersion: "amc.residency-destinations/v1";
  readonly profile: ResidencyProfileReferenceV1 | null;
  readonly destinations: readonly DestinationRecordV1[];
  readonly rules: readonly ResidencyRuleV1[];
}
export type DestinationRegistrySnapshot =
  | { readonly state: "missing" }
  | { readonly state: "invalid"; readonly reason: "registry_unreadable" | "signature_missing" | "signature_invalid" | "schema_invalid" }
  | { readonly state: "verified"; readonly digestSha256: string; readonly registry: DestinationRegistryV1 };
export type EgressDecision =
  | { readonly verdict: "allowed"; readonly destinationId: string; readonly region: string; readonly ruleIds: readonly string[] }
  | { readonly verdict: "blocked"; readonly reason: "destination_unregistered" | "region_unknown" | "region_not_allowed" | "registry_unverifiable";
      readonly ruleIds: readonly string[]; readonly detail?: string; readonly destinationId?: string }
  | { readonly verdict: "no_rule"; readonly destinationId: string | null };
export interface ResidencyControlResult {
  readonly status: "not_evaluated";
  readonly controlIds: readonly string[];
  readonly reason: string;
}
export interface CheckEgressInput {
  readonly workspace: string;
  readonly channel: EgressChannel;
  readonly url: string;
  readonly dataClasses?: readonly string[] | null;
  readonly purpose?: string | null;
  readonly agentId?: string;
  /** P2-26: the model provider a "provider" call goes to, so a provider-scoped kill switch can match it. */
  readonly providerId?: string;
  /** Without a `providerId`: the company that is asked, only for the other address an owner may have named (src/llm/workspaceAis.ts). */
  readonly company?: string;
}

export const DELETION_TARGET_KINDS = ["evidence-payloads", "blobs", "spills", "guard-events", "logs", "caches", "token-vault"] as const;
export type DeletionTargetKind = typeof DELETION_TARGET_KINDS[number];
export interface LegalHoldScopeV1 {
  readonly tenantId: string;
  /** Empty lists cover the whole tenant; sessionless deletion targets match every session scope. */
  readonly workspaceIds: readonly string[];
  readonly sessionIds: readonly string[];
  readonly dataKinds: readonly DeletionTargetKind[];
}
/** Operator hold enforcement, never a legal approval or a statement about applicable law. */
export interface LegalHoldV1 {
  readonly schemaVersion: "amc.legal-hold/v1";
  readonly holdId: string;
  readonly scope: LegalHoldScopeV1;
  readonly reason: string;
  readonly issuedBy: string;
  readonly issuedTs: number;
  readonly expiresTs: number | null;
  readonly active: boolean;
  readonly releasedTs: number | null;
  /** A signed override preserves, rather than rewrites, the verified legacy record. */
  readonly legacyRecordSha256: string | null;
}
export type HoldVerdict =
  | { readonly verdict: "clear"; readonly registryDigest: string; readonly holdsChecked: number; readonly warning?: "head_missing_unregulated" }
  | { readonly verdict: "held"; readonly holdIds: readonly string[] }
  | { readonly verdict: "unknown"; readonly reason: "registry_unreadable" | "store_busy" | "record_corrupt" | "signature_invalid" | "head_missing" | "tenant_unmapped"
      | "control_checkpoint_root_in_workspace" };
export interface DeletionRequest {
  readonly workspace: string;
  readonly executor: string;
  readonly target: { readonly kind: DeletionTargetKind; readonly sessionIds?: readonly string[]; readonly sessionHashes?: readonly string[]; readonly before?: string };
}
