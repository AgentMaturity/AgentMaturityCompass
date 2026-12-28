import { assertNotInCopy } from "../../cli/copyOption.js";
import { signNeed, staysOffHere } from "../../rules/alwaysHere.js";
import { folderFrom } from "../../rules/openFolders.js";
import { openFoldersNow } from "../../toolhub/openFolders.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { droppedPath } from "../nativeChatFiles.js";
import type { ChatCommand } from "./command.js";

/** Opens a folder outside this one for reading, on the same paper as the page "What an AI may do". It stays open until somebody closes it. */
export const addDir: ChatCommand = {
  name: "add-dir",
  group: "files",
  words: "[folder]",
  description: "Let the AI read one more folder",
  changes: true,
  async run(words, { workspace, sessionId, agentId, tools, own, question, say, log }) {
    if (tools !== "workspace") throw new Error("This chat has no tools, so the AI reads no files. This starts one with them: amc chat --tools workspace");
    if (words === "") {
      const open = openFoldersNow(workspace, agentId);
      say(open.length === 0 ? "The AI reads only this folder. Name another one, for example: /add-dir ../api" : "The AI reads these folders too, and changes nothing there:");
      for (const path of open) log(`  ${escapeTerminalControls(path)}`);
      if (open.length > 0) { say("Close one in your own shell, for example:"); log(`  amc rules folders remove <folder> --agent ${agentId}`); }
      return;
    }
    assertNotInCopy(workspace, sessionId);
    const folder = { path: folderFrom(workspace, droppedPath(words)), agent: agentId };
    own.openVault();
    const stays = await staysOffHere(workspace, { folder });
    if (stays !== null) { say(stays); return; }
    const confirm = async (text: string): Promise<boolean> => /^y(es)?$/i.test((await question(`${text} (y/N) `))?.trim() ?? "");
    say(await signNeed(workspace, { folder }, (line) => say(escapeTerminalControls(line)), confirm) ? "The folder is open. From your next message on the AI can read there and change nothing." : "Nothing changed.");
  }
};
