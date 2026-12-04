import { SessionHistoryRefused } from "./session/sessionHistoryReader.js";
import { isReproducedReplay, qualifyReplayResult, renderSessionReplayReceipt } from "./session/sessionReplayReceipt.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

export interface ReplayRequestOptions {
  readonly json?: boolean;
  readonly out?: string;
  readonly run?: boolean;
  readonly sourceWorkspace?: string;
  readonly expectMonitor?: string;
  readonly liveModel?: boolean;
  readonly trustList?: readonly string[];
  readonly trustRoot?: readonly string[];
  readonly allowSelfReported?: boolean;
}

function refuse(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

export async function runSessionReplayRequest(sessionId: string, opts: ReplayRequestOptions): Promise<void> {
  if (opts.liveModel) {
    return refuse("Live model comparison is not offered. A live model call is not a replay and costs money; recorded replay never contacts a model provider.");
  }
  if (!opts.run) return refuse("Replay options require --run.");
  if (opts.out !== undefined) return refuse("--out only applies to request reconstruction. Omit it when using --run.");
  if (!opts.sourceWorkspace?.trim()) return refuse("Run in a separate, initialized replay workspace. Name the source with --source-workspace.");
  if (opts.expectMonitor !== undefined && !/^[a-f0-9]{64}$/.test(opts.expectMonitor)) {
    return refuse("Provide the source monitor fingerprint with --expect-monitor. Use all 64 lowercase hexadecimal characters.");
  }
  const { replayNativeSession, ReplayDestinationRefused } = await import("./agent/nativeRecordedReplay.js");
  const { ReplaySourceRefused } = await import("./agent/replaySourceSnapshot.js");
  try {
    const receipt = await replayNativeSession({ workspace: opts.sourceWorkspace, sessionId,
      replayWorkspace: process.cwd(),
      ...(opts.expectMonitor === undefined ? {} : { expectedMonitorFingerprint: opts.expectMonitor }),
      ...(opts.trustList === undefined ? {} : { trustLists: opts.trustList }),
      ...(opts.trustRoot === undefined ? {} : { trustRoots: opts.trustRoot }),
      ...(opts.allowSelfReported ? { allowSelfReported: true } : {}) });
    const sourceAuthoritySelfReported = receipt.sourceAuthority?.kind === "self-reported";
    // HL-20: replay runs no shell, so a kept full output is not part of what it reproduced; say whether each is intact.
    const { fullCaptureObjects } = await import("./agent/recordedReplaySpill.js");
    const { readNativeSessionEvents } = await import("./session/readNativeSessionEvents.js");
    const fullCaptures = fullCaptureObjects(opts.sourceWorkspace, readNativeSessionEvents(opts.sourceWorkspace, sessionId));
    if (opts.json) console.log(JSON.stringify({ ...receipt,
      result: qualifyReplayResult(receipt.result, receipt.sourceAuthority), sourceAuthoritySelfReported, fullCaptures }, null, 2));
    else {
      console.log(escapeTerminalControls(`Replay session ${receipt.sessionId}.`));
      for (const line of renderSessionReplayReceipt(receipt)) console.log(escapeTerminalControls(line));
      for (const capture of fullCaptures.filter(entry => entry.status !== "intact")) {
        console.log(escapeTerminalControls(`The kept full output of call ${capture.callId} is ${capture.status === "missing" ? "missing" : `not intact (${capture.status})`}; the replay result does not cover it.`));
      }
    }
    const reproduced = isReproducedReplay(receipt.result);
    if (sourceAuthoritySelfReported) process.exitCode = reproduced ? 2 : 3;
    else if (!reproduced) process.exitCode = 1;
  } catch (error) {
    const tampered = error instanceof SessionHistoryRefused && error.code === "TAMPERED";
    const reason = tampered ? "Source evidence was altered or failed signature verification."
      : error instanceof ReplaySourceRefused || error instanceof ReplayDestinationRefused ? error.message
      : error instanceof SessionHistoryRefused ? `Source history refused (${error.code}).`
      : "Check that the source verifies and the separate replay workspace is initialized and unlocked.";
    if (opts.json) {
      console.log(JSON.stringify({ result: tampered ? "tampered source" : "cannot replay", reason }, null, 2));
      process.exitCode = 1;
    } else refuse(escapeTerminalControls(`${tampered ? "Tampered source." : "Cannot replay."} ${reason}`));
  }
}
