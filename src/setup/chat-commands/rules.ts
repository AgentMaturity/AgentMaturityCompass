import { shellLine, showLines, tryLines } from "../../rules/rulesCli.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatCommand } from "./command.js";

const FOLLOWS = "This chat follows the new rules from your next question on. Open chats on the page stop.";
const HOW = ["/rules shows the rules. /rules try git push says whether that would run.", "Change them in your own shell, for example:"];

/** Shows and tries. It signs nothing: a rule changes in the shell or on the page, where the person reads first what changes. */
export const rules: ChatCommand = {
  name: "rules",
  description: "Show or try the rules for an AI here.",
  async run(words, { workspace, agentId, say, log: print }) {
    const log = (line: string): void => print(escapeTerminalControls(line));
    const [word = "", ...rest] = words.split(/\s+/), text = rest.join(" ");
    if (words === "") for (const line of showLines(workspace)) log(line);
    if (word === "try" && text !== "") { for (const line of tryLines(workspace, text, agentId)) say(line); return; }
    const change = ["never", "only", "ask", "allow", "remove"].includes(word) && text !== "" ? shellLine(word, text) : null;
    if (words !== "" && change === null) { say(HOW[0]!); return; }
    say(change === null ? HOW[1]! : "This changes a rule, so you sign it in your own shell:");
    log(change ?? shellLine("never", "git push"));
    say(FOLLOWS);
  }
};
/** People who come from Claude Code or Codex type this name. */
export const permissions: ChatCommand = { ...rules, name: "permissions", description: "The same as /rules." };
