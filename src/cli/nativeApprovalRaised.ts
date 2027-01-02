import chalk from "chalk";
import type { ApprovalSeamInit } from "../approvals/seam/approvalSeam.js";
import { harnessCheckLabel } from "../agent/nativeValidation.js";
import type { AgentLoopCliIo } from "../cli-agent-options.js";
import { nativeApprovalInstructions } from "../setup/nativeApprovalInstructions.js";
import { describeReportedCall, reportedCallFor } from "../setup/nativeApprovalPreview.js";

/**
 * What `agent-loop run` does when its approval gate raises a question (moved out of cli-agent-commands.ts unchanged,
 * so that file keeps room under its cap): under native chat, hand the request to the chat over IPC (cancelling the turn
 * when the channel is gone); otherwise print the authenticated, digest-bound review instructions.
 */
export function nativeApprovalRaised(opts: { readonly interactiveApprovals?: boolean }, io: AgentLoopCliIo, agentId: string): NonNullable<ApprovalSeamInit["onRaised"]> {
  return (event) => {
    if (opts.interactiveApprovals) {
      if (typeof process.send !== "function" || !process.connected) {
        io.error("The native approval channel disconnected; cancelling this turn."); process.emit("SIGINT"); return;
      }
      try { process.send({ type: "amc/native-approval-raised", v: 1, agentId,
          approvalId: event.approvalId, approvalRequestId: event.approvalRequestId, ...harnessCheckLabel(event.toolCallId), ...(event.helper === undefined ? {} : { helper: event.helper }), ...reportedCallFor(event) }, error => {
          if (error) { io.error("Could not deliver the actual approval request to native chat; cancelling this turn."); process.emit("SIGINT"); }
        });
      } catch { io.error("Native approval IPC failed; cancelling this turn."); process.emit("SIGINT"); }
      return;
    }
    if (event.toolName === "mcp_sampling") {
      const { call } = reportedCallFor(event);
      if (call !== undefined) {
        const preview = describeReportedCall(process.cwd(), call);
        if (preview.complete) for (const line of [preview.title, ...preview.lines]) io.error(line);
      }
    }
    if (event.helper !== undefined) io.error(`The helper "${event.helper}" asks for this.`);
    // Use the same authenticated/digest-bound decision path as
    // native chat, not the legacy self-supplied reviewer mode.
    io.error(chalk.yellow(nativeApprovalInstructions({ workspace: process.cwd(), agentId,
      approvalId: event.approvalId, approvalRequestId: event.approvalRequestId }).text));
  };
}
