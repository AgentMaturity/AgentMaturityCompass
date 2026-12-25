/**
 * The signed runtime kill switch (P2-26 slice B). An OWNER activates it through the API; issuedBy is the authenticated
 * principal and issuedTs the server clock, which the ledger row carries too. Each kill and each release is its own
 * signed file, written to `.amc/runtime/kill-switch/` and mirrored under the control checkpoint root outside the
 * workspace, so activation never reads, locks or rewrites existing workspace state (nothing there can block it), and
 * deleting the workspace copy lifts nothing while the mirror holds the record.
 *
 * Every protected effect reads killSwitchDenial: the tool pipeline's authorization stage and P1-02's recheck, toolhub
 * through activeFreezeStatus, and the gateway before model calls. A record that cannot be read or verified counts as
 * an active workspace stop_all and raises an alert: denial is the safe direction, and whoever can write the file can
 * already stop the pod. Lifting needs a signed OWNER release naming the incident. Break-glass never overrides a kill.
 *
 * Under AMC_NO_SIGN=1 an emergency stop still works, since refusing it is the unsafe direction: the kill is written
 * with signature "unsigned" and no receipt, and every reader treats a well-formed unsigned kill as active for the scope
 * and mode it names. An unsigned record never lifts anything: a release under no-sign is refused, an unsigned release
 * file fails verification and so counts as an active workspace stop_all, and an unsigned kill sharing a signed kill's
 * id sits beside it rather than replacing it. A signed OWNER release from a signing session lifts an unsigned kill.
 *
 * P2-23 lifecycle (docs/AGENT_LIFECYCLE.md): an agent-scoped stop_all kill also suspends that agent with reason
 * "incident", so returning it to service takes both the kill's signed release and an OWNER's lifecycle resume; neither
 * lifts the other. Other kills suspend nothing: stop_new_effects keeps the agent's reads for reconciliation, which a
 * suspension would refuse, and workspace, tool-class and provider kills name no agent. An ungoverned agent (no lifecycle
 * row) is not enrolled by a kill. The suspension runs after the kill is published, and its failure never undoes the kill.
 */
import { recordSecurityEvent } from "../ops/metrics/metricsRegistry.js";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyHexDigestAny } from "../crypto/keys.js";
import { workspaceOversightPublicKeys } from "../incidents/oversightRecord.js";
import { assertPurposePublicationCurrent, capturePurposePublication } from "../keys/purposePublication.js";
import { signWithPurposeKey } from "../keys/purposeProviders.js";
import { openLedger } from "../ledger/ledger.js";
import { withLocalLedgerKeys } from "../ledger/encryption/dataKeys.js";
import { recomputeEventHash } from "../ledger/encryption/ledgerCipher.js";
import { createOperationalEvidenceVerifier, legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { writerStore } from "../ledger/ledgerConnection.js";
import { resolveGatewayConfigEnv, type GatewayConfig } from "../gateway/config.js";
import { prepareCheckpointWriteDirectory, recordCheckpointFailure, SignedControlJournalError } from "../lifecycle/controlCheckpointStorage.js";
import { controlCheckpointDir } from "../lifecycle/signedControlJournalRecords.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import type { ActionClass } from "../types.js";
import { isActionClass } from "../governor/actionCatalog.js";
import { normalizeAgentId } from "../fleet/paths.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

export class KillRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export interface KillSwitchRecord {
  v: 1; killId: string;
  scope: { kind: "workspace" | "agent" | "tool_class" | "provider"; id: string };
  mode: "stop_new_effects" | "stop_all";
  reason: string; incidentId: string | null;
  issuedBy: string; issuedTs: number; signature: string;
}

export interface KillSwitchRelease {
  v: 1 | 2; release: true; killId: string; incidentId: string;
  /** Required on v2: the committed release audit named by the signed record. */
  auditEventId?: string;
  reason?: string;
  releasedBy: string; releasedTs: number; signature: string;
}

type EndedStop = Omit<KillSwitchRecord, "signature" | "v" | "incidentId"> &
  Pick<KillSwitchRelease, "incidentId" | "releasedBy" | "releasedTs"> & { releaseReason?: string };

export interface KillSwitchStatus {
  ended?: EndedStop[];
  active: boolean;
  kills: KillSwitchRecord[];
  /** Files that could not be read or verified; each counts as an active workspace stop_all. */
  unverifiable: string[];
}

export type KillBoundary = { kind: "tool"; agentId: string; actionClass: ActionClass } | { kind: "model"; agentId: string; providerId: string | null };

const KILL_SWITCH_DENIAL_CODE = "kill_switch_active";
const SCOPES = ["workspace", "agent", "tool_class", "provider"] as const;
const MODES = ["stop_new_effects", "stop_all"] as const;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;

const workspaceDir = (workspace: string) => join(workspace, ".amc", "runtime", "kill-switch");
/** The mirror outside the workspace; null when the checkpoint root is inside it (then only the workspace copy exists). */
function mirrorDir(workspace: string, resolveDirectory = controlCheckpointDir): string | null {
  try { return resolveDirectory(workspace, "kill-switch"); } catch (error) {
    if (error instanceof SignedControlJournalError) return null;
    throw error;
  }
}

/** The signature a no-sign kill carries: an active kill for its scope, never a verified record. */
const UNSIGNED = "unsigned";
const killDigest = (record: Omit<KillSwitchRecord, "signature">) => sha256Hex(canonicalize({ ...record, kind: "amc.kill-switch/v1" }));
const releaseDigest = (record: Omit<KillSwitchRelease, "signature">) => sha256Hex(canonicalize({ ...record, kind: `amc.kill-switch-release/v${record.v}` }));

function isKill(value: Record<string, unknown>): value is KillSwitchRecord & Record<string, unknown> {
  const scope = value.scope as KillSwitchRecord["scope"] | undefined;
  return value.v === 1 && typeof value.killId === "string" && !!scope && SCOPES.includes(scope.kind) && typeof scope.id === "string"
    && MODES.includes(value.mode as KillSwitchRecord["mode"]) && typeof value.reason === "string" && typeof value.issuedBy === "string"
    && Number.isFinite(value.issuedTs) && typeof value.signature === "string" && (value.incidentId === null || typeof value.incidentId === "string");
}
function isRelease(value: Record<string, unknown>): value is KillSwitchRelease & Record<string, unknown> {
  return (value.v === 1 || (value.v === 2 && typeof value.auditEventId === "string" && /^[0-9a-f-]{36}$/.test(value.auditEventId))) && value.release === true && typeof value.killId === "string" && typeof value.incidentId === "string"
    && (value.reason === undefined || typeof value.reason === "string")
    && typeof value.releasedBy === "string" && Number.isFinite(value.releasedTs) && typeof value.signature === "string";
}

const alerted = new Set<string>();
/** One alert per process per unverifiable file, raised after the current call so no admission path waits on the ledger. */
function alertUnverifiable(workspace: string, files: string[]): void {
  const fresh = files.filter((file) => !alerted.has(`${workspace}\0${file}`));
  if (fresh.length === 0) return;
  for (const file of fresh) alerted.add(`${workspace}\0${file}`);
  setImmediate(() => {
    try {
      appendOpsAuditEvent({ workspace, auditType: "KILL_SWITCH_UNVERIFIABLE", severity: "CRITICAL",
        payload: { files: fresh, treatedAs: "active workspace stop_all", denialCode: KILL_SWITCH_DENIAL_CODE } });
    } catch (error) {
      process.emitWarning(`kill switch: unverifiable records ${fresh.join(", ")} (alert not recorded: ${String(error)})`, "AmcKillSwitchWarning");
    }
  });
}

/** Every kill record in the workspace and the mirror, verified; any file that fails counts as active. `alert`: false for a look that may write nothing (src/surfaces). */
export function killSwitchStatus(workspace: string, endedLimit?: number, alert = true): KillSwitchStatus {
  const files = [workspaceDir(workspace), mirrorDir(workspace)].flatMap((dir) => {
    if (dir === null) return [];
    try {
      return readdirSync(dir).filter((name) => !name.startsWith(".")).map((name) => join(dir, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      return [dir];
    }
  });
  const ended: EndedStop[] = [];
  const history = endedLimit === undefined ? {} : { ended };
  if (files.length === 0) return { active: false, kills: [], unverifiable: [], ...history };
  const unverifiable: string[] = [];
  // Keyed by content, not killId, so no record (an unsigned one included) can replace another kill with the same id.
  const kills = new Map<string, KillSwitchRecord>();
  const releases = new Map<string, KillSwitchRelease>();
  const proposals = new Map<string, KillSwitchRelease>();
  let keys: string[] | null;
  try { keys = workspaceOversightPublicKeys(workspace); } catch { keys = null; }
  for (const file of files) {
    try {
      const value = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      // An unsigned kill only ever stops more, so it counts without a key; an unsigned release fails below.
      if (isKill(value) && value.signature === UNSIGNED) {
        // A scope that is not a plain id names nothing it could stop: the file then counts as a workspace stop_all.
        if (!ID.test(value.killId) || !ID.test(value.scope.id)) throw new Error("unsigned kill with an untrusted scope");
        kills.set(canonicalize(value), value);
        continue;
      }
      if (keys === null) throw new Error("verification keys unavailable");
      if (isKill(value)) {
        const { signature, ...unsigned } = value;
        if (!verifyHexDigestAny(killDigest(unsigned as Omit<KillSwitchRecord, "signature">), signature, keys)) throw new Error("bad signature");
        kills.set(canonicalize(value), value);
      } else if (isRelease(value)) {
        const { signature, ...unsigned } = value;
        if (!verifyHexDigestAny(releaseDigest(unsigned as Omit<KillSwitchRelease, "signature">), signature, keys)) throw new Error("bad signature");
        if (value.v === 2) proposals.set(signature, value);
        else releases.set(signature, value);
      } else {
        throw new Error("not a kill-switch record");
      }
    } catch {
      unverifiable.push(file);
    }
  }
  if (proposals.size > 0) withLocalLedgerKeys(() => addCommittedReleases(workspace, proposals.values(), releases));
  // A release counts only when it names the kill's own incident (or, for a kill opened without one, any incident).
  const byKill = new Map<string, KillSwitchRelease>();
  for (const release of releases.values()) {
    for (const key of [release.killId, `${release.killId}\0${release.incidentId}`]) {
      if ((byKill.get(key)?.releasedTs ?? Infinity) > release.releasedTs) byKill.set(key, release);
    }
  }
  const active = [...kills.values()].filter(kill => {
    const release = byKill.get(kill.incidentId === null ? kill.killId : `${kill.killId}\0${kill.incidentId}`);
    if (!release) return true;
    // Anybody who can write the folder can write an unsigned stop: its name and words are no history.
    if (endedLimit !== undefined && kill.signature !== UNSIGNED) {
      const { killId, scope, mode, reason, issuedBy, issuedTs } = kill;
      const { incidentId, releasedBy, releasedTs } = release;
      ended.push({ killId, scope, mode, reason, issuedBy, issuedTs, incidentId, releasedBy, releasedTs,
        ...(release.reason === undefined ? {} : { releaseReason: release.reason }) });
    }
    return false;
  });
  if (endedLimit !== undefined) ended.sort((a, b) => b.releasedTs - a.releasedTs).splice(endedLimit);
  if (alert && unverifiable.length > 0) alertUnverifiable(workspace, unverifiable);
  return { active: active.length > 0 || unverifiable.length > 0, kills: active, unverifiable, ...history };
}

/** One agent can reach a boundary under more than one spelling ("Night Report", "night-report"): a stop holds every one. */
function sameAgent(one: string, other: string): boolean {
  if (one === other) return true;
  try { return normalizeAgentId(one) === normalizeAgentId(other); } catch { return false; }
}

function scopeMatches(kill: KillSwitchRecord, boundary: KillBoundary): boolean {
  switch (kill.scope.kind) {
    case "workspace": return true;
    case "agent": return sameAgent(kill.scope.id, boundary.agentId);
    case "tool_class": return boundary.kind === "tool" && kill.scope.id === boundary.actionClass;
    case "provider": return boundary.kind === "model" && kill.scope.id.toLowerCase() === boundary.providerId?.toLowerCase();
  }
}

/**
 * The denial reason for an effect at this boundary, or null. stop_new_effects keeps READ_ONLY tools and model calls
 * (the safe state: reads and reconciliation); stop_all refuses everything, model calls included. A record that cannot
 * be read fails closed: the status read throwing denies too.
 */
export function killSwitchDenial(workspace: string, boundary: KillBoundary): string | null {
  let status: KillSwitchStatus;
  try { status = killSwitchStatus(workspace); } catch (error) { return `${KILL_SWITCH_DENIAL_CODE}: kill switch state unreadable (${String(error)})`; }
  if (!status.active) return null;
  if (status.unverifiable.length > 0) return `${KILL_SWITCH_DENIAL_CODE}: unverifiable kill-switch record treated as an active stop_all`;
  const hit = status.kills.find((kill) => scopeMatches(kill, boundary)
    && (kill.mode === "stop_all" || (boundary.kind === "tool" && boundary.actionClass !== "READ_ONLY")));
  return hit ? `${KILL_SWITCH_DENIAL_CODE}: ${hit.killId} (${hit.scope.kind}:${hit.scope.id}, ${hit.mode})` : null;
}

/**
 * The denial for gateway proxy egress (HTTP proxy and CONNECT) to `host`. A host that is a configured upstream's is a
 * model call to that provider. Any other host is external network egress (NETWORK_EXTERNAL), refused by every kill
 * that covers the agent; and while any provider-scoped kill is active an unmapped host is refused too, since nothing
 * proves it is not that provider under another name (fail closed).
 */
export function killSwitchEgressDenial(workspace: string, agentId: string, host: string, config: GatewayConfig): string | null {
  const wanted = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  let upstreams: GatewayConfig["upstreams"];
  try { upstreams = resolveGatewayConfigEnv(config).upstreams; } catch { upstreams = {}; }
  const providers = Object.entries(upstreams).filter(([, upstream]) => {
    try { return new URL(upstream.baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "") === wanted; } catch { return false; }
  }).map(([id]) => id);
  if (providers.length > 0) {
    for (const providerId of providers) {
      const denied = killSwitchDenial(workspace, { kind: "model", agentId, providerId });
      if (denied !== null) return denied;
    }
    return null;
  }
  const denied = killSwitchDenial(workspace, { kind: "tool", agentId, actionClass: "NETWORK_EXTERNAL" });
  if (denied !== null) return denied;
  let status: KillSwitchStatus;
  try { status = killSwitchStatus(workspace); } catch (error) { return `${KILL_SWITCH_DENIAL_CODE}: kill switch state unreadable (${String(error)})`; }
  const providerKill = status.kills.find((kill) => kill.scope.kind === "provider");
  return providerKill ? `${KILL_SWITCH_DENIAL_CODE}: ${providerKill.killId} (provider:${providerKill.scope.id}); egress host ${wanted || "(none)"} maps to no configured upstream` : null;
}

/** A refusal by the kill switch at an egress choke point; callers treat it like any other denied dispatch. */
export class KillSwitchDenied extends Error {
  readonly code = "KILL_SWITCH_ACTIVE" as const;
  constructor(reason: string) {
    super(reason);
    this.name = "KillSwitchDenied";
  }
}

/**
 * checkEgress's kill check, so every residency-gated egress meets it: native provider calls, MCP over HTTP, the bridge
 * and network tools (web fetch, toolhub HTTP, gateway proxy targets). A provider call is a model call (refused by
 * stop_all and its provider's kill; one with no provider id fails closed while any provider kill is active); the rest
 * are NETWORK_EXTERNAL effects. AMC's own operator traffic is exempt: agentId "system" and the callback and storage
 * channels (alerts, webhooks, evidence storage), which incident response needs while a kill is active.
 */
export function assertEgressNotKilled(input: { workspace: string; channel: string; agentId?: string; providerId?: string }): void {
  if (input.agentId === "system" || input.channel === "callback" || input.channel === "storage") return;
  const agentId = input.agentId ?? "unknown";
  let denied: string | null;
  if (input.channel === "provider") {
    denied = killSwitchDenial(input.workspace, { kind: "model", agentId, providerId: input.providerId ?? null });
    if (denied === null && input.providerId === undefined) {
      let status: KillSwitchStatus;
      try { status = killSwitchStatus(input.workspace); } catch (error) { throw new KillSwitchDenied(`${KILL_SWITCH_DENIAL_CODE}: kill switch state unreadable (${String(error)})`); }
      const providerKill = status.kills.find((kill) => kill.scope.kind === "provider");
      if (providerKill) denied = `${KILL_SWITCH_DENIAL_CODE}: ${providerKill.killId} (provider:${providerKill.scope.id}); this provider call names no provider`;
    }
  } else {
    denied = killSwitchDenial(input.workspace, { kind: "tool", agentId, actionClass: "NETWORK_EXTERNAL" });
  }
  if (denied !== null) throw new KillSwitchDenied(denied);
}

/** The action classes a kill freezes for this agent, for activeFreezeStatus (toolhub's incident-freeze path). */
export function killSwitchFrozenClasses(workspace: string, agentId: string, allClasses: readonly ActionClass[]): { ids: string[]; classes: ActionClass[] } {
  let status: KillSwitchStatus;
  try { status = killSwitchStatus(workspace); } catch { return { ids: ["kill-switch:unreadable"], classes: [...allClasses] }; }
  if (!status.active) return { ids: [], classes: [] };
  if (status.unverifiable.length > 0) return { ids: ["kill-switch:unverifiable"], classes: [...allClasses] };
  const hits = status.kills.filter((kill) => kill.scope.kind === "workspace" || (kill.scope.kind === "agent" && sameAgent(kill.scope.id, agentId))
    || kill.scope.kind === "tool_class");
  const classes = hits.flatMap((kill) => kill.scope.kind === "tool_class" ? [kill.scope.id as ActionClass]
    : allClasses.filter((c) => kill.mode === "stop_all" || c !== "READ_ONLY"));
  return { ids: hits.map((kill) => `kill-switch:${kill.killId}`), classes: [...new Set(classes)] };
}

function publish(workspace: string, name: string, body: object): void {
  const bytes = `${JSON.stringify(body, null, 2)}\n`;
  let localFailure: Error | undefined;
  try {
    writeFileAtomic(join(workspaceDir(workspace), name), bytes, 0o644);
  } catch (cause) {
    localFailure = recordCheckpointFailure(workspace, "kill-switch", `workspace copy of ${name}`, cause);
  }
  try {
    const fallback: { recordPublished?: () => void } = {};
    const mirror = mirrorDir(workspace, (ws, kind) => prepareCheckpointWriteDirectory(ws, kind, 4096, record => { fallback.recordPublished = record; }));
    if (mirror !== null) {
      writeFileAtomic(join(mirror, name), bytes, 0o644);
      fallback.recordPublished?.();
      return;
    }
  } catch (cause) {
    const mirrorFailure = recordCheckpointFailure(workspace, "kill-switch", name, cause);
    // A surviving kill must still open its incident and suspend the named agent.
    if (localFailure) throw new AggregateError([localFailure, mirrorFailure], "kill switch record not written", { cause });
    return;
  }
  if (localFailure) throw localFailure;
}

async function signDigest(workspace: string, digest: string): Promise<string> {
  const captured = capturePurposePublication(workspace, "artifact-seal");
  const signed = await signWithPurposeKey(workspace, "artifact-seal", Buffer.from(digest, "hex"));
  assertPurposePublicationCurrent(workspace, captured, signed);
  return signed.signature.toString("base64");
}

const releaseAuditMeta = (release: KillSwitchRelease) => ({
  killId: release.killId, incidentId: release.incidentId, releasedBy: release.releasedBy, agentId: "workspace"
});

/** Check only the audit rows named by signed proposals. One connection and one delegated trust context serve all copies. */
function addCommittedReleases(workspace: string, proposals: Iterable<KillSwitchRelease>, releases: Map<string, KillSwitchRelease>): void {
  let ledger: ReturnType<typeof openLedger> | undefined;
  try {
    ledger = openLedger(workspace, { readonly: true });
    const keys = legacyLedgerRowKeys(workspace);
    const checkDelegation = createOperationalEvidenceVerifier(workspace, { ledger });
    for (const release of proposals) {
      const row = ledger.getEventById(release.auditEventId!);
      const payload = JSON.stringify({ auditType: "KILL_SWITCH_RELEASED", ...releaseAuditMeta(release) });
      if (!row || row.event_type !== "audit" || row.ts !== release.releasedTs || row.payload_sha256 !== sha256Hex(payload)) continue;
      const problems: string[] = [];
      if (recomputeEventHash(workspace, row, problems, true) === row.event_hash && !problems.length
        && verifyHexDigestAny(row.event_hash, row.writer_sig, keys) && checkDelegation([row]).length === 0) {
        releases.set(release.signature, release);
      }
    }
  } catch { /* An inaccessible or unverifiable audit cannot authorize a release. */ }
  finally { ledger?.close(); }
}

function ledgerAudit(workspace: string, auditType: string, ts: number, meta: Record<string, unknown>, eventId?: string): void {
  const ledger = openLedger(workspace, writerStore());
  try {
    const sessionId = `kill-switch-${randomUUID()}`;
    runImmediateTransaction(ledger.db, () => {
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "amc-kill-switch", binarySha256: "amc-kill-switch" });
      ledger.appendEvidence({ ...(eventId ? { id: eventId } : {}), sessionId, runtime: "unknown", eventType: "audit", ts,
        payload: JSON.stringify({ auditType, ...meta }), inline: true, meta: { auditType, trustTier: "OBSERVED", ...meta } });
    });
    ledger.sealSession(sessionId); // a session that nobody closes counts as damaged after 15 minutes, and then no chat can begin
  } finally {
    ledger.close();
  }
}

export interface ActivateKillSwitchInput {
  workspace: string;
  /** The authenticated principal; never a body field. */
  issuedBy: string;
  onPublished?: () => void;
  scope: KillSwitchRecord["scope"];
  mode: KillSwitchRecord["mode"];
  reason: string;
  incidentId: string | null;
  now?: () => number;
}

/** A stop whose scope no action can ever match would be signed and shown as a stop, and stop nothing. */
function assertStopsSomething({ kind, id }: KillSwitchRecord["scope"], mode: KillSwitchRecord["mode"]): void {
  if (kind === "tool_class" && !isActionClass(id))
    throw new KillRefusal("KILL_INVALID", "AMC does not know this kind of action. Choose one from the list.");
  if (kind === "tool_class" && id === "READ_ONLY" && mode === "stop_new_effects")
    throw new KillRefusal("KILL_INVALID", "This stop would hold changes only, and reading changes nothing. Stop everything of this kind instead.");
}

/**
 * Signs and stores a kill, then records it in the ledger (which opens its incident through the detectors). Under
 * AMC_NO_SIGN=1 the kill is stored unsigned and recorded as a plain unsigned row in the unsigned store.
 */
export async function activateKillSwitch(input: ActivateKillSwitchInput): Promise<KillSwitchRecord> {
  if (!input.issuedBy.trim()) throw new Error("kill switch refused: no authenticated principal");
  if (!SCOPES.includes(input.scope.kind) || !ID.test(input.scope.id)) throw new Error("kill switch refused: scope must be workspace, agent, tool_class or provider with a plain id");
  if (!MODES.includes(input.mode)) throw new Error("kill switch refused: mode must be stop_new_effects or stop_all");
  if (!input.reason.trim()) throw new Error("kill switch refused: a reason is required");
  assertStopsSomething(input.scope, input.mode);
  if (input.incidentId !== null && !ID.test(input.incidentId)) throw new Error("kill switch refused: incidentId is not a plain id");
  const unsigned: Omit<KillSwitchRecord, "signature"> = {
    v: 1, killId: `kill_${randomUUID().replace(/-/g, "")}`, scope: { ...input.scope }, mode: input.mode, reason: input.reason,
    incidentId: input.incidentId, issuedBy: input.issuedBy, issuedTs: (input.now ?? Date.now)()
  };
  const noSign = process.env.AMC_NO_SIGN === "1";
  const record: KillSwitchRecord = { ...unsigned, signature: noSign ? UNSIGNED : await signDigest(input.workspace, killDigest(unsigned)) };
  publish(input.workspace, `${record.killId}.json`, record);
  input.onPublished?.();
  recordSecurityEvent("kill_switch_change");
  ledgerAudit(input.workspace, "KILL_SWITCH_ACTIVATED", record.issuedTs,
    { killId: record.killId, scope: record.scope, mode: record.mode, incidentId: record.incidentId, issuedBy: record.issuedBy,
      agentId: record.scope.kind === "agent" ? record.scope.id : "workspace", ...(noSign ? { unsigned: true } : {}) });
  if (!noSign && record.scope.kind === "workspace" && record.mode === "stop_all") {
    const workspace = input.workspace;
    setImmediate(() => {
      void import("../integrations/connectionNotices.js").then(m => m.reconcileNotices(workspace, "stops")).catch(() => {});
    });
  }
  if (record.scope.kind === "agent" && record.mode === "stop_all") await suspendKilledAgent(input.workspace, record);
  return record;
}

/** The P2-23 suspension an agent-scoped stop_all kill carries (see the header); a failure is alerted, never thrown. */
async function suspendKilledAgent(workspace: string, kill: KillSwitchRecord): Promise<void> {
  try {
    // Loaded here, not at the top: checkEgress imports this module from inside the plan reader's import graph
    // (activate -> sign -> signer -> checkEgress), and a static lifecycle import would close a cycle back to the plan reader.
    const { lifecycleView, suspendAgent } = await import("../lifecycle/governanceLifecycle.js");
    const view = lifecycleView(workspace, kill.scope.id);
    if (view.implicit || view.state !== "active") return;
    suspendAgent(workspace, { agentId: kill.scope.id, reason: "incident", note: `kill switch ${kill.killId}${kill.incidentId ? ` (incident ${kill.incidentId})` : ""}` });
  } catch (error) {
    appendOpsAuditEvent({ workspace, auditType: "KILL_SWITCH_SUSPEND_FAILED", severity: "HIGH",
      payload: { killId: kill.killId, agentId: kill.scope.id, error: String(error), stillDenied: "the kill itself" } });
  }
}

/** An OWNER's signed release of one active kill, linked to an incident. The route checks the OWNER role. */
export async function releaseKillSwitch(input: { workspace: string; releasedBy: string; killId: string; incidentId: string; reason?: string; now?: () => number }): Promise<KillSwitchRelease> {
  // A release is the permissive direction, so it needs a signature: never released by an unsigned record.
  if (process.env.AMC_NO_SIGN === "1") throw new KillRefusal("KILL_NOT_SIGNED", "kill switch release refused: no-sign mode cannot release a kill; release it with a signed OWNER release from a signing session");
  if (!input.releasedBy.trim()) throw new Error("kill switch release refused: no authenticated OWNER principal");
  if (!ID.test(input.incidentId)) throw new KillRefusal("KILL_REPORT_MISMATCH", "kill switch release refused: the release must name the incident it closes");
  if (input.reason !== undefined && (!input.reason.trim() || input.reason.length > 500))
    throw new Error("kill switch release refused: give a reason in 1 to 500 characters");
  const kill = killSwitchStatus(input.workspace).kills.find((k) => k.killId === input.killId);
  if (!kill) throw new KillRefusal("KILL_NOT_ACTIVE", `kill switch release refused: ${input.killId} is not an active, verified kill`);
  if (kill.incidentId !== null && kill.incidentId !== input.incidentId) {
    throw new KillRefusal("KILL_REPORT_MISMATCH", `kill switch release refused: ${input.killId} is linked to incident ${kill.incidentId}`);
  }
  const unsigned: Omit<KillSwitchRelease, "signature"> = {
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    v: 2, release: true, auditEventId: randomUUID(), killId: kill.killId, incidentId: input.incidentId, releasedBy: input.releasedBy, releasedTs: (input.now ?? Date.now)()
  };
  const release: KillSwitchRelease = { ...unsigned, signature: await signDigest(input.workspace, releaseDigest(unsigned)) };
  if (!killSwitchStatus(input.workspace).kills.some(entry => entry.killId === kill.killId && entry.signature === kill.signature))
    throw new KillRefusal("KILL_NOT_ACTIVE", "This stop has changed. Check it again.");
  // Competing or interrupted attempts retain independent proposals. Only a committed audit makes one effective.
  publish(input.workspace, `${release.killId}.${release.auditEventId}.release.json`, release);
  recordSecurityEvent("kill_switch_change");
  ledgerAudit(input.workspace, "KILL_SWITCH_RELEASED", release.releasedTs, releaseAuditMeta(release), release.auditEventId);
  return release;
}
