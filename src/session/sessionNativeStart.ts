import { realpathSync } from "node:fs";
import { verifyNativeSessionStart } from "../ledger/ledgerVerification.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { verifyJsonlNativeStartHistory } from "./sessionEventHistory.js";
import { sessionResumeNotice, type SessionResumeNotice } from "./sessionOrphanDisposition.js";

interface NativeStart {
  readonly workspace: string;
  readonly backend: "sqlite" | "jsonl";
  readonly sessionId: string;
  notice?: SessionResumeNotice;
}

// Only the native-start factory can bind an exact identity to a store preflight.
const preflights = new WeakMap<() => void, NativeStart>();

export function bindNativeStart(workspace: string, backend: NativeStart["backend"], sessionId: string) {
  const binding: NativeStart = { workspace: realpathSync(workspace), backend, sessionId };
  const beforeWriterOpen = () => {
    // JSONL checks the authenticated snapshot passed by its writer under lock.
    if (backend !== "sqlite") return;
    const { chain, sessions } = verifyNativeSessionStart(binding.workspace);
    if (!chain.ok) throw new Error("Native session start refused: existing history failed authentication.");
    const notice = sessionResumeNotice(sessions.orphans ?? []);
    if (notice !== undefined) binding.notice = notice;
  };
  preflights.set(beforeWriterOpen, binding);
  return { beforeWriterOpen, readNotice: () => binding.notice };
}

function preflightFor(workspace: string, backend: NativeStart["backend"], callback: (() => void) | undefined): NativeStart | undefined {
  const binding = callback === undefined ? undefined : preflights.get(callback);
  if (binding && (binding.backend !== backend || realpathSync(workspace) !== binding.workspace)) {
    throw new Error("The native session start preflight belongs to a different workspace store.");
  }
  return binding;
}

export function nativeStartTarget(workspace: string, backend: NativeStart["backend"], callback: (() => void) | undefined): string | undefined {
  return preflightFor(workspace, backend, callback)?.sessionId;
}

export function authenticateJsonlNativeStart(workspace: string, callback: (() => void) | undefined,
  events: readonly EvidenceEvent[], records: readonly SessionRecord[]): boolean {
  const binding = preflightFor(workspace, "jsonl", callback);
  if (binding === undefined) return false;
  if (events.length === 0 && records.length === 0) return true;
  const findings = verifyJsonlNativeStartHistory(workspace, binding.sessionId, events, records, workspaceSelfTrust(workspace));
  const notice = sessionResumeNotice(findings);
  if (notice !== undefined) binding.notice = notice;
  return true;
}

