import { verifyChainIn } from "../actions/actionJournal.js";
import { verifyFileProof } from "../attest/fileCheck.js";
import { readReplyCheck, signedResult } from "../attest/replyLedger.js";
import { verifyReplyCheck, verifyRunManifest } from "../attest/runManifestVerification.js";
import { readVerifiedSessionSlice } from "../evidence/sessionExport.js";
import { receiptStateForDisplay } from "../execution/executionContract.js";
import { assertKeyUsableNow, getPurposeKeyHistory } from "../keys/signingKeys.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { issuanceContext } from "../ledger/issuanceVerification.js";
import type { Ledger } from "../ledger/ledger.js";
import { readEventPayload } from "../session/eventPayload.js";
import { queueForReport } from "../studio/taskQueueStore.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent, OutcomeEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { outcomeTrustTier } from "./outcomeScoring.js";

interface CheckedWork {
  eventId: string;
  source: "sample" | "model";
  scope: "reply-text" | "file-digests";
  status: "passed" | "did-not-pass";
  possibleClaim: boolean;
  actionEventIds: string[];
  recordedAt: number;
}
interface ActionRow {
  eventId: string;
  state: string;
  trust: "OBSERVED" | "SELF_REPORTED";
}
export interface ReportEvidence {
  observedWork: {
    status: "none" | "checked" | "unavailable";
    unlinkedEventIds?: string[];
    model: { passed: number; didNotPass: number } | null;
    sample: { passed: number; didNotPass: number } | null;
    verdicts: CheckedWork[];
    actions: ActionRow[];
    actionCounts: Record<string, number> | null;
  };
  reportedInputs: Array<{ eventId: string; metricId: string; source: string; trust: "SELF_REPORTED" }>;
}

const invalid = (): never => { throw new Error("Could not confirm a signed work record."); };
type Reader = { ledger: Ledger; trust: TrustContext; agentId: string };

function checkedReply({ ledger, trust, agentId }: Reader, event: EvidenceEvent) {
  const { workspace } = ledger;
  const data = readEventPayload(workspace, event, { maxBytes: 256 * 1024 });
  if (data.status !== "ok" || sha256Hex(data.bytes) !== event.payload_sha256) return invalid();
  const { manifest, proof } = signedResult.parse(JSON.parse(data.bytes.toString("utf8")));
  const pin = sha256Hex(manifest.publicKeyPem);
  if (!getPurposeKeyHistory(workspace, "artifact-seal").includes(manifest.publicKeyPem)) return invalid();
  assertKeyUsableNow(workspace, "artifact-seal", pin, "file");
  const run = verifyRunManifest(manifest, pin);
  const trial = run.trial;
  if (!trial?.check?.proof || canonicalize(trial.check.proof) !== canonicalize(proof) ||
      event.session_id !== "reply-check-result-" + trial.reviewDigest) return invalid();
  if (run.identity.agentId !== agentId) return null;
  const saved = readReplyCheck(workspace, trust, trial.reviewDigest, trial.check.setup.checksDigest);
  if (!saved.recordedManifest || canonicalize(saved.recordedManifest) !== canonicalize(manifest) ||
      canonicalize(trial.check) !== canonicalize(saved.check)) return invalid();
  const row = ledger.db.prepare("SELECT session_id FROM evidence_events WHERE event_hash=? AND event_type='session/close'").get(run.sealEventHash) as
    { session_id: string } | undefined;
  if (!row || sha256Hex(row.session_id) !== run.sessionSha256) return invalid();
  const { descriptor } = readVerifiedSessionSlice({ workspace, sessionId: row.session_id, trust, expectedMonitorFingerprint: run.monitorFingerprint });
  if (descriptor.sessionMerkleRoot !== run.sessionRoot || descriptor.agentId !== agentId) return invalid();
  const result = verifyReplyCheck(run, pin);
  if (!result || result.recordedAt > event.ts) return invalid();
  return verdictRow(event, trial.connection === "sample", result);
}

function checkedFiles({ ledger, trust, agentId }: Reader, event: EvidenceEvent) {
  const id = /^task-queue-([a-f0-9]{64})-\d+$/u.exec(event.session_id)?.[1];
  if (!id) return invalid();
  const head = queueForReport(ledger, id, agentId);
  if (!head) return null;
  if (!head.proof || !head.sessionId || !head.verifier || head.eventId !== event.id) return invalid();
  if (head.unlinked) return "unlinked" as const;
  const pin = head.verifier.artifactFingerprint;
  if (!getPurposeKeyHistory(ledger.workspace, "artifact-seal").some(key => sha256Hex(key) === pin)) return invalid();
  assertKeyUsableNow(ledger.workspace, "artifact-seal", pin, "file");
  const { descriptor } = readVerifiedSessionSlice({ workspace: ledger.workspace, sessionId: head.sessionId, trust,
    expectedMonitorFingerprint: head.verifier.monitorFingerprint });
  if (descriptor.agentId !== agentId) return invalid();
  const result = verifyFileProof(head.verifier, head.proof, head.sessionId, event.ts);
  return verdictRow(event, head.admission.input.provider === "stub", result);
}

function verdictRow(event: EvidenceEvent, sample: boolean,
  result: Pick<CheckedWork, "scope" | "status" | "recordedAt"> & { claimed: boolean; actionEventIds?: string[] }): CheckedWork {
  return { eventId: event.id, source: sample ? "sample" : "model", scope: result.scope, status: result.status,
    recordedAt: result.recordedAt, possibleClaim: result.claimed, actionEventIds: result.actionEventIds ?? [] };
}

export function reportedInputs(events: OutcomeEvent[]): ReportEvidence["reportedInputs"] {
  return events.filter(row => outcomeTrustTier(row) === "SELF_REPORTED")
    .map(row => ({ eventId: row.outcome_event_id, metricId: row.metric_id, source: row.source, trust: "SELF_REPORTED" }));
}

/** One final journal state per execution in this window. Never count the requested and started rows as more actions.
 * The caller independently requires a clean pinned ledger before signing and repeats this read after an async wait. */
export function observedWork(ledger: Ledger, agentId: string, events: EvidenceEvent[]): ReportEvidence["observedWork"] {
  const verdicts: CheckedWork[] = [];
  const actions: ActionRow[] = [];
  const latest = new Map<string, EvidenceEvent>();
  const unlinkedEventIds: string[] = [];
  const unavailable = { status: "unavailable" as const, model: null, sample: null, verdicts: [], actionCounts: null, actions: [] };
  try {
    const { trust } = issuanceContext(ledger.workspace);
    const reader = { ledger, agentId, trust };
    for (const event of events) {
      if (event.event_type !== "audit") continue;
      const meta = JSON.parse(evidenceWithOpenedMetadata(ledger.workspace, event, true).meta_json) as Record<string, unknown>;
      if (meta.auditType === "ACTION_STATE" && meta.agentId === agentId && typeof meta.executionId === "string")
        latest.set(meta.executionId, event);
      if (meta.auditType !== "COMPLETION_VERDICT") continue;
      const row = event.session_id.startsWith("reply-check-") ? checkedReply(reader, event) : checkedFiles(reader, event);
      if (row === "unlinked") unlinkedEventIds.push(event.id);
      else if (row) verdicts.push(row);
    }
    if (unlinkedEventIds.length) return { ...unavailable, unlinkedEventIds };
    const actionCounts: Record<string, number> = {};
    for (const [executionId, event] of latest) {
      const chain = verifyChainIn(ledger, executionId, { trust });
      const meta = JSON.parse(evidenceWithOpenedMetadata(ledger.workspace, event, true).meta_json) as Record<string, unknown>;
      const receipt = typeof meta.seq === "number" ? chain.receipts[meta.seq] : undefined;
      if (!chain.ok || !receipt || receipt.agentId !== agentId) return invalid();
      const row = ledger.db.prepare("SELECT evidence_event_id FROM action_transitions WHERE execution_id=? AND seq=?")
        .get(executionId, receipt.seq) as { evidence_event_id: string } | undefined;
      if (row?.evidence_event_id !== event.id) return invalid();
      const typed = chain.receipts.some(r => r.seq <= receipt.seq && r.resolution === "operator");
      const state = receiptStateForDisplay(receipt);
      actions.push({ eventId: event.id, state, trust: typed ? "SELF_REPORTED" : "OBSERVED" });
      const group = typed ? "self_reported" : state;
      actionCounts[group] = (actionCounts[group] ?? 0) + 1;
    }
    const totals = (source: CheckedWork["source"]) => ({
      passed: verdicts.filter(v => v.source === source && v.status === "passed").length,
      didNotPass: verdicts.filter(v => v.source === source && v.status === "did-not-pass").length
    });
    return { status: verdicts.length || actions.length ? "checked" : "none",
      model: totals("model"), sample: totals("sample"), verdicts, actionCounts, actions };
  } catch {
    // Never turn a missing signature, unreadable record or a stale report into a count of zero.
    return unavailable;
  }
}

/** Preserve the exact label in signed JSON. Render supplied Markdown as one plain line. */
export function reportText(value: string): string {
  return value.replace(/\s+/gu, " ").replace(/[\\&<>`[\]*_~|]/gu, char => `&#${char.charCodeAt(0)};`);
}

export function renderWork(report: Partial<ReportEvidence>): string[] {
  const work = report.observedWork;
  if (!work) return [];
  const lines = ["## Checked work", ""];
  for (const id of work.unlinkedEventIds ?? []) lines.push(`Earlier file check without linked reads · record \`${id}\``);
  if (!work.model || !work.sample || !work.actionCounts)
    lines.push("AMC could not verify all the selected records. Counts are unavailable.");
  else if (work.status === "none") lines.push("No signed checker decisions or action receipts were recorded in this period.");
  else {
    lines.push("Each decision covers the checks selected for one run. It cannot establish business value or regulatory compliance.",
      "", `- Model runs · ${work.model.passed} passed, ${work.model.didNotPass} did not pass`,
      `- Sample runs · ${work.sample.passed} passed, ${work.sample.didNotPass} did not pass`, "");
    for (const v of work.verdicts) {
      lines.push(`- ${v.source} · ${v.scope} · ${v.status} · record \`${v.eventId}\``);
      for (const id of v.actionEventIds) lines.push(`  - Linked read \`${id}\``);
    }
    if (work.actions.length) {
      lines.push("", "### Journaled actions", "The last receipt per action in this period includes actions from tests.", "");
      for (const [state, count] of Object.entries(work.actionCounts)) lines.push(`- ${state} · ${count}`);
      for (const row of work.actions) lines.push(`- ${row.state} · ${row.trust} · record \`${row.eventId}\``);
    }
  }
  if (report.reportedInputs?.length) {
    lines.push("", "### Self-reported values", "These values came from people or integrations. AMC did not measure them.", "");
    for (const row of report.reportedInputs) lines.push(`- ${reportText(row.metricId)} · ${reportText(row.source)} · SELF_REPORTED · record \`${row.eventId}\``);
  }
  return [...lines, ""];
}
