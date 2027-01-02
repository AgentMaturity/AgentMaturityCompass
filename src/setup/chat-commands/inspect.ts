import { escapeExceptColour } from "../../utils/terminalEscape.js";
import { seesAll } from "../terminalChoices.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

const UNSHOWN = "AMC could not show this, or it is too long for this window.";

async function report({ sessionId, amc, log }: ChatCommandView, words: readonly string[]): Promise<{ readonly ok: boolean; readonly whole: boolean }> {
  const shown = await amc([...words, "--", sessionId!]);
  if (shown.stdout.trim()) log(escapeExceptColour(shown.stdout.trimEnd()));
  return { ok: shown.code === 0 && !shown.truncated, whole: !shown.truncated };
}

export const inspect: ChatCommand = {
  name: "inspect",
  pro: true,
  group: "see",
  needsChat: true,
  description: "Show what AMC recorded of this chat",
  async run(_, chat) {
    if (!(await report(chat, ["session", "show"])).ok) throw new Error(UNSHOWN);
  }
};

export const verify: ChatCommand = {
  name: "verify",
  group: "see",
  needsChat: true,
  words: "[all]",
  description: "Check the signed record of this chat",
  async run(words, chat) {
    if (words.trim().toLowerCase() !== "all" && !seesAll(chat.workspace)) {
      const { stdout, truncated } = await chat.amc(["session", "check", "--agent", chat.agentId, "--", chat.sessionId!]);
      if (stdout.trim() === "" || truncated) throw new Error(UNSHOWN);
      escapeExceptColour(stdout.trimEnd()).split("\n").forEach(chat.say); // the words say what is good and what is open
      return;
    }
    const { ok, whole } = await report(chat, ["agent-loop", "verify"]);
    // It checks with the operator's trust (AMC home trust list, AMC_EXPECTED_MONITOR_FINGERPRINT); a refusal there includes
    // an unpinned monitor key, so say "not verified", not that the command broke (P0-51).
    if (!ok) throw new Error(whole ? "Not checked to the end: the lines above say what is wrong, or that AMC does not know yet whose signature counts here."
      : UNSHOWN);
  }
};
