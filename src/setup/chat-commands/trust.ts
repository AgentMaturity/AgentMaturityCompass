import { trustedWords } from "../../cli-bring-command.js";
import { trustPaper } from "../../security/folderTrustPrompt.js";
import { folderContentVerdict, recordFolderConsent } from "../../security/workspaceTrust.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { interactiveOperator, operatorRefusalText } from "../../vault/operatorContext.js";
import type { ChatCommand } from "./command.js";

/** What this folder may tell an AI, and the person's yes to it: `amc trust workspace` without leaving the chat. */
export const trust: ChatCommand = {
  name: "trust",
  group: "files",
  description: "Let the files of this folder count",
  async run(_, { workspace, say: speak, question }) {
    const say = (text: string): void => { for (const line of text.split("\n")) speak(escapeTerminalControls(line)); };
    if (!folderContentVerdict(workspace).loaded) {
      const person = interactiveOperator({ workspace });
      if (!person.ok) { say(`Trusting a folder needs you at your own terminal, and ${operatorRefusalText(person)}. Nothing was changed.`); return; }
      for (const line of trustPaper(workspace)) say(line);
      if (!/^y(?:es)?$/i.test((await question("Trust this folder on this computer? (y/N) "))?.trim() ?? "")) { say("Nothing was changed. The files of this folder do not count."); return; }
      if (!recordFolderConsent(workspace, "command")) { say("AMC could not write that down, so nothing was changed. In another terminal: amc trust workspace --repair-store"); return; }
    }
    say(await trustedWords(workspace));
  }
};
