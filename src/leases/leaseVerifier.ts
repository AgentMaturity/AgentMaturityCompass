import { verify } from "node:crypto";
import { activeUserRecord } from "../auth/authApi.js";
import { permitsTextRequest, type TextRequest } from "../gateway/textRequest.js";
import { getPublicKeyHistory } from "../crypto/keys.js";
import type { ActionClass } from "../types.js";
import { agentLeaseRevocationId, leasePayloadSchema, type LeasePayload, type LeaseScope } from "./leaseSchema.js";

import { verifyCurrentPurposeCredentialSignature } from "../keys/purposeCredentialSignature.js";
import { chainLeaf, loadDelegationChain, verifyChain } from "../agent/delegationChain.js";
import { loadWorkloadTrustConfig } from "../identity/workload/workloadTrust.js";
import { revokedLeaseIdSet } from "./leaseStore.js";
import { inferenceEndpoint, inferenceModelPattern, inferenceOperation } from "../gateway/inferenceEndpoint.js";
import { regulatedLeaseProfile } from "./regulatedProfile.js";

function fromBase64Url(encoded: string): Buffer {
  const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return Buffer.from(`${normalized}${pad}`, "base64");
}

export function wildcardMatch(pattern: string, value: string): boolean {
  if (pattern === "*") {
    return true;
  }
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i").test(value);
}

function hasScope(payload: LeasePayload, scope: LeaseScope): boolean {
  return payload.scopes.includes(scope);
}

export { agentLeaseRevocationId };

export interface VerifyLeaseOptions {
  workspace: string;
  token: string;
  expectedWorkspaceId?: string;
  expectedAgentId?: string;
  requiredScope?: LeaseScope;
  routePath?: string;
  requestMethod?: string;
  textRequest?: TextRequest;
  model?: string | null;
  revokedLeaseIds?: Set<string>;
  /** The class about to execute; a lease that names `executeActionClasses` must include it (AMC-1546). */
  actionClass?: ActionClass;
  /**
   * The maximum lease lifetime. Absent (every production caller), it is the active plan's cap read here
   * (`regulatedLeaseProfile`, P2-25), and a plan that cannot be verified refuses every lease. Tests pass it explicitly.
   */
  maxLifetimeMs?: number | null;
}

export interface VerifyLeaseResult {
  ok: boolean;
  payload: LeasePayload | null;
  error?: string;
}

/**
 * Lease v2 (P2-25): the chain the lease binds, loaded by its digest and verified now (signatures, root, narrowing, depth,
 * validity and revocation), must end at this lease's agent and SPIFFE ID and outlive the lease. Any read that fails
 * refuses: a missing chain store, an unverifiable workload trust config or revocation list is never "no chain".
 */
export function delegationChainRefusal(workspace: string, payload: Pick<LeasePayload, "agentId" | "expiresTs" | "delegationChainDigest" |
  "spiffeId" | "ancestorLeaseIds">, revoked: Set<string> | undefined): string | null {
  const chain = loadDelegationChain(workspace, payload.delegationChainDigest ?? "");
  if (chain === null || chain.digest !== payload.delegationChainDigest) return "delegation chain unavailable for this lease";
  const trust = loadWorkloadTrustConfig(workspace), revokedIds = revoked ?? revokedLeaseIdSet(workspace);
  // A delegated child's lease dies with any lease it descends from.
  if (payload.ancestorLeaseIds?.some((id) => revokedIds.has(id))) return "lease revoked";
  const verified = verifyChain(chain, { workspace, declaredServices: trust?.services ?? [], revokedIds });
  if (!verified.ok) return verified.reason.endsWith(" is revoked") ? "lease revoked" : `delegation chain refused: ${verified.reason}`;
  const leaf = chainLeaf(chain);
  if (leaf.delegate.agentId !== payload.agentId) return "delegation chain refused: its delegate is not this lease's agent";
  if (leaf.delegate.spiffeId !== payload.spiffeId) return "delegation chain refused: its delegate's SPIFFE ID is not this lease's";
  if (payload.expiresTs > leaf.notAfter) return "delegation chain refused: the lease outlives its delegation";
  return null;
}

/**
 * A lease issued for a user acts for that user, so it ends with them: they must be an active user of the signed
 * users.yaml, read and verified on every check. A lease that names no one is not tied to a person and reads nothing.
 * The words name no user, because a caller without an account can see them.
 */
export function leaseUserRefusal(workspace: string, principal: LeasePayload["principal"]): string | null {
  if (principal === undefined) return null;
  try {
    return activeUserRecord(workspace, principal.userId) === null ? "lease refused: the user it was issued for is not an active user" : null;
  } catch {
    return "lease refused: the user list cannot be verified, so the user this lease was issued for cannot be checked";
  }
}

export function verifyLeaseToken(input: VerifyLeaseOptions): VerifyLeaseResult {
  const decision = inspectLeaseToken(input);
  if (decision.ok && decision.payload?.scopes.includes("workflow:trigger") &&
    (input.requiredScope !== "workflow:trigger" || decision.payload.scopes.length !== 1))
    return { ok: false, payload: null, error: "Workflow triggers do not grant agent access." };
  if (decision.ok && decision.payload && limitedProfile(decision.payload) && !input.requiredScope) {
    return { ok: false, payload: null, error: "A model or reporting lease cannot grant generic access." };
  }
  const refused = decision.ok ? leaseUserRefusal(input.workspace, decision.payload?.principal) : null;
  return refused === null ? decision : { ok: false, payload: decision.payload, error: refused };
}

function limitedProfile(payload: LeasePayload): boolean {
  return hasScope(payload, "gateway:text") || hasScope(payload, "gateway:inference") || hasScope(payload, "bridge:report");
}

// These scopes cannot widen a legacy credential. A mixed grant is unusable.
// Verify the verb and path before reading a body, then compare the exact model.
function verifyLimitedProfile(payload: LeasePayload, input: VerifyLeaseOptions): VerifyLeaseResult {
  const denied = (error: string): VerifyLeaseResult => ({ ok: false, payload, error });
  const textOnly = hasScope(payload, "gateway:text");
  if (textOnly ? payload.scopes.length !== 1 : payload.scopes.some(scope => scope !== "gateway:inference" && scope !== "bridge:report")) {
    return denied("lease scope denied: incompatible grants");
  }
  if (input.requiredScope === "bridge:report" && hasScope(payload, "bridge:report")) return { ok: true, payload };
  if (input.requiredScope !== "gateway:llm" || (!textOnly && !hasScope(payload, "gateway:inference"))) {
    return denied(`lease scope denied: ${input.requiredScope}`);
  }
  const [route] = payload.routeAllowlist, [model] = payload.modelAllowlist;
  if (!route || !model || payload.routeAllowlist.length !== 1 || payload.modelAllowlist.length !== 1 ||
      input.requestMethod !== "POST" || input.routePath !== route) return denied("lease route denied");
  const operation = inferenceOperation(route);
  if (payload.inferenceOperation !== operation) return denied("lease route denied: obtain a new grant for this operation");
  if (operation) {
    if (payload.v !== 1 || payload.scopes.length !== 1 || !hasScope(payload, "gateway:inference")
      || !inferenceModelPattern.test(model)) return denied("lease scope denied: one direct inference grant required");
    if (input.model !== undefined && input.model !== model) return denied("lease model denied");
    if (!permitsTextRequest(route, model, input.textRequest, input.model === undefined, operation))
      return denied("lease scope denied: review the JSON fields permitted for this operation");
    return { ok: true, payload };
  }
  try {
    if (inferenceEndpoint(route.slice(0, route.indexOf("/", 1)), model) !== route) return denied("lease route denied");
  } catch { return denied("lease route denied"); }
  if (input.model !== undefined && input.model !== model) return denied("lease model denied");
  if (textOnly && (!payload.destinationSha256 || input.textRequest?.destinationSha256 !== payload.destinationSha256)) {
    return denied("lease route denied: review the current gateway destination");
  }
  if (textOnly && !permitsTextRequest(route, model, input.textRequest, input.model === undefined)) {
    return denied("lease scope denied: use a JSON text message without tools or extra options");
  }
  return { ok: true, payload };
}

/** The parts of a token, before anybody checks who signed it. A token that does not read as a lease gives the words that say why. */
export function readLeaseToken(token: string): { payload: LeasePayload; payloadBytes: Buffer; signature: Buffer } | string {
  const [payloadB64, signatureB64, ...extra] = token.split(".");
  if (!payloadB64 || !signatureB64 || extra.length > 0) return "invalid lease format";
  try {
    const payloadBytes = fromBase64Url(payloadB64);
    const payload = leasePayloadSchema.parse(JSON.parse(payloadBytes.toString("utf8")) as unknown);
    return { payload, payloadBytes, signature: fromBase64Url(signatureB64) };
  } catch (error) {
    return String(error);
  }
}

/** Inspection and revocation only. Access decisions must go through verifyLeaseToken. */
export function inspectLeaseToken(input: VerifyLeaseOptions): VerifyLeaseResult {
  try {
    const read = readLeaseToken(input.token);
    if (typeof read === "string") return { ok: false, payload: null, error: read };
    const { payload, payloadBytes, signature } = read;

    const publicKeys = getPublicKeyHistory(input.workspace, "lease");
    // Preserve the legacy observation and its native throw boundary; neither mathematical verdict bypasses purpose admission.
    publicKeys.some((pub) => verify(null, payloadBytes, pub, signature));
    const validSig = verifyCurrentPurposeCredentialSignature(input.workspace, "lease", payloadBytes, signature);
    if (!validSig) {
      return { ok: false, payload, error: "signature verification failed" };
    }
    if (Date.now() > payload.expiresTs) {
      return { ok: false, payload, error: "lease expired" };
    }
    if (input.revokedLeaseIds?.has(payload.leaseId) || input.revokedLeaseIds?.has(agentLeaseRevocationId(payload.agentId))) {
      return { ok: false, payload, error: "lease revoked" };
    }
    const profile = input.maxLifetimeMs === undefined ? regulatedLeaseProfile(input.workspace) : null;
    if (profile !== null && !profile.verified) {
      return { ok: false, payload, error: "lease refused: the active compiled plan cannot be verified, so its lease lifetime cap is unknown" };
    }
    const maxLifetimeMs = profile === null ? input.maxLifetimeMs : profile.maxLeaseTtlMs;
    if (maxLifetimeMs != null && payload.expiresTs - payload.issuedTs > maxLifetimeMs) {
      return { ok: false, payload, error: "lease lifetime exceeds the regulated plan's maximum" };
    }
    const chain = payload.v === 2 ? delegationChainRefusal(input.workspace, payload, input.revokedLeaseIds) : null;
    if (chain !== null) return { ok: false, payload, error: chain };
    if (input.expectedAgentId && payload.agentId !== input.expectedAgentId) {
      return { ok: false, payload, error: "lease agent mismatch" };
    }
    if (input.expectedWorkspaceId && payload.workspaceId !== input.expectedWorkspaceId) {
      return { ok: false, payload, error: "lease workspace mismatch" };
    }
    if (input.requiredScope && limitedProfile(payload)) return verifyLimitedProfile(payload, input);
    // The historical report routes checked gateway:llm and an unrestricted model. Keep those checks for old leases.
    const legacyScope = input.requiredScope === "bridge:report" ? "gateway:llm" : input.requiredScope;
    if (legacyScope && !hasScope(payload, legacyScope)) {
      return { ok: false, payload, error: `lease scope denied: ${input.requiredScope}` };
    }
    if (input.actionClass !== undefined && payload.executeActionClasses !== undefined && !payload.executeActionClasses.includes(input.actionClass)) {
      return { ok: false, payload, error: `lease scope denied: toolhub:execute does not cover ${input.actionClass}` };
    }
    if (input.routePath) {
      // A route entry covers its own path and paths below it, on a segment boundary: `/dsh` never covers `/dsh2`.
      const path = input.routePath;
      const allowed = payload.routeAllowlist.some((prefix) =>
        path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`));
      if (!allowed) {
        return { ok: false, payload, error: "lease route denied" };
      }
    }
    if (input.model !== undefined) {
      const model = input.model ?? "";
      if (model.length === 0) {
        if (!payload.modelAllowlist.some((item) => item === "*")) {
          return { ok: false, payload, error: "lease model denied" };
        }
      } else {
        const allowed = payload.modelAllowlist.some((pattern) => wildcardMatch(pattern, model));
        if (!allowed) {
          return { ok: false, payload, error: "lease model denied" };
        }
      }
    }
    return {
      ok: true,
      payload
    };
  } catch (error) {
    return {
      ok: false,
      payload: null,
      error: String(error)
    };
  }
}
