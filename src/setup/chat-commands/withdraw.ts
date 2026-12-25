import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import { listNativeQueuedSubmissions, withdrawNativeQueuedSubmission } from "../nativeInteractiveWithdraw.js";
import type { ChatCommand } from "./command.js";

export const withdraw: ChatCommand = {
  name: "withdraw",
  group: "chat",
  words: "[id]",
  pro: true,
  needsChat: true,
  description: "Take back a message that waits",
  changes: true,
  async run(words, chat) {
    const { workspace, sessionId, copyWaits, log } = chat;
    if (sessionId === null || copyWaits) throw new Error("This chat goes on in a copy with your next question. Ask it first.");
    const queued = listNativeQueuedSubmissions(workspace, sessionId);
    log(queued.pending.length ? "Queued submissions not yet dispatched to a turn:" : "No queued submission is pending in this session.");
    for (const item of queued.pending) log(escapeTerminalControls(`  ${item.messageId} · ${item.target} · from ${item.origin}`));
    const id = words || await chat.question("Message ID to withdraw (blank cancels): ");
    if (!id?.trim()) return;
    const outcome = withdrawNativeQueuedSubmission(workspace, sessionId, id.trim(), queued.headEventId);
    const shown = escapeTerminalControls(outcome.messageId);
    log(outcome.status === "withdrawn" ? `Withdrawn: ${shown} was removed from the queue by a signed cancel row; other queued work is unchanged.`
      : outcome.status === "in-flight" ? `Not withdrawn: ${shown} was already dispatched to a turn that has no recorded ending; it is in flight or its outcome is TOOL_OUTCOME_UNKNOWN. /inspect shows what was recorded.`
        : outcome.status === "dispatched" ? `Not withdrawn: ${shown} was already dispatched to a recorded turn. /inspect shows its outcome.`
          : outcome.status === "already-withdrawn" ? `Not changed: ${shown} was already withdrawn.` : `Not withdrawn: no queued submission ${shown} exists in this session.`);
  }
};
