import { indexedGrant, matchAgent, mintToken, tokenPaths } from "./agentTokenIndex.js";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ensureDir, pathExists, writeFileAtomic } from "../utils/fs.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";
import { actionPolicyPath, loadActionPolicy, verifyActionPolicySignature } from "../governor/actionPolicyEngine.js";
import type { LeasePayload } from "../leases/leaseSchema.js";
import type { ActionClass } from "../types.js";

export interface StudioState {
  pid: number;
  startedTs: number;
  apiPort: number;
  gatewayPort: number;
  proxyPort: number;
  dashboardPort: number;
  metricsPort?: number;
  metricsHost?: string;
  host: string;
  lanEnabled?: boolean;
  pairingRequired?: boolean;
  currentAgent: string;
  vaultUnlocked: boolean;
  untrustedConfig: boolean;
  logFile: string;
  /** What `amc up` should repeat from this start, e.g. a busy default port and the one used instead. */
  portNotes?: string[];
  lastLease?: {
    agentId: string;
    leaseId: string;
    issuedTs: number;
    expiresTs: number;
  };
}

export function studioDir(workspace: string): string {
  return join(workspace, ".amc", "studio");
}

export function studioLogsDir(workspace: string): string {
  return join(studioDir(workspace), "logs");
}

export function studioSessionsDir(workspace: string): string {
  return join(studioDir(workspace), "sessions");
}

export function studioHumanAuditPath(workspace: string): string {
  return join(studioDir(workspace), "audit", "human.log");
}

function studioStatePath(workspace: string): string {
  return join(studioDir(workspace), "state.json");
}

function studioTokenPath(workspace: string): string {
  return join(studioDir(workspace), "admin.token");
}

export function studioAgentTokenPath(workspace: string, agentId: string): string {
  return tokenPaths(workspace, agentId).tokenPath;
}

export function studioAgentTokenMetaPath(workspace: string, agentId: string): string {
  return tokenPaths(workspace, agentId).metaPath;
}

export function writeStudioState(workspace: string, state: StudioState): void {
  ensureDir(studioDir(workspace));
  writeFileAtomic(studioStatePath(workspace), JSON.stringify(state, null, 2), 0o644);
  // Outlives `amc down` (clearStudioState), so the next start can keep the port installed hooks name (studioBridge.ts).
  writeFileAtomic(join(studioDir(workspace), "last-api-port"), `${state.apiPort}\n`, 0o644);
}

/**
 * Where a local probe reaches the running Studio (`amc studio healthcheck`, coordinator section 9): the address state.json
 * records, so a default-port fallback or the signed LAN port is probed where Studio really listens; the configured
 * address when there is no state. A wildcard bind is probed on loopback. state.json is unsigned: it picks a probe target,
 * nothing more.
 */
export function studioProbeBase(workspace: string, configured: { host: string; port: number }): string {
  let state: StudioState | null = null;
  try {
    state = readStudioState(workspace);
  } catch {
    state = null; // an unreadable state file: probe the configured address, which fails truthfully if Studio is elsewhere
  }
  const host = typeof state?.host === "string" && state.host.length > 0 ? state.host : configured.host;
  const port = Number.isInteger(state?.apiPort) && state!.apiPort > 0 ? state!.apiPort : configured.port;
  const probeHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  return `http://${probeHost.includes(":") ? `[${probeHost}]` : probeHost}:${port}`;
}

export function readStudioState(workspace: string): StudioState | null {
  const file = studioStatePath(workspace);
  if (!pathExists(file)) {
    return null;
  }
  return JSON.parse(readFileSync(file, "utf8")) as StudioState;
}

export function updateStudioLastLease(workspace: string, lease: {
  agentId: string;
  leaseId: string;
  issuedTs: number;
  expiresTs: number;
}): void {
  const current = readStudioState(workspace);
  if (!current) {
    return;
  }
  writeStudioState(workspace, {
    ...current,
    lastLease: lease
  });
}

export function clearStudioState(workspace: string): void {
  const file = studioStatePath(workspace);
  if (pathExists(file)) {
    rmSync(file, { force: true });
  }
}

export function ensureAdminToken(workspace: string): string {
  const tokenFile = studioTokenPath(workspace);
  ensureDir(studioDir(workspace));
  if (pathExists(tokenFile)) {
    const existing = readFileSync(tokenFile, "utf8").trim();
    // LIVE-VAULT-12: only a 64-hex token is valid (an empty file matched an empty header); anything else is replaced.
    if (/^[0-9a-f]{64}$/.test(existing)) return existing;
    process.stderr.write("Replaced a malformed .amc/studio/admin.token\n");
  }
  const token = randomBytes(32).toString("hex");
  writeFileAtomic(tokenFile, `${token}\n`, 0o600);
  return token;
}

export function readAdminToken(workspace: string): string {
  const file = studioTokenPath(workspace);
  if (!pathExists(file)) {
    throw new Error("Studio admin token not found. Start studio with `amc up` first.");
  }
  return readFileSync(file, "utf8").trim();
}

/**
 * Capability scopes an agent bearer token may carry. A static token never grants
 * gateway, proxy, hook or wire scopes; those exist only on a signed lease.
 */
export const AGENT_TOKEN_SCOPES = ["toolhub:intent", "toolhub:execute", "governor:check", "receipt:verify"] as const;
export type AgentTokenScope = (typeof AGENT_TOKEN_SCOPES)[number];

export type AgentTokenGrantSource =
  | { kind: "action-policy"; path: string; sigPath: string }
  | { kind: "lease"; leaseId: string; executeClassesFrom: "action-policy" | "none"; reason: string; path?: string; sigPath?: string }
  | { kind: "operator"; reason: string }
  | { kind: "legacy-unconditional"; reason: string };

export interface AgentTokenGrant {
  scopes: readonly string[];
  executeActionClasses: readonly ActionClass[];
  grantedBy: AgentTokenGrantSource;
}

export interface AgentTokenRecord {
  scopes: string[];
  executeActionClasses: ActionClass[];
  grantedBy: AgentTokenGrantSource;
}

export interface AgentTokenRefusal {
  kind: "action-policy" | "agent-token";
  path?: string;
  sigPath?: string;
  metaPath?: string;
  reason?: string;
  scopes?: readonly string[];
  executeActionClasses?: readonly ActionClass[];
  grantedBy?: AgentTokenGrantSource;
}

export class AgentTokenGrantError extends Error {
  constructor(message: string, readonly refusedBy: AgentTokenRefusal, readonly widen: string) {
    super(message);
    this.name = "AgentTokenGrantError";
  }
}

/** Names the signed policy an operator edits and the token files they re-issue. */
export function agentTokenWidenText(workspace: string, agentId: string, missing: string): string {
  return [
    `Widen by editing ${actionPolicyPath(workspace)} so the rule for ${missing} sets allowExecute: true,`,
    `re-sign it (signActionPolicy in src/governor/actionPolicyEngine.ts; \`amc policy action verify\` confirms),`,
    `then use a short-lived signed lease or rotate the token for ${agentId} with issueAgentToken. Verify its hash at ${studioAgentTokenPath(workspace, agentId)}.`
  ].join(" ");
}

/** The signed action policy is the grant: no valid signature, no token. */
export function agentTokenGrantFromActionPolicy(workspace: string): AgentTokenGrant {
  const signature = verifyActionPolicySignature(workspace);
  if (!signature.valid) {
    const reason = signature.reason ?? "signature invalid";
    throw new AgentTokenGrantError(
      `agent token refused: action policy ${signature.path} ${reason}`,
      { kind: "action-policy", path: signature.path, sigPath: signature.sigPath, reason },
      `Restore a valid signature for ${signature.path} (signActionPolicy, or \`amc policy action init\` for a new policy) before any agent token is minted.`
    );
  }
  const policy = loadActionPolicy(workspace);
  const executeActionClasses = ACTION_CLASSES.filter((actionClass) =>
    policy.actions.some((rule) => rule.actionClass === actionClass && rule.allowExecute)
  );
  const proposable = policy.actions.length > 0;
  return {
    scopes: [
      ...(proposable ? (["toolhub:intent", "governor:check", "receipt:verify"] as const) : []),
      ...(executeActionClasses.length > 0 ? (["toolhub:execute"] as const) : [])
    ],
    executeActionClasses,
    grantedBy: { kind: "action-policy", path: signature.path, sigPath: signature.sigPath }
  };
}

/**
 * A lease's own scopes bound the token. When the lease grants toolhub:execute the
 * classes come from the signed action policy, narrowed to the lease's own
 * `executeActionClasses` when it names them (src/leases/leaseSchema.ts).
 */
export function agentTokenGrantFromLease(workspace: string, lease: LeasePayload): AgentTokenGrant {
  const scopes = AGENT_TOKEN_SCOPES.filter((scope) => lease.scopes.includes(scope));
  if (!scopes.includes("toolhub:execute")) {
    return {
      scopes,
      executeActionClasses: [],
      grantedBy: { kind: "lease", leaseId: lease.leaseId, executeClassesFrom: "none", reason: "lease grants no toolhub:execute" }
    };
  }
  const policyGrant = agentTokenGrantFromActionPolicy(workspace);
  const source = policyGrant.grantedBy as { kind: "action-policy"; path: string; sigPath: string };
  return {
    scopes,
    executeActionClasses: lease.executeActionClasses === undefined ? policyGrant.executeActionClasses
      : policyGrant.executeActionClasses.filter((actionClass) => lease.executeActionClasses?.includes(actionClass)),
    grantedBy: {
      kind: "lease",
      leaseId: lease.leaseId,
      executeClassesFrom: "action-policy",
      path: source.path,
      sigPath: source.sigPath,
      reason: lease.executeActionClasses === undefined
        ? "the lease names no execute classes; execute classes come from the signed action policy at issuance"
        : "execute classes are the signed action policy's at issuance, narrowed to the lease's executeActionClasses"
    }
  };
}

/** Rotate under an explicit grant or the signed policy. Only issuance can return the bearer. */
export function issueAgentToken(workspace: string, agentId: string, grant?: AgentTokenGrant) {
  const issued = mintToken(workspace, agentId, () => grant ?? agentTokenGrantFromActionPolicy(workspace), true);
  if (!issued.token) throw new Error("No agent token was issued.");
  return { ...issued, token: issued.token };
}

/** Existing tokens keep their original scopes. A read cannot recover or re-issue a bearer. */
export function ensureAgentToken(workspace: string, agentId: string, grant?: AgentTokenGrant):
  AgentTokenRecord & { tokenPath: string; token?: string } {
  const tokenPath = studioAgentTokenPath(workspace, agentId);
  if (pathExists(tokenPath)) return { ...indexedGrant(workspace, agentId), tokenPath };
  return mintToken(workspace, agentId, () => grant ?? agentTokenGrantFromActionPolicy(workspace), false);
}

/** Listing an agent must never create a credential whose bearer would be discarded. */
export function describeAgentToken(workspace: string, agentId: string) {
  const tokenPath = studioAgentTokenPath(workspace, agentId);
  if (pathExists(tokenPath)) return { ...indexedGrant(workspace, agentId), tokenPath };
  agentTokenGrantFromActionPolicy(workspace); // Preserve the signed-policy refusal and recovery details.
  return null;
}

export const readAgentToken = indexedGrant;
export const findAgentByToken = matchAgent;

export function processRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
