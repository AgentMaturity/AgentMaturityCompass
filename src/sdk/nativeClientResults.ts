/** What the native client returns for a turn and a verified session (re-exported from nativeAgentClient). */
import type { AgentRunVerification } from "../agent/runReport.js";
import type { NativeValidationResult } from "../agent/nativeValidation.js";
import type { ExecutionStatus } from "../execution/executionContract.js";
import type { JsonObject } from "./nativeWire.js";

/** @public */ export interface AMCNativeUpdate {
  readonly sessionId: string;
  /** Committed-block notifications from ACP, not provider token deltas or a verifier verdict. */
  readonly update: Readonly<JsonObject> & { readonly sessionUpdate: string };
}

/** @public */ export interface AMCNativeRunResult {
  readonly sessionId: string;
  readonly state: "completed";
  /** ACP end_turn also represents some lossy endings; inspect meta and verify evidence separately. */
  readonly stopReason: string;
  readonly text: string;
  readonly updates: readonly AMCNativeUpdate[];
  readonly meta: Readonly<JsonObject>;
  readonly verification: "not-verified";
  /** Present only after explicitly requested committed-page recovery; updates retain a bounded prefix. */
  readonly resynced?: true;
  readonly recovery?: { readonly cursor: string; readonly updatesComplete: false; readonly retainedUpdates: "bounded-prefix" };
  /** The execution phases the runtime reported for this turn (P2-13); evidence verification stays pending until verifySession. */
  readonly execution: ExecutionStatus | null;
  /** Public operator checks only; independent from turn completion and evidence verification. */
  readonly validation: NativeValidationResult;
}

/** @public */ export interface AMCNativeReceipt {
  readonly sessionId: string;
  readonly state: "verified";
  readonly scope: "workspace-key-consistency" | "externally-anchored";
  readonly report: AgentRunVerification;
  /** The phases the verifier reported, `evidence-verification: succeeded` included (P2-13). */
  readonly execution: ExecutionStatus;
}
