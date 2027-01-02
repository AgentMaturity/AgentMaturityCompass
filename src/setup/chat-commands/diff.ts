import { copyOfChat } from "../../cli/copyOption.js";
import { assertOwnerMode } from "../../mode/mode.js";
import { loadSessionEventHistory } from "../../session/sessionEventHistory.js";
import { sessionChanges } from "../../session/sessionRewindChanges.js";
import { allFiles, changesView } from "../../session/sessionRewindChangesView.js";
import { nameInChat } from "../../toolhub/copyPlaces.js";
import { baseOf } from "../../toolhub/folderCopy.js";
import { openGitChanges } from "../../toolhub/gitChanges.js";
import type { ChatCommand } from "./command.js";

/** A goal has a record of its own, so what its rounds changed stands in no answer of this chat. */
function goalSince(workspace: string, sessionId: string): boolean {
  const { events } = loadSessionEventHistory({ workspace }), last = events.filter(row => row.session_id === sessionId && row.event_type === "turn/seal").at(-1)?.ts ?? 0;
  return events.some(row => row.event_type === "agent_delegation_started" && row.ts > last && row.meta_json.includes('"goal-round"'));
}

export const diff: ChatCommand = {
  name: "diff",
  group: "files",
  words: "[chat|git]",
  description: "Show what the last answer changed",
  async run(words, chat) {
    assertOwnerMode(chat.workspace, "session changes"); // as the command: it shows the text of files before a change
    if (words === "git") {
      const copy = chat.sessionId === null ? undefined : copyOfChat(chat.workspace, chat.sessionId);
      const { files, more } = await openGitChanges(chat.workspace, copy === undefined ? {} : { copy, base: baseOf(chat.workspace, copy) });
      if (files.length === 0) { chat.say(copy === undefined ? "Nothing is open in this Git folder. Every change is in a commit." : `Your folder has everything from ${copy} already.`); return; }
      chat.say(`${copy === undefined ? "Open changes of this Git folder, also those that you or a command made" : `What is new in ${copy}, a copy of this folder`}: ${files.length === 1 ? "1 file" : `${files.length} files`}${more ? " and more" : ""}`);
      for (const line of ["", ...allFiles(files)]) chat.log(line);
      return;
    }
    if (words !== "" && words !== "chat" && !/^[1-9][0-9]{0,8}$/.test(words)) throw new Error("Type /diff for the last answer, /diff 2 for answer 2, /diff chat for the whole chat, or /diff git for all open changes of a Git folder.");
    if (chat.sessionId === null) { chat.say("Nothing changed in this chat yet."); return; }
    const changes = sessionChanges(chat.workspace, chat.sessionId, words === "chat" ? {} : { answer: words === "" ? "last" : Number(words) }), copy = copyOfChat(chat.workspace, chat.sessionId);
    const files = changes.files.map((file) => ({ ...file, path: nameInChat(copy, file.path) }));
    for (const line of changesView({ ...changes, files }, "/diff git", "/diff chat")) chat.log(line);
    if (goalSince(chat.workspace, chat.sessionId)) chat.say("A goal ran in this folder after the last answer. What its rounds changed is not in this list. /diff git shows all open changes of a Git folder.");
  }
};
