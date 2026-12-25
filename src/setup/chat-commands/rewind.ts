import { planSessionRewind, SessionRewindRefused, type RewindPlan } from "../../session/sessionRewind.js";
import { assertRewindCanRun, executeSessionRewindBesideOthers } from "../../session/sessionRewindApply.js";
import { answerOf, chatHistory, filesOfAnswer } from "../../session/sessionRewindChanges.js";
import { STAYS } from "../../studio/putFilesBack.js";
import { interactiveOperator, operatorRefusalText } from "../../vault/operatorContext.js";
import { chatCopyFor, type ChatCopy } from "../nativeChatCopies.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

const DOES = { restore: "the text from before comes back", recreate: "comes back, it is not there now", remove: "goes away, the AI made it", already: "is back already" } as const;

/** Every file since then, or null when the chat cannot go on from there. */
function wholePlan({ workspace, sessionId, provider, tools }: ChatCommandView, answer: number): RewindPlan | null {
  let copy: ChatCopy;
  try { copy = chatCopyFor(workspace, sessionId!, { provider, tools, written: true }); } catch { return null; }
  try { return planSessionRewind(workspace, sessionId!, answer - 1, null, undefined, copy === "written"); } catch (error) {
    if (error instanceof SessionRewindRefused && (error.code === "FORK" || error.code === "TURN")) return null;
    throw error;
  }
}

/**
 * The files of one answer, or of the whole chat, go back to what they held before it. The same plan, the same checks and the
 * same signed rows as `amc session rewind`; the chat stays open and its folder stays the folder of this program. With `both`
 * every file since then goes back and the next question goes on in a copy of the chat that ends there (sessionRewindEvidence.ts).
 */
export const rewind: ChatCommand = {
  name: "rewind",
  also: ["undo"],
  group: "files",
  words: "[2|chat]",
  description: "Go back to before an answer",
  changes: true,
  async run(words, chat) {
    if (words !== "" && words !== "chat" && !/^[1-9][0-9]{0,8}$/.test(words)) throw new Error("Type /rewind for the last answer, /rewind 2 for answer 2, or /rewind chat for the whole chat.");
    const operator = interactiveOperator({ workspace: chat.workspace });
    if (!operator.ok) throw new Error(`Only a person at a terminal can put files back, and ${operatorRefusalText(operator)}. No file was changed.`);
    assertRewindCanRun();
    if (chat.sessionId === null) { chat.say("Nothing changed in this chat yet."); return; }
    const rows = chatHistory(chat.workspace, chat.sessionId), { answer } = answerOf(rows, words === "chat" ? undefined : words === "" ? "last" : Number(words));
    const files = filesOfAnswer(chat.workspace, rows, answer);
    if (files.length === 0) { chat.say(`${answer === null ? "This chat" : `Answer ${answer}`} changed no file with the file tools of AMC.`); return; }
    const plan = planSessionRewind(chat.workspace, chat.sessionId, answer === null ? 0 : answer - 1, null, files.map(({ path }) => path));
    const before = answer === null ? "this chat" : `answer ${answer}`, all = answer !== null && answer > 1 && !chat.copyWaits ? wholePlan(chat, answer) : null;
    const more = all?.files.filter(({ path }) => !plan.files.some((file) => file.path === path) && !plan.conflicts.some((file) => file.path === path)) ?? [];
    chat.say(`Back to the state before ${before}:`);
    for (const { path, action } of plan.files) {
      const later = files.find((file) => file.path === path)?.later ?? [];
      chat.say(`  ${path}: ${DOES[action]}.${action !== "already" && later.length > 0 ? ` What answer ${later.join(", ")} wrote in it goes too.` : ""}`);
    }
    for (const { path, reason } of plan.conflicts) chat.say(`  ${path}: ${STAYS[reason]}`);
    if (more.length > 0) {
      chat.say("With both, also what later answers changed:");
      for (const { path, action } of more) chat.say(`  ${path}: ${DOES[action]}.`);
    }
    if (plan.uncoveredCalls > 0) chat.say("What a command, a helper or another program changed stays as it is.");
    const todo = [...plan.files, ...more].some(({ action }) => action !== "already");
    if (!todo) { chat.say("Nothing to put back."); return; }
    chat.say("What the AI wrote in these files is gone afterwards.");
    if (all !== null) chat.say("files: only the files go back. both: the chat goes back too, in a copy, and this chat stays as it is. Some AIs take only the words along, not the steps.");
    const typed = (await chat.question(all === null ? "Type rewind to put them back, anything else changes nothing: " : "Type files or both, anything else changes nothing: "))?.trim().toLowerCase();
    const both = all !== null && typed === "both";
    if (!both && typed !== "rewind" && !(all !== null && typed === "files")) { chat.say("No file was changed."); return; }
    const { results } = await executeSessionRewindBesideOthers(both ? all : plan), done = results.filter(({ status }) => status !== "failed");
    for (const { path, status } of results) if (status === "failed") chat.error(`${path} stays as it is, because it changed at that moment.`);
    if (done.length > 0) chat.say(`Put back: ${done.map(({ path }) => path).join(", ")}.`);
    if (both) {
      chat.change({ copy: true, written: true });
      chat.say(`Your next question goes on in a copy of this chat that ends before answer ${answer}. /fork cancel stays in this chat.`);
    } else if (done.length > 0) {
      chat.say(`The AI does not know this yet. Tell it with your next question: I put these files back to the state before ${answer === null ? "this chat" : `your answer ${answer}`}.`);
    }
  }
};
