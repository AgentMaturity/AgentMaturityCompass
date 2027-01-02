import type Database from "better-sqlite3";
import { codingHookProviders } from "./codingHookProviders.js";
import { existsSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  getHookIntegrationStatus,
  type HookIntegrationStatus,
  type HookMode,
  type HookIntegrationProvider,
} from "../adapters/hookIntegration.js";
import { verifyEvidenceEventIntegrity, type EvidenceLedgerReader } from "../ledger/ledger.js";
import { openEvidenceReader } from "../ledger/ledgerConnection.js";
import type { EvidenceEvent } from "../types.js";
import { vaultStatus } from "../vault/vault.js";
import { hookActionEvidenceMetaSchema } from "./hookActionLifecycle.js";

export type HookHealthStatus = "not_installed" | "awaiting_first_event" | "observed" | "fail_closed";
export type HookHealthReasonCode =
  | "HOOK_NOT_INSTALLED"
  | "HOOK_INSTALLATION_DRIFTED"
  | "HOOK_INSTALLATION_EXPIRED"
  | "HOOK_INSTALLATION_INVALID"
  | "HOOK_EVENT_NOT_OBSERVED"
  | "HOOK_EVENT_METADATA_INVALID"
  | "HOOK_EVIDENCE_INTEGRITY_FAILED"
  | "HOOK_EVIDENCE_UNAVAILABLE";

export interface HookHealthLastEvent {
  eventId: string;
  eventHash: string;
  eventType: "action.requested" | "action.completed" | "action.failed" | "action.denied";
  actionId: string;
  observedAt: string;
  receiptId: string;
  receiptSha256: string;
  integrity: "verified";
}

export interface HookHealthDiagnostic {
  schemaVersion: "2026-07-13";
  provider: HookIntegrationProvider;
  agentId: string | null;
  mode: HookMode | null;
  status: HookHealthStatus;
  failClosed: boolean;
  reasonCodes: HookHealthReasonCode[];
  installation: {
    state: HookIntegrationStatus["state"];
    configOwned: boolean;
    manifestValid: boolean;
    leaseValid: boolean;
    expiresAt: string | null;
    /** Pi only: the claim AMC may make, from verified session registrations. */
    governance?: HookIntegrationStatus["governance"];
  };
  evidence: {
    state: "missing" | "verified" | "invalid" | "unavailable";
    eventCount: number;
    lastEvent: HookHealthLastEvent | null;
  };
  repairCommands: string[];
  derivedDiagnostic: true;
  recorded: false;
  proofEligible: false;
  claimBoundary: string;
}

interface IndexedEvidenceEvent extends EvidenceEvent {
  row_id: number;
}

/** The facts of one verified hook event that health reports, whichever provider recorded it. */
type HookEvidenceFacts = Pick<ReturnType<typeof hookActionEvidenceMetaSchema.parse>, "sourceEventType" | "actionId" | "receipt_id" | "receipt_sha256">;

const REASON_ORDER: HookHealthReasonCode[] = [
  "HOOK_INSTALLATION_INVALID",
  "HOOK_INSTALLATION_EXPIRED",
  "HOOK_INSTALLATION_DRIFTED",
  "HOOK_EVIDENCE_UNAVAILABLE",
  "HOOK_EVENT_METADATA_INVALID",
  "HOOK_EVIDENCE_INTEGRITY_FAILED",
  "HOOK_EVENT_NOT_OBSERVED",
  "HOOK_NOT_INSTALLED",
];

const CLAIM_BOUNDARY = "Verified hook events are historical observations, not current liveness, provider availability, execution success beyond the event, or maturity proof.";

function parseMetadata(event: EvidenceEvent): unknown {
  try {
    return JSON.parse(event.meta_json) as unknown;
  } catch {
    return null;
  }
}

function candidateTargetsAgent(metadata: unknown, agentId: string): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  const row = metadata as Record<string, unknown>;
  return row.sourceProtocol === "aep" && row.agentId === agentId;
}

function expectedEvidenceType(sourceEventType: HookHealthLastEvent["eventType"]): "tool_action" | "tool_result" {
  return sourceEventType === "action.requested" ? "tool_action" : "tool_result";
}

function installationReason(state: HookIntegrationStatus["state"]): HookHealthReasonCode | null {
  if (state === "drifted") return "HOOK_INSTALLATION_DRIFTED";
  if (state === "expired") return "HOOK_INSTALLATION_EXPIRED";
  if (state === "invalid") return "HOOK_INSTALLATION_INVALID";
  return null;
}

function repairCommands(
  provider: HookIntegrationProvider,
  state: HookHealthStatus,
  reasons: ReadonlySet<HookHealthReasonCode> = new Set(),
): string[] {
  if (state === "not_installed") {
    return [`amc connect hooks install --provider ${provider} --agent <agent-id>`];
  }
  if (state === "awaiting_first_event") {
    return [`amc connect hooks health --provider ${provider}`];
  }
  if (state === "fail_closed") {
    const commands = [
      `amc connect hooks status --provider ${provider}`,
      `amc connect hooks install --provider ${provider} --dry-run`,
    ];
    // CLI-02: `amc vault unlock` lasts only for its own process, so the health check needs the passphrase in its own shell.
    if (reasons.has("HOOK_EVIDENCE_UNAVAILABLE")) commands.unshift(`AMC_VAULT_PASSPHRASE='<your vault passphrase>' amc connect hooks health --provider ${provider}`);
    return commands;
  }
  return [];
}

function baseDiagnostic(status: HookIntegrationStatus): Omit<HookHealthDiagnostic, "status" | "failClosed" | "reasonCodes" | "evidence" | "repairCommands"> {
  return {
    schemaVersion: "2026-07-13",
    provider: status.provider,
    agentId: status.agentId,
    mode: status.mode,
    installation: {
      state: status.state,
      configOwned: status.configOwned,
      manifestValid: status.manifestValid,
      leaseValid: status.leaseValid,
      expiresAt: status.expiresTs === null ? null : new Date(status.expiresTs).toISOString(),
      ...(status.governance ? { governance: status.governance } : {}),
    },
    derivedDiagnostic: true,
    recorded: false,
    proofEligible: false,
    claimBoundary: CLAIM_BOUNDARY,
  };
}

function finalize(input: {
  installation: HookIntegrationStatus;
  reasons: Set<HookHealthReasonCode>;
  evidence: HookHealthDiagnostic["evidence"];
}): HookHealthDiagnostic {
  const installationFailure = installationReason(input.installation.state);
  if (installationFailure) input.reasons.add(installationFailure);

  const failClosed = [...input.reasons].some((reason) => [
    "HOOK_INSTALLATION_DRIFTED",
    "HOOK_INSTALLATION_EXPIRED",
    "HOOK_INSTALLATION_INVALID",
    "HOOK_EVENT_METADATA_INVALID",
    "HOOK_EVIDENCE_INTEGRITY_FAILED",
    "HOOK_EVIDENCE_UNAVAILABLE",
  ].includes(reason));
  const status: HookHealthStatus = failClosed
    ? "fail_closed"
    : input.evidence.state === "verified"
      ? "observed"
      : "awaiting_first_event";
  const reasonCodes = REASON_ORDER.filter((reason) => input.reasons.has(reason));
  return {
    ...baseDiagnostic(input.installation),
    status,
    failClosed,
    reasonCodes,
    evidence: input.evidence,
    repairCommands: repairCommands(input.installation.provider, status, input.reasons),
  };
}

/**
 * A Codex observation row (bridge/codexObservations.ts) read as the facts health reports. Codex reports only finished
 * calls (PostToolUse), through its own route and as an `audit` row, so it never matches the AEP metadata the other
 * providers write. A row AMC kept only to flag a conflict (`conflictOf`) is not counted.
 */
function codexObservationFacts(metadata: unknown, agentId: string): HookEvidenceFacts | "malformed" | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const row = metadata as Record<string, unknown>;
  if (row.provider !== "codex" || row.codexObservationSchemaVersion !== 1 || row.agentId !== agentId || row.conflictOf !== undefined) return null;
  if (typeof row.actionId !== "string" || typeof row.receipt_id !== "string" || typeof row.receipt_sha256 !== "string") return "malformed";
  return { sourceEventType: "action.completed", actionId: row.actionId, receipt_id: row.receipt_id, receipt_sha256: row.receipt_sha256 };
}

export function inspectHookHealth(input: { workspace: string; provider: HookIntegrationProvider }): HookHealthDiagnostic {
  return inspectMany(resolve(input.workspace), [input.provider])[0]!;
}

interface HookReport { checkedTs: number; hooks: HookHealthDiagnostic[] }
const cache = new Map<string, { stamp: string; report: HookReport }>();

export function inspectAllHookHealth(workspace: string): HookReport {
  const root = realpathSync(workspace);
  const checkedTs = Date.now();
  // The CLI may run in another process. A manifest publication or removal also invalidates this read.
  const paths = codingHookProviders.flatMap(({provider}) => [".json",".json.sig",".lease"].map(suffix => join(root,".amc","hooks",provider + suffix)));
  paths.push(join(root, ".amc", "studio", "leases", "revocations.signed.json"));
  const stamp = paths.map(path => {
    const file = statSync(path, { throwIfNoEntry: false });
    return file ? [file.ino, file.ctimeMs].join("/") : "-";
  }).join(":");
  const prior = cache.get(root);
  // Pi can register without changing an installation file.
  if (prior?.stamp === stamp && !prior.report.hooks.some(h => h.provider === "pi" && h.mode === "control") && checkedTs >= prior.report.checkedTs && checkedTs - prior.report.checkedTs < 10_000) return prior.report;
  const hooks = inspectMany(root, codingHookProviders.map(p => p.provider));
  // Page commands with an AMC folder come from the direct-owner endpoint. Never show shell placeholders here.
  for (const hook of hooks) hook.repairCommands = hook.repairCommands.filter(line => !line.includes("<"));
  const report = { checkedTs, hooks };
  for (const [key, value] of cache) if (checkedTs - value.report.checkedTs >= 10_000) cache.delete(key);
  cache.set(root, { stamp, report });
  return report;
}

function inspectMany(workspace: string, providers: HookIntegrationProvider[]): HookHealthDiagnostic[] {
  let db: Database.Database | undefined;
  function read() {
    db = openEvidenceReader(workspace);
    db.pragma("query_only = ON");
    db.exec("BEGIN");
    const reader: EvidenceLedgerReader = { workspace, db };
    const rows = db.prepare("SELECT rowid AS row_id, * FROM evidence_events WHERE event_type IN ('tool_action', 'tool_result') OR (event_type = 'audit' AND id LIKE 'cxpost%') ORDER BY rowid ASC").all() as IndexedEvidenceEvent[];
    const tail = db.prepare("SELECT id, blob_ref FROM evidence_events ORDER BY rowid DESC LIMIT 1").get() as { id: string; blob_ref: string | null } | undefined;
    let valid: boolean | undefined;
    return { reader, rows, tail, tailValid: () => valid ??= !tail || verifyEvidenceEventIntegrity({ ledger: reader, eventId: tail.id }).ok };
  }
  let snapshot: ReturnType<typeof read> | undefined;
  try {
    return providers.map(provider => inspect(getHookIntegrationStatus({ workspace, provider, readonly: true })));
  } finally { db?.close(); }

  function inspect(installation: HookIntegrationStatus): HookHealthDiagnostic {
    if (installation.state === "not-installed") {
      return {
        ...baseDiagnostic(installation),
        status: "not_installed",
        failClosed: false,
        reasonCodes: ["HOOK_NOT_INSTALLED"],
        evidence: { state: "missing", eventCount: 0, lastEvent: null },
        repairCommands: repairCommands(installation.provider, "not_installed"),
      };
    }

    const reasons = new Set<HookHealthReasonCode>();
    const installationFailure = installationReason(installation.state);
    if (installationFailure) reasons.add(installationFailure);
    if (!installation.agentId) {
      reasons.add("HOOK_INSTALLATION_INVALID");
      return finalize({
        installation,
        reasons,
        evidence: { state: "unavailable", eventCount: 0, lastEvent: null },
      });
    }

    const databasePath = join(workspace, ".amc", "evidence.sqlite");
    if (!existsSync(databasePath)) {
      reasons.add("HOOK_EVENT_NOT_OBSERVED");
      return finalize({
        installation,
        reasons,
        evidence: { state: "missing", eventCount: 0, lastEvent: null },
      });
    }

    try {
      const { reader, rows, tail, tailValid } = snapshot ??= read();
      const codex = installation.provider === "codex";
      const matching: Array<{ event: IndexedEvidenceEvent; metadata: HookEvidenceFacts }> = [];
      let malformedMatchingEvent = false;
      for (const event of rows) {
        if (codex !== (event.event_type === "audit")) continue;
        const metadata = parseMetadata(event);
        if (codex) {
          const facts = codexObservationFacts(metadata, installation.agentId);
          if (facts === "malformed") malformedMatchingEvent = true;
          else if (facts) matching.push({ event, metadata: facts });
          continue;
        }
        if (!candidateTargetsAgent(metadata, installation.agentId)) continue;
        const parsed = hookActionEvidenceMetaSchema.safeParse(metadata);
        if (!parsed.success) {
          malformedMatchingEvent = true;
          continue;
        }
        if (parsed.data.provider !== installation.provider) continue;
        if (event.event_type !== expectedEvidenceType(parsed.data.sourceEventType)) {
          malformedMatchingEvent = true;
          continue;
        }
        matching.push({ event, metadata: parsed.data });
      }

      if (malformedMatchingEvent) reasons.add("HOOK_EVENT_METADATA_INVALID");
      const latest = matching.at(-1) ?? null;
      const encryptedEvidenceNeedsVault = !vaultStatus(workspace).unlocked
        && Boolean(tail?.blob_ref || latest?.event.blob_ref);
      if (encryptedEvidenceNeedsVault) {
        reasons.add("HOOK_EVIDENCE_UNAVAILABLE");
        return finalize({
          installation,
          reasons,
          evidence: { state: "unavailable", eventCount: matching.length, lastEvent: null },
        });
      }

      if (!tailValid()) reasons.add("HOOK_EVIDENCE_INTEGRITY_FAILED");

      if (!latest) {
        if (!malformedMatchingEvent) reasons.add("HOOK_EVENT_NOT_OBSERVED");
        return finalize({
          installation,
          reasons,
          evidence: {
            state: malformedMatchingEvent || reasons.has("HOOK_EVIDENCE_INTEGRITY_FAILED") ? "invalid" : "missing",
            eventCount: matching.length,
            lastEvent: null,
          },
        });
      }

      const latestIntegrity = verifyEvidenceEventIntegrity({
        ledger: reader,
        eventId: latest.event.id,
        requireReceipt: true,
        requireSealedSession: true,
      });
      if (!latestIntegrity.ok) reasons.add("HOOK_EVIDENCE_INTEGRITY_FAILED");
      const evidenceInvalid = malformedMatchingEvent || reasons.has("HOOK_EVIDENCE_INTEGRITY_FAILED");
      return finalize({
        installation,
        reasons,
        evidence: {
          state: evidenceInvalid ? "invalid" : "verified",
          eventCount: matching.length,
          lastEvent: evidenceInvalid ? null : {
            eventId: latest.event.id,
            eventHash: latest.event.event_hash,
            eventType: latest.metadata.sourceEventType,
            actionId: latest.metadata.actionId,
            observedAt: new Date(latest.event.ts).toISOString(),
            receiptId: latest.metadata.receipt_id,
            receiptSha256: latest.metadata.receipt_sha256,
            integrity: "verified",
          },
        },
      });
    } catch {
      reasons.add("HOOK_EVIDENCE_UNAVAILABLE");
      return finalize({
        installation,
        reasons,
        evidence: { state: "unavailable", eventCount: 0, lastEvent: null },
      });
    }
  }
}
