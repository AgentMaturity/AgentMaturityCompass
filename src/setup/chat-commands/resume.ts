import { escapeTerminalControls } from "../../tools/builtin/askUserTool.js";
import { assertNativeInteractiveSelection, listNativeInteractiveSessions, renderNativeInteractiveSession, type NativeInteractiveSessionSummary } from "../nativeInteractiveNavigation.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

function list({ workspace, agentId, log }: ChatCommandView): NativeInteractiveSessionSummary[] {
  const rows = listNativeInteractiveSessions(workspace, agentId);
  log("Recent sessions (metadata checked; payloads not read; no writer acquired):");
  rows.forEach((row, at) => log(`${at + 1}. ${renderNativeInteractiveSession(row)}`));
  if (!rows.length) log("No recorded conversations are available.");
  return rows;
}

/** A list that cannot be read is said, and the chat goes on. */
const orSay = (work: (words: string, chat: ChatCommandView) => Promise<void>): ChatCommand["run"] => async (words, chat) => {
  try { await work(words, chat); }
  catch (error) { chat.error(escapeTerminalControls(error instanceof Error ? error.message : "Session navigation unavailable; no writer acquired.")); }
};

export const sessions: ChatCommand = {
  name: "sessions",
  description: "Browse recorded sessions without acquiring a writer.",
  run: orSay(async (_, chat) => { list(chat); })
};

export const resume: ChatCommand = {
  name: "resume",
  description: "Inspect and select a recorded session to resume.",
  run: orSay(async (_, chat) => {
    const { workspace, agentId, log, error, question, amc, change } = chat;
    const rows = list(chat);
    if (!rows.length) return;
    const choice = await question("Session number to inspect (blank cancels): ");
    if (!choice?.trim()) { log("Session selection cancelled; no writer acquired."); return; }
    const selected = /^[1-9][0-9]*$/.test(choice.trim()) ? rows[Number(choice.trim()) - 1] : undefined;
    if (!selected) { error("Choose a listed session number; no writer acquired."); return; }
    log(renderNativeInteractiveSession(selected));
    const report = await amc(["session", "show", "--", selected.sessionId]);
    if (report.stdout.trim()) log(escapeTerminalControls(report.stdout.trimEnd()));
    if (report.code !== 0 || report.truncated || report.cancelRequested) { error("Session inspection did not settle completely; no selection was changed."); return; }
    assertNativeInteractiveSelection(workspace, agentId, selected);
    if (await question("Type resume to select this session (blank cancels): ") !== "resume") { log("Session selection cancelled; no writer acquired."); return; }
    change({ chat: assertNativeInteractiveSelection(workspace, agentId, selected) });
    log(`Session selected: ${selected.sessionId}. The next explicit task verifies history before acquiring its writer.`);
  })
};
