import type { ChatCommand } from "./command.js";

export const fork: ChatCommand = {
  name: "fork",
  description: "Queue a child session; /fork cancel clears the queue.",
  changes: true,
  async run(words, chat) {
    if (words === "cancel") {
      if (!chat.copyWaits) { chat.log("No fork is queued."); return; }
      chat.change({ copy: false });
      chat.log(chat.sessionId === null ? "Queued fork cleared. The next task starts a new independent session; no existing history was changed."
        : `Queued fork cleared. The next task resumes ${chat.sessionId}; no existing history was changed.`);
      return;
    }
    if (chat.sessionId === null) { chat.error("Run a task or resume a session before forking."); return; }
    chat.change({ copy: true });
    chat.log(`Fork queued from ${chat.sessionId}. Your next task copies the verified conversation into a new signed session; unsupported history refuses. No child has been created yet.`);
  }
};
