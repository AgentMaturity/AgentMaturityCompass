import { resolve } from "node:path";
import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import type { ChatCommand } from "./command.js";

export const compact: ChatCommand = {
  name: "compact",
  group: "chat",
  pro: true,
  needsChat: true,
  description: "Shorten what the AI reads of this chat",
  changes: true,
  async run(_, { workspace, sessionId, copyWaits, amc, question, log, error }) {
    if (sessionId === null || copyWaits) throw new Error("This chat goes on in a copy with your next question. Ask it first.");
    const listed = await amc(["session", "compact", sessionId, "--list", "--json"]);
    let head: string;
    try {
      const plan = JSON.parse(listed.stdout) as { ok?: boolean; headEventHash?: string; entries?: unknown[]; error?: unknown };
      if (listed.code !== 0 && !listed.truncated && plan.ok === false && typeof plan.error === "string") { error(escapeTerminalControls(plan.error)); return; }
      if (listed.code !== 0 || listed.truncated || plan.ok !== true || typeof plan.headEventHash !== "string" || !Array.isArray(plan.entries)) throw new Error("Invalid compaction listing");
      head = plan.headEventHash;
      log(JSON.stringify(plan.entries, null, 2));
    } catch { error("Could not read a valid compaction plan. The session was not changed."); return; }
    const origins = await question("Ordered origin event IDs to summarize (comma separated; blank cancels): ");
    if (!origins?.trim()) return;
    const summary = await question("UTF-8 summary file path (blank cancels): ");
    if (!summary?.trim()) return;
    const reason = await question("Reason for this compaction (blank cancels): ");
    if (!reason?.trim()) return;
    const compacted = await amc(["session", "compact", sessionId, "--origins", origins.trim(),
      "--summary-file", resolve(workspace, summary.trim()), "--reason", reason.trim(), "--expect-head", head, "--json"]);
    if (compacted.stdout.trim()) log(compacted.stdout.trimEnd());
    if (compacted.code !== 0 || compacted.truncated) error("Compaction refused or did not return a complete receipt. Inspect the session before continuing.");
    else log("Compaction recorded; original evidence is retained. /verify checks reconstruction separately.");
  }
};
