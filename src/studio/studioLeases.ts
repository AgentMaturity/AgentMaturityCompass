import { z } from "zod";
import { assertNoUsers, verifyUsersConfigSignature } from "../auth/authApi.js";
import { normalizeAgentId } from "../fleet/paths.js";
import { textDestinations } from "../gateway/textDestination.js";
import { inferenceEndpoint, inferenceModelPattern, inferenceOperation } from "../gateway/inferenceEndpoint.js";
import { issueLeaseForCli, parseLeaseTtlToMs } from "../leases/leaseCli.js";
import { leaseScopeSchema } from "../leases/leaseSchema.js";
import { inspectLeaseToken } from "../leases/leaseVerifier.js";
import { readRevokedLeaseIds, revokeLease } from "../leases/leaseStore.js";
import { leaseLifetimeRefusal, regulatedLeaseProfile } from "../leases/regulatedProfile.js";
import { recordLeaseIssuedMetric } from "../ops/metrics/metricsMiddleware.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { assertNoDuplicateJsonKeys } from "../utils/json.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { writeStudioAuditEvent } from "./studioAudit.js";
import { updateStudioLastLease } from "./studioState.js";

const csv = z.string().min(1).max(4096).refine(s => {
  const values = s.split(",").map(item => item.trim());
  return values.every(value => value && !/\s/.test(value)) && new Set(values).size === values.length;
});
const issueFields = {
  ttl: z.string().min(1).max(32),
  scopes: csv, routes: csv.optional(), models: csv.optional(),
  destinationSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  rpm: z.number().int().positive().optional(), tpm: z.number().int().positive().optional(),
  maxCostUsdPerDay: z.number().positive().nullable().optional(),
  workOrderId: z.string().trim().min(1).max(256).optional()
};
const scoped = z.strictObject(issueFields);
const direct = z.strictObject({ ...issueFields, agentId: z.string().min(1) });
const revoke = z.strictObject({
  leaseId: z.string().regex(/^lease_[0-9a-f]{32}$/),
  reason: z.string().trim().min(1).max(512).optional()
});

function parse(text: string): unknown {
  try {
    assertNoDuplicateJsonKeys(text);
    return JSON.parse(text);
  } catch { return null; }
}

const bad = (error: string) => ({ status: 400, body: { error } });
const blocked = (error: string) => ({ status: 409, body: { error } });
const legacyRoutes = "/openai,/anthropic,/gemini,/grok,/openrouter,/local,/azure-openai,/groq,/mistral,/cohere,/together,/fireworks,/perplexity,/deepseek,/qwen";
const split = (value: string) => value.split(",").map(item => item.trim());

/** The CLI and older clients use string lists. Never silently substitute broader grants for a malformed value. */
function validScope(request: z.infer<typeof scoped>): boolean {
  const scopes = split(request.scopes);
  if (scopes.some(scope => !leaseScopeSchema.safeParse(scope).success || scope === "workflow:trigger")) return false;
  if (request.routes && !split(request.routes).every(route => route.startsWith("/"))) return false;
  if (scopes.includes("gateway:text")) {
    if (scopes.length !== 1) return false;
  } else {
    if (!scopes.includes("gateway:inference") && !scopes.includes("bridge:report")) return true;
    if (scopes.some(scope => scope !== "gateway:inference" && scope !== "bridge:report")) return false;
    if (!scopes.includes("gateway:inference")) return true;
  }
  if (!request.models || !request.routes) return false;
  if (inferenceOperation(request.routes))
    return scopes.length === 1 && scopes[0] === "gateway:inference" && inferenceModelPattern.test(request.models);
  try {
    return inferenceEndpoint(request.routes.split("/").slice(0, 2).join("/"), request.models) === request.routes;
  } catch { return false; }
}

type OwnerAction = { workspace: string; actor: string; assertCurrent: () => void };

export function issueStudioLease(owner: OwnerAction, raw: string, pathAgent?: string) {
  const { workspace, actor, assertCurrent } = owner;
  const parsed = pathAgent === undefined ? direct.safeParse(parse(raw)) : scoped.safeParse(parse(raw));
  if (!parsed.success) return bad("Check the agent, duration, permissions and limits. Use comma-separated text for each list.");
  const body = parsed.data;
  const agentId = "agentId" in body ? body.agentId : pathAgent;
  // Signed lease details are recorded for the owner. Never echo suspected credentials into that history.
  if ([agentId, body.routes, body.models, body.workOrderId].some(s =>
    typeof s === "string" && (s.length > 4096 || secretRegions(s).length > 0 || /(?:^|[,/])\s*(?:sk-|hf_|AIza|xai-)/u.test(s)))) {
    return bad("Check the agent, route and model details. Do not include access keys.");
  }
  let lifetime: number;
  try {
    if (typeof agentId !== "string" || normalizeAgentId(agentId) !== agentId) return bad("Choose an exact agent ID.");
    lifetime = parseLeaseTtlToMs(body.ttl);
  } catch { return bad("Check the agent ID and duration."); }
  if (!Number.isSafeInteger(Date.now() + lifetime) || lifetime < 60_000) return bad("Use a duration of at least one minute.");
  if (!validScope(body)) return bad("Use valid permissions. For model-only access choose one exact model and its matching request path.");
  if (body.scopes.trim() === "gateway:text") {
    if (!body.destinationSha256) return bad("Review the gateway destination before granting access.");
    const [reviewed] = textDestinations(workspace, body.routes);
    if (!reviewed || reviewed.digest !== body.destinationSha256 || (reviewed.agentId && reviewed.agentId !== agentId)) {
      return blocked("The gateway destination is unavailable or has changed. Refresh and review it again.");
    }
  } else if (body.destinationSha256) return bad("Only text grants use a gateway destination check.");
  if (!verifyUsersConfigSignature(workspace).valid) {
    try { assertNoUsers(workspace); }
    catch { return { status: 403, body: { error: "Verify the workspace user file and its signature before granting access." } }; }
  }
  const profile = regulatedLeaseProfile(workspace);
  if (!profile.verified) return blocked("Check the signed control plan before granting access.");
  const tooLong = leaseLifetimeRefusal(profile, lifetime);
  if (tooLong) return blocked(tooLong);
  const revoked = readRevokedLeaseIds(workspace);
  if (!revoked.ok) return blocked("Verify the revocation list before granting access.");

  const workspaceId = workspaceIdFromDirectory(workspace);
  assertCurrent();
  const { token } = issueLeaseForCli({
    ...body, agentId, workspace, workspaceId,
    routes: body.routes ?? legacyRoutes, models: body.models ?? "*", rpm: body.rpm ?? 60, tpm: body.tpm ?? 200000
  });
  // Only recover signed metadata for revocation and the audit. No authorization decision uses inspection.
  const inspected = inspectLeaseToken({ workspace, token, expectedWorkspaceId: workspaceId, expectedAgentId: agentId, revokedLeaseIds: revoked.ids });
  if (!inspected.ok || !inspected.payload) return blocked("The workspace did not accept the new lease. Check the agent and signing policy.");
  const { leaseId, issuedTs, expiresTs, scopes, routeAllowlist, modelAllowlist, maxRequestsPerMinute, maxTokensPerMinute, maxCostUsdPerDay } = inspected.payload;
  const summary = { agentId, leaseId, issuedTs, expiresTs };
  assertCurrent();
  writeStudioAuditEvent({ workspace, agentId, auditType: "CONSOLE_LEASE_ISSUED",
    payload: { actor, ...summary, scopes, ...(body.destinationSha256 ? { destinationSha256: body.destinationSha256 } : {}), routeAllowlist, modelAllowlist, maxRequestsPerMinute, maxTokensPerMinute, maxCostUsdPerDay }
  });
  updateStudioLastLease(workspace, summary);
  const family = routeAllowlist[0]?.split("/").slice(0, 2).join("/");
  recordLeaseIssuedMetric(agentId, family && legacyRoutes.split(",").includes(family) ? family : "unknown");
  return { status: 200, body: { ...summary, lease: token } };
}

export function revokeStudioLease(owner: OwnerAction, raw: string) {
  const parsed = revoke.safeParse(parse(raw));
  if (!parsed.success) return bad("Use the lease ID shown when access was granted. Do not send the token.");
  const { leaseId, reason } = parsed.data;
  if (reason && secretRegions(reason).length) return bad("Remove private credentials from the reason.");
  owner.assertCurrent();
  revokeLease(owner.workspace, leaseId, reason ?? "revoked by owner");
  try {
    writeStudioAuditEvent({ workspace: owner.workspace, auditType: "CONSOLE_LEASE_REVOKED",
      payload: { actor: owner.actor, leaseId } });
    return { status: 200, body: { leaseId } };
  } catch {
    // Revocation is already signed and published. Never invite a retry or report it as denied.
    return { status: 200, body: { leaseId, auditWarning: "RECEIPT_UNAVAILABLE" } };
  }
}
