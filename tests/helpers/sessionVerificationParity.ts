// Both entry points share checks. Parity alone cannot detect a check removed from their shared implementation.
import { expect } from "vitest";
import { openLedger } from "../../src/ledger/ledger.js";
import {
  beginStoredSessionMetadataVerification, verifyStoredSessionEventMetadata, type StoredSessionVerifyOptions,
  type StoredSessionVerifyResult
} from "../../src/persistence/sessionStoreVerification.js";
import type { EvidenceEvent } from "../../src/types.js";

/** Give both entry points the same full fixture and compare every finding in its original order. */
export function expectStoredMetadataParity(
  workspace: string, windows: readonly (readonly EvidenceEvent[])[], options: StoredSessionVerifyOptions = {},
  expected?: StoredSessionVerifyResult
): StoredSessionVerifyResult {
  const { sessionRecords, ...streamOptions } = options;
  const seen = new Set<string>();
  const stream = beginStoredSessionMetadataVerification(workspace, { ...streamOptions, requireSessionRecords: sessionRecords !== undefined }, id => {
    const duplicate = seen.has(id);
    seen.add(id);
    return duplicate;
  });
  for (const window of windows) for (const row of window) stream.visitEvent(row);
  for (const record of sessionRecords ?? []) stream.visitSessionRecord(record);
  const streamed = stream.finish(visit => { for (const window of windows) for (const row of window) visit(row); });
  const array = verifyStoredSessionEventMetadata(workspace, windows.flat(), options);
  if (expected !== undefined) {
    expect.soft(array, "array verdict").toEqual(expected);
    expect.soft(streamed, "streamed verdict").toEqual(expected);
  } else {
    expect(streamed).toEqual(array);
  }
  return streamed;
}

/** Compare backend-neutral metadata on the same SQLite evidence used by the independent ledger verdict. */
export function expectSqliteMetadataParity(workspace: string): void {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    expectStoredMetadataParity(workspace, ledger.getAllEvents().map(row => [row]), { sessionRecords: ledger.getAllSessions() });
  } finally { ledger.close(); }
}
