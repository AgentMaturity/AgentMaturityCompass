import { rewindActor } from "../../session/sessionRewindApply.js";
import { whyNotInCopy } from "../../studio/chatCopyFolder.js";
import { NOT_REMOVED, NOT_TAKEN, onlyInCopy, removeCopy, takeOver, workInCopy, type CopyPlace } from "../../toolhub/copyResult.js";
import { GitRefused, SHOWN_ANYWAY } from "../../toolhub/fencedGit.js";
import { listCopies, makeCopy, NO_COPY, whyNoCopy } from "../../toolhub/folderCopy.js";
import { oneLineText } from "../../utils/terminalEscape.js";
import { interactiveOperator, operatorRefusalText } from "../../vault/operatorContext.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

/** What works in the folder itself, so a chat in a copy cannot have it. Tool programs that are on by themselves stay out without a word. */
const BESIDE = ["--delegate", "--validate", "--preset"];

function assertPerson(workspace: string, nothing: string): void {
  const operator = interactiveOperator({ workspace });
  if (!operator.ok) throw new Error(`Only a person at a terminal can do this here, and ${operatorRefusalText(operator)}. ${nothing}`);
}

/** The next question starts a new chat in a copy: in the one with this name, in one that the person picks, or in a new one. */
async function begin(name: string, chat: ChatCommandView): Promise<void> {
  const { workspace, agentId, sessionId, say, log, tools, servers } = chat;
  assertPerson(workspace, NO_COPY);
  if (tools !== "workspace") throw new Error(`This chat works without your folder, so it needs no copy. Start one with your folder: amc chat --tools workspace. ${NO_COPY}`);
  const why = whyNoCopy(workspace) ?? whyNotInCopy(workspace, agentId);
  if (why !== null) throw new Error(`${why} ${NO_COPY}`);
  if (servers.named.length > 0 || chat.switches().some(one => BESIDE.includes(one.split("=", 1)[0]!))) {
    throw new Error(`This chat was started with helpers, checks, a set-up or tool programs, and those work in the folder itself. Start amc chat without them. ${NO_COPY}`);
  }
  const there = await listCopies(workspace);
  let copy = there.find(one => one.name === name);
  if (name === "" && there.length > 0) {
    const taken = await chat.pick("In which copy?", [{ name: "A new copy", value: "" }, ...there.map(one => ({ name: `${one.name}, on the branch ${one.branch}`, value: one.name }))]);
    if (taken === null) { say(`${NO_COPY} The chat goes on as before.`); return; }
    copy = there.find(one => one.name === taken);
  }
  const made = copy ?? await makeCopy(workspace, rewindActor(), name === "" ? undefined : name);
  chat.change({ chat: null, folderCopy: made.name });
  say(`Your next question starts a new chat in ${made.name}, a copy of this folder on the Git branch ${made.branch}.${sessionId === null ? "" : ` The one before it is kept: /resume ${sessionId}`}`);
  if (copy === undefined) say("The copy starts from the last commit. Your open changes stay in your folder.");
  say("The AI runs no commands there, and your own files stay as they are. These two finish the work:");
  log("  /worktree take      your folder gets the changes");
  log("  /worktree remove    the copy goes away, its branch stays");
}

/** The copy that the next question works in: the one of this chat, or the one that a new chat begins in. */
function placeOf({ workspace, switches }: ChatCommandView, nothing: string): CopyPlace {
  assertPerson(workspace, nothing);
  const all = switches(), name = all.includes("--copy") ? all[all.indexOf("--copy") + 1] : undefined;
  if (name === undefined) throw new Error("This chat does not work in a copy. /worktree starts one that does.");
  return { workspace, name };
}
const KIND = { new: " (new)", removed: " (goes away)", changed: "" };
const typed = async ({ question }: ChatCommandView, word: string, what: string): Promise<boolean> =>
  (await question(`Type ${word} to ${what}, anything else changes nothing: `))?.trim().toLowerCase() === word;

async function take(chat: ChatCommandView): Promise<void> {
  const { say, log } = chat, place = placeOf(chat, NOT_TAKEN), { files, stays, more, mark } = await workInCopy(place);
  if (more) throw new Error(`This copy changed more files than AMC takes over at once. Commit them with /commit, then merge the branch with your own Git. ${NOT_TAKEN}`);
  if (files.length === 0) { say("Your folder has everything from this copy already."); return; }
  say(`Your folder gets ${files.length === 1 ? `this change from ${place.name}, as an open change` : `these ${files.length} changes from ${place.name}, as open changes`}:`);
  for (const { path, kind } of files) log(`  ${oneLineText(path, path.length)}${KIND[kind]}`);
  if (stays.length > 0) { say("These stay in the copy, because they usually hold keys:"); for (const path of stays) log(`  ${oneLineText(path, path.length)}`); }
  const done = await takeOver(place, mark, undefined, () => typed(chat, "take", "bring them over"));
  if (done === null) { say(NOT_TAKEN); return; }
  say(`${done.files === 1 ? "One file is" : `${done.files} files are`} in your folder now. The copy is still there, and this chat can go on in it.`);
}

async function remove(chat: ChatCommandView): Promise<void> {
  const { say, log } = chat, place = placeOf(chat, NOT_REMOVED), { open, leftOut, since, removeMark } = await onlyInCopy(place);
  const list = (paths: readonly string[]): void => { for (const path of paths) log(`  ${oneLineText(path, path.length)}`); };
  if (open.length > 0 || leftOut.length > 0) {
    say(open.length > 0 ? `These files are in no commit, and you did not take them over yet, so they would be lost with the copy. /worktree take brings them into your folder, /commit puts them on the branch of the copy. ${NOT_REMOVED}`
      : `No commit takes these files: Git leaves them out, or they usually hold keys. Move or delete them yourself in .agents/copies/${place.name}. ${NOT_REMOVED}`);
    list(open);
    if (open.length > 0 && leftOut.length > 0) say("Git leaves these out, or they usually hold keys:");
    list(leftOut);
    return;
  }
  if (since.length > 0) { say("You took these files over, and your folder holds other words in them by now, or no longer has them. What the copy holds goes away with it:"); list(since); }
  const done = await removeCopy(place, undefined, () => typed(chat, "remove", `take the copy ${place.name} away`), removeMark);
  if (done === null) { say(NOT_REMOVED); return; }
  chat.change({ chat: null });
  say(`The copy is gone. Its branch ${done.branch} stays${chat.sessionId === null ? "" : ", and so does the record of this chat"}. Your next question starts a new chat in your folder.`);
}

/** The page Chat offers the same under "What may it use in this chat?", and the page What changed ends the work in a copy. */
export const worktree: ChatCommand = {
  name: "worktree",
  group: "files",
  words: "[name|take|remove]",
  description: "Work in a copy of the folder",
  changes: true,
  async run(words, chat) {
    try { await (words === "take" ? take(chat) : words === "remove" ? remove(chat) : begin(words, chat)); }
    catch (error) { throw error instanceof GitRefused ? new Error(error.message.replace(` ${SHOWN_ANYWAY}`, "")) : error; }
  }
};
