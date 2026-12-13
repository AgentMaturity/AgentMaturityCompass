import { chainLeaf, delegationChainDigest, loadDelegationChain } from "../agent/delegationChain.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { sha256Hex } from "../utils/hash.js";
import type { LeaseCarrier } from "./leaseCarriers.js";
import type { LeasePayload } from "./leaseSchema.js";

export interface LeaseRunIdentity {
  schema: "amc.run-identity/v1";
  acting: { agentId: string; runAs: string; spiffeId: string | null };
  triggering: { kind: "human" | "user"; identityProvider: string; subject: string } | { kind: "service"; serviceId: string } | null;
  triggeringBasis: "delegation-chain" | "lease-principal" | "none-named" | "delegation-chain-unavailable";
  credential: { type: "lease"; version: 1 | 2; leaseId: string; carrier: LeaseCarrier | null; delegationChainDigest: string | null };
}

// The lease authority accepts operator-supplied identifiers. Keep local UUIDs and
// short technical labels, never copy arbitrary contact details into model rows.
function auditId(value: string, kind: "subject" | "service" | "provider" | "delegate" | "workload"): string {
  const safe = kind === "subject" ? /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
    : kind === "service" ? /^svc-[a-z0-9][a-z0-9_-]{0,63}$/
    : kind === "workload" ? /^spiffe:\/\/[a-z0-9.-]+\/[a-z0-9/._-]{1,200}$/i
    : /^[a-z0-9][a-z0-9/_-]{0,127}$/i;
  return safe.test(value) && !secretRegions(value).length ? value : `sha256:${sha256Hex("amc.lease." + kind + "\0" + value)}`;
}

/** Project a verified lease for audit only. The signed digest must still match the file if it changed since admission. */
export function leaseRunIdentity(workspace: string, payload: LeasePayload, carrier: LeaseCarrier | null): LeaseRunIdentity {
  const { agentId, leaseId, v: version } = payload;
  const digest = version === 2 ? payload.delegationChainDigest ?? null : null;
  const base: LeaseRunIdentity = {
    schema: "amc.run-identity/v1",
    acting: { agentId, runAs: agentId, spiffeId: null },
    triggering: null,
    triggeringBasis: version === 2 ? "delegation-chain-unavailable" : "none-named",
    credential: { type: "lease", version, leaseId, carrier, delegationChainDigest: digest }
  };
  if (version === 1) {
    if (!payload.principal) return base;
    return { ...base, triggeringBasis: "lease-principal",
      triggering: { kind: "user", identityProvider: "LOCAL_USER", subject: auditId(payload.principal.userId, "subject") } };
  }
  const chain = digest && loadDelegationChain(workspace, digest);
  if (!chain || chain.digest !== digest || delegationChainDigest(chain.links) !== digest) return base;
  const root = chain.links[0]?.principal;
  if (!root || root.kind === "agent") return base;
  const leaf = chainLeaf(chain).delegate;
  if (leaf.agentId !== agentId || leaf.spiffeId !== (payload.spiffeId ?? null)) return base;
  return { ...base, acting: { agentId, runAs: auditId(leaf.runAs, "delegate"), spiffeId: leaf.spiffeId && auditId(leaf.spiffeId, "workload") },
    triggeringBasis: "delegation-chain", triggering: root.kind === "service"
      ? { kind: "service", serviceId: auditId(root.serviceId, "service") }
      : { kind: "human", identityProvider: auditId(root.providerId, "provider"), subject: auditId(root.subject, "subject") } };
}
