import { assertNotInCopy } from "../../cli/copyOption.js";
import { pullRequestDraft } from "../../toolhub/pullRequestDraft.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatCommand } from "./command.js";

/** Only reads. The person copies the words and types the command that sends the branch. */
export const pr: ChatCommand = {
  name: "pr",
  pro: true,
  group: "files",
  description: "Prepare a pull request. Nothing is sent",
  run: async (_, { workspace, sessionId, say, log }) => {
    if (sessionId === null) { say("Nothing changed in this chat yet."); return; }
    assertNotInCopy(workspace, sessionId);
    const { title, text, place, url, push, problem } = await pullRequestDraft(workspace, sessionId);
    say("Title:"); log(`  ${escapeTerminalControls(title)}`);
    if (text !== "") { say("Text:"); for (const line of text.split("\n")) log(`  ${escapeTerminalControls(line)}`); }
    if (problem !== null) say(problem.words);
    if (problem?.command) log(`  ${escapeTerminalControls(problem.command)}`);
    if (place !== null && push !== null && url !== null) {
      say(`This goes to ${place.host}: owner ${place.owner}, repository ${place.repository}. First send your branch, in another terminal:`); log(`  ${escapeTerminalControls(push)}`);
      say("Then open this page and put title and text in:"); log(`  ${url}`);
    }
  }
};
