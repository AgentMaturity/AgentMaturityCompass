import { chainLeaf, delegationChainDigest, loadDelegationChain } from "../agent/delegationChain.js";
import type { LeaseCarrier } from "./leaseCarriers.js";
import type { LeasePayload } from "./leaseSchema.js";

export interface LeaseRunIdentity {
  schema: "amc.run-identity/v1";
  acting: { agentId: string; runAs: string; spiffeId: string | null };
  triggering: { kind: "human" | "user"; identityProvider: string; subject: string } | { kind: "service"; serviceId: string } | null;
  triggeringBasis: "delegation-chain" | "lease-principal" | "none-named" | "delegation-chain-unavailable";
  credential: { type: "lease"; version: 1 | 2; leaseId: string; carrier: LeaseCarrier | null; delegationChainDigest: string | null };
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
      triggering: { kind: "user", identityProvider: "LOCAL_USER", subject: payload.principal.userId } };
  }
  const chain = digest && loadDelegationChain(workspace, digest);
  if (!chain || chain.digest !== digest || delegationChainDigest(chain.links) !== digest) return base;
  const root = chain.links[0]?.principal;
  if (!root || root.kind === "agent") return base;
  const leaf = chainLeaf(chain).delegate;
  if (leaf.agentId !== agentId || leaf.spiffeId !== (payload.spiffeId ?? null)) return base;
  return { ...base, acting: { agentId, runAs: leaf.runAs, spiffeId: leaf.spiffeId },
    triggeringBasis: "delegation-chain", triggering: root.kind === "service"
      ? { kind: "service", serviceId: root.serviceId }
      : { kind: "human", identityProvider: root.providerId, subject: root.subject } };
}
