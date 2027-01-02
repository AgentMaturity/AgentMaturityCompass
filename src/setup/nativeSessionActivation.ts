import { excludeFromLiveTraffic } from "../budgets/measuredUsage.js";
import { eventMeta } from "../claims/evidenceProvenance.js";
import { STUB_PROVIDER_ID } from "../agent/stubProvider.js";
import { storeKey } from "../evidence/sessionAudit.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { summarizeNativeSessions } from "../session/latestSession.js";
import { loadListableSessionHistory } from "../session/sessionEventHistory.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import type { EvidenceEvent } from "../types.js";

/** A sealed turn of one native session, read from a history that passed its checks. */
export interface NativeSessionProof {
  readonly sessionId: string;
  readonly sealEventId: string;
  readonly sealEventHash: string;
  readonly observedAt: number;
  /** A verified request row of the sealed turn names the stand-in model's provider. */
  readonly standIn: boolean;
}

function providerOf(row: EvidenceEvent): unknown {
  try { return (JSON.parse(row.meta_json) as { providerId?: unknown }).providerId; } catch { return null; }
}

/**
 * The earliest sealed turn (in append order) of a native session recorded for `agentId`, from the same verified history
 * the console's Agent sessions list reads. Native session rows carry no ledger receipt; the proof is the seal row in a
 * history whose hash chain and writer signatures verified. Only a turn that ended complete and holds a model step counts:
 * every turn exit seals, so a failed or cancelled task would otherwise count as an action. A session that cannot be read
 * is already left out of the history by the reader. A history that fails its checks throws `SessionHistoryRefused`.
 */
export function firstSealedNativeTurn(workspace: string, agentId: string): NativeSessionProof | null {
  // ponytail: the synchronous reader cannot read a Postgres session store, so such a workspace has no session proof
  // here (nothing advances, nothing blocks); read it through the async store if Postgres workspaces need this step.
  const backend = resolveSessionStoreBackend(workspace);
  if (backend === "postgres") return null;
  // The whole history is verified on each read, so a result is reused until the store's files change, as the
  // Agent sessions list does. A refusal is never kept: it throws before anything is stored.
  const key = storeKey(workspace);
  const id = `${workspace}\0${backend}\0${agentId}`;
  const kept = proofs.get(id);
  if (kept !== undefined && kept.key === key) return kept.proof;
  const proof = readFirstSealedNativeTurn(workspace, agentId);
  proofs.set(id, { key, proof });
  return proof;
}

const proofs = new Map<string, { readonly key: string; readonly proof: NativeSessionProof | null }>();

function readFirstSealedNativeTurn(workspace: string, agentId: string): NativeSessionProof | null {
  const { history } = loadListableSessionHistory(workspace);
  const mine = new Set(summarizeNativeSessions(workspace, agentId, history)
    .filter((session) => session.source === "native" && session.agentId === agentId)
    .map((session) => session.sessionId));
  // The rows of each session's open turn, so the seal can be matched to what that turn did.
  const openTurn = new Map<string, EvidenceEvent[]>();
  for (const row of history.events) {
    if (!mine.has(row.session_id)) continue;
    if (row.event_type === "turn/start") {
      openTurn.set(row.session_id, []);
      continue;
    }
    const rows = openTurn.get(row.session_id);
    if (rows === undefined) continue;
    if (row.event_type !== "turn/seal") {
      rows.push(row);
      continue;
    }
    openTurn.delete(row.session_id);
    const completed = rows.some((turnRow) => turnRow.event_type === "turn/end" && readTurnEndMeta(turnRow.meta_json)?.reason === "complete");
    const stepped = rows.some((turnRow) => turnRow.event_type === "step/start" || turnRow.event_type === "request/header");
    if (!completed || !stepped || rows.some(event => excludeFromLiveTraffic(event, eventMeta(event)))) continue;
    return { sessionId: row.session_id, sealEventId: row.id, sealEventHash: row.event_hash, observedAt: row.ts,
      standIn: rows.some((turnRow) => turnRow.event_type === "request/header" && providerOf(turnRow) === STUB_PROVIDER_ID) };
  }
  return null;
}
