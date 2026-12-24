import { planSessionRewind, REWIND_CONFLICT_WORDS } from "../../session/sessionRewind.js";
import { assertRewindCanRun, executeSessionRewindBesideOthers } from "../../session/sessionRewindApply.js";
import { sessionChanges } from "../../session/sessionRewindChanges.js";
import { interactiveOperator, operatorRefusalText } from "../../vault/operatorContext.js";
import type { ChatCommand } from "./command.js";

const DOES = { restore: "gets its text from before back", recreate: "comes back, the AI removed it", remove: "goes away, the AI made it", already: "is back already" } as const;

/**
 * The files of one answer, or of the whole chat, go back to what they held before it. The same plan, the same checks and the
 * same signed rows as `amc session rewind`; the chat stays open and its folder stays the folder of this program.
 */
export const rewind: ChatCommand = {
  name: "rewind",
  description: "Put your files back to before the last answer. /rewind 2: before answer 2. /rewind chat: before this chat. AMC shows the files and asks first.",
  changes: true,
  async run(words, chat) {
    if (words !== "" && words !== "chat" && !/^[1-9][0-9]{0,8}$/.test(words)) throw new Error("Type /rewind for the last answer, /rewind 2 for answer 2, or /rewind chat for the whole chat.");
    const operator = interactiveOperator({ workspace: chat.workspace });
    if (!operator.ok) throw new Error(`Only a person at a terminal can put files back, and ${operatorRefusalText(operator)}. No file was changed.`);
    assertRewindCanRun();
    if (chat.sessionId === null) { chat.say("Nothing changed in this chat yet."); return; }
    const { answer, files } = sessionChanges(chat.workspace, chat.sessionId, words === "chat" ? {} : { answer: words === "" ? "last" : Number(words) });
    if (files.length === 0) { chat.say(`${answer === null ? "This chat" : `Answer ${answer}`} changed no file with the file tools of AMC.`); return; }
    const plan = planSessionRewind(chat.workspace, chat.sessionId, answer === null ? 0 : answer - 1, null, files.map(({ path }) => path));
    const before = answer === null ? "this chat" : `answer ${answer}`, todo = plan.files.filter(({ action }) => action !== "already");
    const all = answer === null ? [] : sessionChanges(chat.workspace, chat.sessionId, { lines: 1 }).files;
    chat.say(`Back to the state before ${before}:`);
    for (const { path, action } of plan.files) {
      const later = all.find((file) => file.path === path)?.answers.filter((of) => of > answer!) ?? [];
      chat.say(`  ${path}: ${DOES[action]}.${action !== "already" && later.length > 0 ? ` What answer ${later.join(", ")} wrote in it goes too.` : ""}`);
    }
    for (const { path, reason } of plan.conflicts) chat.say(`  ${path} stays as it is: ${REWIND_CONFLICT_WORDS[reason]}.`);
    if (plan.uncoveredCalls > 0) chat.say("What a command or another program changed stays as it is.");
    if (todo.length === 0) { chat.say("Nothing to put back."); return; }
    chat.say("What the AI wrote in these files is gone afterwards.");
    if ((await chat.question("Type rewind to put them back, anything else changes nothing: "))?.trim() !== "rewind") { chat.say("No file was changed."); return; }
    const { results } = await executeSessionRewindBesideOthers(plan), done = results.filter(({ status }) => status !== "failed");
    for (const { path, status } of results) if (status === "failed") chat.error(`${path} stays as it is, because it changed at that moment.`);
    if (done.length > 0) {
      chat.say(`Put back: ${done.map(({ path }) => path).join(", ")}.`);
      chat.say(`The AI does not know this yet. Tell it with your next question: I put these files back to the state before ${answer === null ? "this chat" : `your answer ${answer}`}.`);
    }
  }
};

/** The word that people know from other programs. */
export const undo: ChatCommand = { ...rewind, name: "undo", description: "The same as /rewind." };
