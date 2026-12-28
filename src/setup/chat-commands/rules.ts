import { rulesView } from "../../rules/listView.js";
import { shellLine, showLines, tryLines } from "../../rules/rulesCli.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatCommand } from "./command.js";

const FOLLOWS = "This chat follows the new rules from your next question on. Open chats on the page stop.";
const HOW = ["/rules shows the rules. /rules try git push says whether that would run.", "Change them in your own shell, for example:"];
const ALONE = "No. This chat began without helpers. Only /goal uses them here.";
const WITH_HELPERS = "To start a chat whose AI may send out helpers that read, type /exit and then: amc chat --set chat.helpers=on";

/** The row about helpers as the folder says it, when this chat has none all the same. */
function helpersOnlyElsewhere(workspace: string, switches: readonly string[]): string | null {
  const row = rulesView(workspace).rows.find(({ id }) => id === "helpers");
  return switches.includes("--no-delegate") && row?.sentence.startsWith("Yes") === true ? row.sentence : null;
}

/** Shows and tries. It signs nothing: a rule changes in the shell or on the page, where the person reads first what changes. */
export const rules: ChatCommand = {
  name: "rules",
  also: ["permissions", "sandbox"], // the name that people from Claude Code and Codex type
  group: "tools",
  words: "[try …]",
  whileWorking: true,
  description: "Show or try what an AI may do here",
  async run(words, { workspace, agentId, switches, say, log: print }) {
    const log = (line: string): void => print(escapeTerminalControls(line));
    const [word = "", ...rest] = words.split(/\s+/), text = rest.join(" ");
    const elsewhere = words === "" ? helpersOnlyElsewhere(workspace, switches()) : null;
    if (words === "") for (const line of showLines(workspace)) log(elsewhere !== null && line.endsWith(elsewhere) ? line.slice(0, -elsewhere.length) + ALONE : line);
    if (word === "try" && text !== "") { for (const line of tryLines(workspace, text, agentId)) say(line); return; }
    const change = ["never", "only", "ask", "allow", "remove"].includes(word) && text !== "" ? shellLine(word, text) : null;
    if (words !== "" && change === null) { say(HOW[0]!); return; }
    say(change === null ? HOW[1]! : "This changes a rule, so you sign it in your own shell:");
    log(change ?? shellLine("never", "git push"));
    say(FOLLOWS);
    if (elsewhere !== null) say(WITH_HELPERS);
  }
};
