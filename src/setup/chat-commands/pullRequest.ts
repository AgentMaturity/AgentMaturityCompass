import { assertNotInCopy } from "../../cli/copyOption.js";
import { NOTHING_SENT, pullRequest, sendBranch } from "../../toolhub/sendBranch.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { interactiveOperator, operatorRefusalText } from "../../vault/operatorContext.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import type { ChatCommand } from "./command.js";

const commitsOf = (count: number): string => count === 1 ? "1 commit" : `${count} commits`;

/** `/pr` only reads. `/pr send` sends the branch once, after the person read where it goes and typed the word. */
export const pr: ChatCommand = {
  name: "pr",
  pro: true,
  group: "files",
  words: "[send]",
  description: "Prepare a pull request or send the branch",
  run: async (words, { workspace, sessionId, own, say, log, question }) => {
    const sends = words.trim().toLowerCase() === "send";
    if (words.trim() !== "" && !sends) { say("Type /pr to prepare a pull request, or /pr send to send your branch."); return; }
    if (sends) {
      const operator = interactiveOperator({ workspace });
      if (!operator.ok) throw new Error(`Only a person at a terminal can send a branch, and ${operatorRefusalText(operator)}. ${NOTHING_SENT}`);
    }
    if (sessionId === null) { say("Nothing changed in this chat yet."); return; }
    assertNotInCopy(workspace, sessionId);
    own.openVault();
    const { title, text, branch, place, url, push, problem, send } = await pullRequest(workspace, sessionId);
    const command = (one: string): void => log(`  ${escapeTerminalControls(one)}`);
    if (!sends) {
      say("Title:"); command(title);
      if (text !== "") { say("Text:"); for (const line of text.split("\n")) command(line); }
    }
    if (problem !== null) say(problem.words);
    if (problem?.command) command(problem.command);
    if (place === null || branch === null || push === null || url === null || send === null) return;
    const goes = `${place.host}: owner ${place.owner}, repository ${place.repository}, branch ${branch}`, page = (): void => { say("Open this page and put title and text in. /pr shows both:"); log(`  ${url}`); };
    if (send.there) { say(`This computer last saw the same commit on ${goes}. Check the server for later changes.`); page(); return; }
    if (send.problem !== null) { say(`This goes to ${goes}.`); say(escapeTerminalControls(send.problem)); command(push); page(); return; }
    if (!sends) { say(`This goes to ${goes}. Type /pr send to send your branch, or type this in another terminal:`); command(push); say("Then open this page and put title and text in:"); log(`  ${url}`); return; }
    say(`This goes to ${goes}.`);
    say(`This computer expects to send ${commitsOf(send.commits)}. The latest commit is ${send.commit.slice(0, 12)}. AMC sends this branch once and overwrites nothing there. By hand, in another terminal, it is this command:`); command(push);
    if (send.checks) say("This project checks a branch before it goes out. AMC does not start that check, and the command does.");
    const done = await sendBranch({ workspace, sessionId, person: terminalPerson(workspace) }, { ...place, branch, commit: send.commit }, undefined,
      async () => (await question("Type send to send it, anything else sends nothing: "))?.trim().toLowerCase() === "send");
    if (done === null) { say(NOTHING_SENT); return; }
    say(`Your branch is on ${place.host}.`);
    if (done.record === null) say("AMC could not write the last row of its record about it.");
    page();
  }
};
