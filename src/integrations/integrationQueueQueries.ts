import { resolve } from "node:path";
import { writeIntegrationQueueExport } from "./integrationJournalProtocol.js";
import { openIntegrationQueueDb } from "./integrationQueueDb.js";
import type { WebhookDeliveryReceipt } from "./webhookDelivery.js";
import type {
  IntegrationQueueDeliveryStatus, IntegrationQueueRow, IntegrationQueueState, IntegrationQueueStats, QueuedIntegrationDelivery
} from "./integrationDeliveryQueue.js";

function parseWebhookReceipt(raw: string | null): WebhookDeliveryReceipt | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as WebhookDeliveryReceipt;
  } catch {
    return null;
  }
}

function mapQueuedDelivery(row: IntegrationQueueRow): QueuedIntegrationDelivery {
  return {
    queueId: row.queue_id,
    channelId: row.channel_id,
    channelType: row.channel_type,
    eventName: row.event_name,
    agentId: row.agent_id,
    payloadSha256: row.payload_sha256,
    orderedSequence: typeof row.ordered_sequence === "number" ? row.ordered_sequence : null,
    seq: row.seq,
    state: row.state,
    attemptRound: row.attempt_round,
    maxRounds: row.max_rounds,
    createdTs: row.created_ts,
    nextAttemptTs: row.next_attempt_ts
  };
}

export function mapDeliveryStatus(row: IntegrationQueueRow): IntegrationQueueDeliveryStatus {
  return {
    ...mapQueuedDelivery(row),
    lastError: row.last_error,
    lastHttpStatus: typeof row.last_http_status === "number" ? row.last_http_status : null,
    deliveredTs: typeof row.delivered_ts === "number" ? row.delivered_ts : null,
    deadLetterTs: typeof row.dead_letter_ts === "number" ? row.dead_letter_ts : null,
    eventId: row.event_id,
    receiptId: row.receipt_id,
    receipt: row.receipt,
    deliveryReceipt: parseWebhookReceipt(row.delivery_receipt_json),
    finalizedTs: typeof row.finalized_ts === "number" ? row.finalized_ts : null
  };
}

export function getIntegrationDeliveryStatusByQueueId(
  workspace: string,
  queueId: string
): IntegrationQueueDeliveryStatus | null {
  const db = openIntegrationQueueDb(workspace);
  try {
    const row = db
      .prepare("SELECT * FROM integration_delivery_queue WHERE queue_id = ? LIMIT 1")
      .get(queueId) as IntegrationQueueRow | undefined;
    return row ? mapDeliveryStatus(row) : null;
  } finally {
    db.close();
  }
}

export function getIntegrationDeliveryStatusByQueueIds(
  workspace: string,
  queueIds: string[]
): IntegrationQueueDeliveryStatus[] {
  if (queueIds.length === 0) {
    return [];
  }
  const db = openIntegrationQueueDb(workspace);
  try {
    const placeholders = queueIds.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT * FROM integration_delivery_queue WHERE queue_id IN (${placeholders}) ORDER BY seq ASC`
      )
      .all(...queueIds) as IntegrationQueueRow[];
    return rows.map((row) => mapDeliveryStatus(row));
  } finally {
    db.close();
  }
}

export function integrationQueueStats(workspace: string): IntegrationQueueStats {
  const db = openIntegrationQueueDb(workspace);
  try {
    const counts = db
      .prepare(
        "SELECT state, COUNT(*) AS count FROM integration_delivery_queue GROUP BY state"
      )
      .all() as Array<{ state: IntegrationQueueState; count: number }>;

    const pending = counts.find((row) => row.state === "PENDING")?.count ?? 0;
    const delivered = counts.find((row) => row.state === "DELIVERED")?.count ?? 0;
    const deadLetter = counts.find((row) => row.state === "DEAD_LETTER")?.count ?? 0;

    const oldestPending = db
      .prepare(
        "SELECT MIN(created_ts) AS ts FROM integration_delivery_queue WHERE state = 'PENDING'"
      )
      .get() as { ts: number | null };
    const newestDeadLetter = db
      .prepare(
        "SELECT MAX(dead_letter_ts) AS ts FROM integration_delivery_queue WHERE state = 'DEAD_LETTER'"
      )
      .get() as { ts: number | null };

    return {
      pending,
      delivered,
      deadLetter,
      oldestPendingTs: typeof oldestPending.ts === "number" ? oldestPending.ts : null,
      newestDeadLetterTs: typeof newestDeadLetter.ts === "number" ? newestDeadLetter.ts : null
    };
  } finally {
    db.close();
  }
}

export function listDueIntegrationChannelIds(params: {
  workspace: string;
  nowTs?: number;
  limit?: number;
}): string[] {
  const nowTs = params.nowTs ?? Date.now();
  const limit = Math.max(1, Math.min(500, Math.floor(params.limit ?? 100)));
  const db = openIntegrationQueueDb(params.workspace);
  try {
    const rows = db.prepare(
      `SELECT channel_id, MIN(seq) AS first_seq
       FROM integration_delivery_queue
       WHERE state = 'PENDING' AND next_attempt_ts <= ?
       GROUP BY channel_id
       ORDER BY first_seq ASC
       LIMIT ?`
    ).all(nowTs, limit) as Array<{ channel_id: string }>;
    return rows.map((row) => row.channel_id);
  } finally {
    db.close();
  }
}

export function listIntegrationDeliveriesNeedingFinalization(
  workspace: string,
  limit = 500
): IntegrationQueueDeliveryStatus[] {
  const bounded = Math.max(1, Math.min(5_000, Math.floor(limit)));
  const db = openIntegrationQueueDb(workspace);
  try {
    const rows = db.prepare(
      `SELECT * FROM integration_delivery_queue
       WHERE state IN ('DELIVERED', 'DEAD_LETTER') AND finalized_ts IS NULL
       ORDER BY seq ASC
       LIMIT ?`
    ).all(bounded) as IntegrationQueueRow[];
    return rows.map((row) => mapDeliveryStatus(row));
  } finally {
    db.close();
  }
}

export function listIntegrationDeadLetters(
  workspace: string,
  options?: { channelId?: string; limit?: number }
): IntegrationQueueDeliveryStatus[] {
  const limit = Math.max(1, Math.min(500, Math.floor(options?.limit ?? 100)));
  const db = openIntegrationQueueDb(workspace);
  try {
    const rows = options?.channelId
      ? (db
          .prepare(
            `SELECT * FROM integration_delivery_queue
             WHERE state = 'DEAD_LETTER' AND channel_id = ?
             ORDER BY dead_letter_ts DESC, seq DESC
             LIMIT ?`
          )
          .all(options.channelId, limit) as IntegrationQueueRow[])
      : (db
          .prepare(
            `SELECT * FROM integration_delivery_queue
             WHERE state = 'DEAD_LETTER'
             ORDER BY dead_letter_ts DESC, seq DESC
             LIMIT ?`
          )
          .all(limit) as IntegrationQueueRow[]);
    return rows.map((row) => mapDeliveryStatus(row));
  } finally {
    db.close();
  }
}

export function exportIntegrationDeliverySnapshot(params: {
  workspace: string;
  outFile: string;
  includeDelivered?: boolean;
  includePending?: boolean;
  includeDeadLetters?: boolean;
  limit?: number;
}): {
  outFile: string;
  exportedCount: number;
  generatedTs: number;
} {
  const includeDelivered = params.includeDelivered ?? false;
  const includePending = params.includePending ?? true;
  const includeDeadLetters = params.includeDeadLetters ?? true;
  const limit = Math.max(1, Math.min(10_000, Math.floor(params.limit ?? 2_000)));

  const states: IntegrationQueueState[] = [];
  if (includePending) states.push("PENDING");
  if (includeDelivered) states.push("DELIVERED");
  if (includeDeadLetters) states.push("DEAD_LETTER");
  if (states.length === 0) {
    throw new Error("at least one state must be included for export");
  }

  const db = openIntegrationQueueDb(params.workspace);
  try {
    const placeholders = states.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT * FROM integration_delivery_queue
         WHERE state IN (${placeholders})
         ORDER BY seq ASC
         LIMIT ?`
      )
      .all(...states, limit) as IntegrationQueueRow[];

    const counts = db
      .prepare(
        "SELECT state, COUNT(*) AS count FROM integration_delivery_queue GROUP BY state"
      )
      .all() as Array<{ state: IntegrationQueueState; count: number }>;
    const oldestPending = db
      .prepare(
        "SELECT MIN(created_ts) AS ts FROM integration_delivery_queue WHERE state = 'PENDING'"
      )
      .get() as { ts: number | null };
    const newestDeadLetter = db
      .prepare(
        "SELECT MAX(dead_letter_ts) AS ts FROM integration_delivery_queue WHERE state = 'DEAD_LETTER'"
      )
      .get() as { ts: number | null };
    const stats: IntegrationQueueStats = {
      pending: counts.find((row) => row.state === "PENDING")?.count ?? 0,
      delivered: counts.find((row) => row.state === "DELIVERED")?.count ?? 0,
      deadLetter: counts.find((row) => row.state === "DEAD_LETTER")?.count ?? 0,
      oldestPendingTs: typeof oldestPending.ts === "number" ? oldestPending.ts : null,
      newestDeadLetterTs: typeof newestDeadLetter.ts === "number" ? newestDeadLetter.ts : null
    };

    const payload = {
      v: 1,
      generatedTs: Date.now(),
      workspace: params.workspace,
      stats,
      items: rows.map((row) => mapDeliveryStatus(row))
    };

    const outFile = resolve(params.workspace, params.outFile);
    const body = JSON.stringify(payload, null, 2);
    // Existing arbitrary export destinations can alias a journal; every export cooperates with the same file lock.
    writeIntegrationQueueExport(params.workspace, outFile, body);

    return {
      outFile,
      exportedCount: rows.length,
      generatedTs: payload.generatedTs
    };
  } finally {
    db.close();
  }
}
