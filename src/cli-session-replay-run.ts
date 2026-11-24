import { SessionHistoryRefused } from "./session/sessionHistoryReader.js";
import { renderSessionReplayReceipt } from "./session/sessionReplayReceipt.js";
import { escapeTerminalControls } from "./utils/terminalEscape.js";

export interface ReplayRequestOptions {
  readonly json?: boolean;
  readonly out?: string;
  readonly run?: boolean;
  readonly sourceWorkspace?: string;
  readonly expectMonitor?: string;
  readonly liveModel?: boolean;
}

function refuse(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

export async function runSessionReplayRequest(sessionId: string, opts: ReplayRequestOptions): Promise<void> {
  if (!opts.run) return refuse("Replay options require --run.");
  if (opts.liveModel) return refuse("Live model comparison is unavailable. Recorded replay never contacts a model provider.");
  if (opts.out !== undefined) return refuse("--out only applies to request reconstruction. Omit it when using --run.");
  if (!opts.sourceWorkspace?.trim()) return refuse("Run in a separate, initialized replay workspace. Name the source with --source-workspace.");
  if (!opts.expectMonitor || !/^[a-f0-9]{64}$/.test(opts.expectMonitor)) {
    return refuse("Provide the source monitor fingerprint with --expect-monitor. Use all 64 lowercase hexadecimal characters.");
  }
  const { replayNativeSession } = await import("./agent/nativeRecordedReplay.js");
  try {
    const receipt = await replayNativeSession({ workspace: opts.sourceWorkspace, sessionId,
      replayWorkspace: process.cwd(), expectedMonitorFingerprint: opts.expectMonitor });
    if (opts.json) console.log(JSON.stringify(receipt, null, 2));
    else {
      console.log(escapeTerminalControls(`Replay session ${receipt.sessionId}.`));
      for (const line of renderSessionReplayReceipt(receipt)) console.log(escapeTerminalControls(line));
    }
    if (receipt.result !== "reproduced") process.exitCode = 1;
  } catch (error) {
    const reason = error instanceof SessionHistoryRefused ? `Source history refused (${error.code}).`
      : "Check that the source verifies and the separate replay workspace is initialized and unlocked.";
    if (opts.json) {
      console.log(JSON.stringify({ result: "cannot replay", reason }, null, 2));
      process.exitCode = 1;
    } else refuse(`Cannot replay. ${reason}`);
  }
}
