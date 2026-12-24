import type { ChatCommand, ChatCommandView } from "./command.js";

async function report({ sessionId, amc, log }: ChatCommandView, words: readonly string[]): Promise<{ readonly ok: boolean; readonly whole: boolean }> {
  if (sessionId === null) throw new Error("There is no recorded session yet.");
  const shown = await amc([...words, "--", sessionId]);
  if (shown.stdout.trim()) log(shown.stdout.trimEnd());
  return { ok: shown.code === 0 && !shown.truncated, whole: !shown.truncated };
}

export const inspect: ChatCommand = {
  name: "inspect",
  description: "Inspect the current recorded session.",
  async run(_, chat) {
    if (!(await report(chat, ["session", "show"])).ok) throw new Error("The inspection command failed or its output exceeded the display limit.");
  }
};

export const verify: ChatCommand = {
  name: "verify",
  description: "Check the current session's evidence.",
  async run(_, chat) {
    const { ok, whole } = await report(chat, ["agent-loop", "verify"]);
    // It checks with the operator's trust (AMC home trust list, AMC_EXPECTED_MONITOR_FINGERPRINT); a refusal there includes
    // an unpinned monitor key, so say "not verified", not that the command broke (P0-51).
    if (!ok) throw new Error(whole ? "Not verified: the report above is failed or untrusted. No verified result is claimed."
      : "The inspection command failed or its output exceeded the display limit.");
  }
};
