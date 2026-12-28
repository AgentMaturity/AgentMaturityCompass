import { assertNotInCopy } from "../../cli/copyOption.js";
import { personChecks, runPersonCheck, type CheckResult } from "../../toolhub/personChecks.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { interactiveOperator, operatorRefusalText } from "../../vault/operatorContext.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

const RESULT: Readonly<Record<CheckResult["result"], string>> = { passed: "passed", failed: "failed", slow: "took too long, so AMC stopped it", stopped: "stopped", "not-run": "could not run" };
const MOST_LINES = 40;

/** The person typed the command, and that is the yes for the signed checks of this folder. `/checks` and `amc session checks` do the same. True when all passed. */
export async function checksInTerminal({ workspace, sessionId, say, log }: Pick<ChatCommandView, "workspace" | "sessionId" | "say" | "log">): Promise<boolean> {
  const operator = interactiveOperator({ workspace });
  if (!operator.ok) throw new Error(`Only a person at a terminal can start the checks here, and ${operatorRefusalText(operator)}. No check was started.`);
  if (sessionId === null) { say("This chat has no answer yet. Ask the AI first."); return false; }
  assertNotInCopy(workspace, sessionId);
  const { checks, rules, problem } = personChecks(workspace);
  if (problem !== null) throw new Error(problem);
  if (checks.length === 0) { say("This folder has no checks yet. Add them on the page What an AI may do, under Checks after a change. Or find the ones of this project in a terminal:"); log("  amc tools checks suggest --write"); return false; }
  let failed = Infinity, passed = 0;
  for (const { id, title, stage } of checks) {
    if (stage > failed) { say(`${title}: left out, because an earlier check failed`); continue; }
    say(`${title}: running…`);
    const { result, text, fix, record } = await runPersonCheck({ workspace, sessionId }, { id, rules });
    say(`${title}: ${RESULT[result]}`);
    if (result === "passed") passed += 1; else {
      if (text.trim() !== "") for (const line of text.trimEnd().split("\n").slice(-MOST_LINES)) log(`  ${escapeTerminalControls(line)}`);
      if (fix !== null) say(`How to repair it: ${fix}`);
      if (result === "failed" || result === "slow") failed = Math.min(failed, stage);
    }
    if (record === null) say("AMC could not write the last row of its record about it.");
  }
  say(passed === checks.length ? checks.length === 1 ? "Your check passed." : `All ${passed} checks passed.` : `${passed} of ${checks.length} checks passed.`);
  return passed === checks.length;
}

export const checks: ChatCommand = {
  name: "checks",
  pro: true,
  group: "files",
  description: "Run the checks of this folder",
  changes: true,
  run: async (words, chat) => {
    if (words !== "") throw new Error("Type /checks alone. It runs every check of this folder.");
    await checksInTerminal(chat);
  }
};
