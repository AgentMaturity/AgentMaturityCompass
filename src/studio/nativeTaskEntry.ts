import type { sessionReceipts } from "../execution/executionStatus.js";
import type { AMCNativeClient, AMCNativeSession, AMCNativeTurn } from "../sdk/nativeAgentClient.js";
import type { BackgroundCommand } from "../agent/nativeBackground.js";
import type { NativeTaskState, NativeTaskView } from "./nativeTaskTypes.js";
import type { ChatTimes } from "./chatTimes.js";
import type { LiveWords } from "./nativeTaskLive.js";
import type { FirstWords } from "./nativeTaskNames.js";
import type { ChatWay } from "./chatWay.js";
import type { Withdrawal } from "./nativeResidency.js";
import type { NativeTaskProjection } from "./nativeTaskProjection.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";

/** An in-memory handle. Signed descriptors and authenticated history remain authoritative after restart. */
export interface Entry {
  descriptor: NativeTaskDescriptor; state: NativeTaskState; error: string | null;
  client?: AMCNativeClient; session?: AMCNativeSession; turn?: AMCNativeTurn; work?: Promise<void>;
  /** The way that the next start of the program has to have, and the one that the running program was started with. */
  wayWanted?: ChatWay | "usual"; wayRunning?: ChatWay | "usual";
  /** Address and name of the key that its program began with. */
  place?: string;
  planStopsAt?: number; forgetPlan?: () => void;
  silence?: string; near?: import("./nativeTaskNear.js").NativeTaskNear;
  /** Tool programs of the chat that did not start with the running program. */
  mcpOut?: readonly string[];
  /** The running program started without signed instructions of its agent, because AMC could not use them. */
  rulesOut?: boolean;
  writerAtDispatch?: NativeTaskProjection["writer"];
  exitedWriter?: NativeTaskProjection["writer"];
  checkingStart?: boolean;
  preparation?: Promise<void>; runtimeStartedAt: number; times: ChatTimes;
  /** P1-67: the lease this process minted for its runtime, until it is revoked (another process may record a newer one). */
  leaseId?: string;
  /** Only the Studio instance holding this claim may start a leased runtime for this task. */
  releaseLeaseClaim?: () => void;
  /** P2-25: the delegation chain that lease binds, for the session detail; absent for a v1 lease. */
  delegationChainDigest?: string;
  startupCancelled: boolean; startupAbort: AbortController;
  validationPriorTurn?: number | null;
  projection?: NativeTaskProjection; projectionError?: string; tooLong?: boolean; projectionAt: number; touchedAt: number; withdrawal?: Withdrawal;
  /** P0-62: when reads began to be refused because another writer moved the store during the read (CHANGED). */
  changedSince?: number;
  verificationStoreHead?: string;
  pinOnlyMessage?: string;
  verification: NativeTaskView["verification"]; verificationScope?: NativeTaskView["verificationScope"]; finishing?: Promise<void>;
  /** What became of the background commands when AMC ended the program of this quiet chat. `gaveWay`: those that ran until another chat needed the place. */
  background?: { readonly commands: readonly BackgroundCommand[]; readonly gaveWay?: readonly string[] };
  /** Where the chat's automatic name comes from, as of the last look. */
  words?: FirstWords;
  /** The words of the answer that is being written, for the chat's open pages. */
  readonly live: LiveWords;
  /** Process closure is distinct from a successful signed session handover. */
  processCleanupConfirmed?: boolean;
  /** P2-13: verified receipt states read with the projection, and whether a start or fork was refused before any session. */
  receipts?: ReturnType<typeof sessionReceipts>; admissionRefused?: boolean;
}
