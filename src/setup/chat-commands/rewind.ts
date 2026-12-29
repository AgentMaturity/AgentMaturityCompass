import { copyOfChat } from "../../cli/copyOption.js";
import { planChatBack, planSessionRewind, SessionRewindRefused, type RewindPlan } from "../../session/sessionRewind.js";
import { assertRewindCanRun, executeSessionRewindBesideOthers, signChatBack } from "../../session/sessionRewindApply.js";
import { answerOf, chatHistory, filesOfAnswer } from "../../session/sessionRewindChanges.js";
import { STAYS } from "../../studio/putFilesBack.js";
import { nameInChat } from "../../toolhub/copyPlaces.js";
import { oneLineText } from "../../utils/terminalEscape.js";
import { interactiveOperator, operatorRefusalText } from "../../vault/operatorContext.js";
import { chatCopyFor, copyWords, orInChatBefore, type ChatCopy } from "../nativeChatCopies.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

const DOES = { restore: "the text from before comes back", recreate: "comes back, it is not there now", remove: "goes away, the AI made it", already: "is back already" } as const;
const HOW = "Type /rewind for the last answer, /rewind 2 for answer 2, or /rewind chat for the whole chat. /rewind 2 notes.txt puts back only that file.";
/** In this order the person reads them. */
const WAYS = { files: "files: only the files go back.", both: "both: the chat goes back too, in a copy, and this chat stays as it is.", chat: "chat: only the chat goes back, in a copy. The files stay as they are now." } as const;
type Way = keyof typeof WAYS;
type Touched = ReturnType<typeof filesOfAnswer>;
/** The names of these files, in a copy of the folder from the top of the copy. A line break in a name stays in its line. */
const namesIn = (copy: string | undefined) => (files: readonly { readonly path: string }[]): string => files.map(({ path }) => oneLineText(nameInChat(copy, path), 1000)).join(", ");

/** The chat as it was before this answer, alone and with every file since then. Null when the chat cannot go on from there. */
function fromThere({ workspace, sessionId, provider, tools }: ChatCommandView, rows: ReturnType<typeof chatHistory>, answer: number, filesMove: boolean) {
  const ofPlan = <T extends RewindPlan>(plan: () => T): T | null => {
    try { return plan(); } catch (error) { if (error instanceof SessionRewindRefused) return null; throw error; }
  };
  let copy: ChatCopy;
  try { copy = chatCopyFor(workspace, sessionId!, { provider, tools, written: true }); } catch { return null; }
  const chat = ofPlan(() => planChatBack(workspace, sessionId!, rows, answer - 1, copyWords(copy)));
  return chat === null ? null : { chat, stepsStay: copy === "written",
    both: filesMove ? ofPlan(() => planSessionRewind(workspace, sessionId!, answer - 1, null, undefined, copy === "written")) : null };
}

/** The one file that the person named: by its path, or by the end of it when no other one ends so. */
function fileNamed(files: Touched, typed: string, of: string, copy: string | undefined): Touched {
  const name = typed.replace(/^@/, "").replace(/^(["'])(.*)\1$/, "$2").replace(/^\.\//, ""), same = files.filter(({ path }) => path === name || nameInChat(copy, path) === name);
  const found = same.length > 0 ? same : files.filter(({ path }) => path.endsWith(`/${name}`)), names = namesIn(copy);
  if (found.length === 1) return found;
  if (found.length > 1) throw new Error(`More than one file has this name: ${names(found)}. Type the whole path.`);
  throw new Error(`${of} did not change ${name} with the file tools of AMC.${files.length === 0 ? "" : ` It changed: ${names(files)}.`}`);
}

/**
 * The files of one answer, or of the whole chat, go back to what they held before it, or the chat goes back, or both. The same
 * plan, the same checks and the same signed rows as `amc session rewind`; the chat stays open and its folder stays the folder of
 * this program. With `both` every file since then goes back; with `chat` no file moves. The next question then goes on in a copy
 * of the chat that ends there (sessionRewindEvidence.ts).
 */
export const rewind: ChatCommand = {
  name: "rewind",
  also: ["undo"],
  group: "files",
  words: "[2|chat]",
  description: "Go back to before an answer",
  changes: true,
  async run(words, chat) {
    const [, which, name = ""] = /^(chat(?!\S)|[1-9][0-9]{0,8}(?!\S))?\s*(.*)$/s.exec(words)!;
    const operator = interactiveOperator({ workspace: chat.workspace });
    if (!operator.ok) throw new Error(`Only a person at a terminal can put files back, and ${operatorRefusalText(operator)}. No file was changed.`);
    if (chat.sessionId === null) { chat.say("Nothing changed in this chat yet."); return; }
    const id = chat.sessionId, rows = chatHistory(chat.workspace, id), { answer } = orInChatBefore(chat.workspace, id, () => answerOf(rows, which === "chat" ? undefined : which === undefined ? "last" : Number(which)));
    const copy = copyOfChat(chat.workspace, chat.sessionId), names = namesIn(copy), touched = filesOfAnswer(chat.workspace, rows, answer), before = answer === null ? "this chat" : `answer ${answer}`, of = answer === null ? "This chat" : `Answer ${answer}`;
    // A bare word that is no file of the last answer is a word that this command does not know.
    if (which === undefined && /^\w+$/.test(name) && !touched.some(({ path }) => path.split("/").at(-1) === name)) throw new Error(HOW);
    const files = name === "" ? touched : orInChatBefore(chat.workspace, id, () => fileNamed(touched, name, of, copy));
    /** Why no file can go back now. The chat alone still can. */
    let why: string | null = null, plan: RewindPlan | null = null;
    try { assertRewindCanRun(); if (files.length > 0) plan = planSessionRewind(chat.workspace, chat.sessionId, answer === null ? 0 : answer - 1, null, files.map(({ path }) => path)); }
    catch (error) { if (!(error instanceof SessionRewindRefused)) throw error; why = error.message; }
    const there = answer === null || name !== "" || chat.copyWaits ? null : fromThere(chat, rows, answer, why === null);
    if (why !== null && there === null) throw new Error(why);
    const ofLater = <T extends { readonly path: string }>(all: readonly T[] = []): T[] => all.filter(({ path }) => ![...plan?.files ?? [], ...plan?.conflicts ?? []].some((file) => file.path === path));
    const more = ofLater(there?.both?.files), stay = ofLater(there?.both?.conflicts);
    if (files.length === 0) chat.say(`${of} changed no file with the file tools of AMC.`);
    if (plan !== null) chat.say(`Back to the state before ${before}:`);
    for (const back of plan?.files ?? []) {
      const { path, action } = back, later = files.find((file) => file.path === path)?.later ?? [];
      chat.say(`  ${names([back])}: ${DOES[action]}.${action !== "already" && later.length > 0 ? ` What answer ${later.join(", ")} wrote in it goes too.` : ""}`);
    }
    for (const stays of plan?.conflicts ?? []) chat.say(`  ${names([stays])}: ${STAYS[stays.reason]}`);
    if (more.length + stay.length > 0) {
      chat.say(files.length === 0 ? "With both, what later answers changed goes back:" : "With both, also what later answers changed:");
      for (const back of more) chat.say(`  ${names([back])}: ${DOES[back.action]}.`);
      for (const one of stay) chat.say(`  ${names([one])}: ${STAYS[one.reason]}`);
    }
    if (why !== null) chat.say(why);
    const moves = (one: RewindPlan | null | undefined): boolean => one?.files.some(({ action }) => action !== "already") === true;
    const can: Readonly<Record<Way, boolean>> = { files: moves(plan), both: moves(there?.both), chat: there !== null }, ways = (Object.keys(WAYS) as Way[]).filter((way) => can[way]);
    if ((can.files || can.both) && (plan?.uncoveredCalls ?? there!.both!.uncoveredCalls) > 0) chat.say("What a command, a helper or another program changed stays as it is.");
    if (!can.files && !can.both && files.length > 0 && why === null) chat.say("Nothing to put back.");
    if (ways.length === 0) return;
    if (can.files || can.both) chat.say("What the AI wrote in these files is gone afterwards.");
    if (there !== null) for (const way of ways) chat.say(WAYS[way]);
    if (there?.stepsStay) chat.say("The copy holds your questions and the finished answers. The steps with tools and the pictures stay in this chat.");
    const typed = (await chat.question(there === null ? `Type rewind to put ${files.length === 1 ? "it" : "them"} back, anything else changes nothing: `
      : `Type ${ways.join(", ").replace(/, (\w+)$/, " or $1")}, anything else changes nothing: `))?.trim().toLowerCase();
    const way = typed === "rewind" ? "files" : ways.find((one) => one === typed);
    if (way === undefined || !can[way]) { chat.say(can.files || can.both ? "No file was changed." : "Nothing was changed."); return; }
    if (way === "chat") { chat.own.openVault(); signChatBack(there!.chat); }
    else {
      const { results } = await executeSessionRewindBesideOthers(way === "both" ? there!.both! : plan!), done = results.filter(({ status }) => status !== "failed");
      for (const one of results) if (one.status === "failed") chat.error(`${names([one])} stays as it is, because it changed at that moment.`);
      const gone = done.filter(({ status }) => status === "removed"), back = done.filter(({ status }) => status !== "removed");
      if (back.length > 0) chat.say(`Put back: ${names(back)}.`);
      if (gone.length > 0) chat.say(`Taken away, because the AI had made ${gone.length === 1 ? "it" : "them"}: ${names(gone)}.`);
      if (way === "files") {
        if (done.length > 0) chat.say(`The AI does not know this yet. Tell it with your next question: I put ${name === "" ? "these files" : names(done)} back to the state before ${answer === null ? "this chat" : `your answer ${answer}`}.`);
        return;
      }
    }
    chat.change({ copy: "written" });
    chat.say(`Your next question goes on in a copy of this chat that ends before answer ${answer}. /fork cancel stays in this chat.`);
    if (way === "chat" && filesOfAnswer(chat.workspace, rows, answer, true).length > 0) chat.say("In the copy the AI does not know what changed in the files since then. Tell it if that matters.");
  }
};
