import { MOST_PARTS, checkSources, cleanParts, partAsk, planAsk, reportAsk, sourcesIn, studyIn, type Study, type StudyTurn } from "../../console/assets/chat/studyWords.js";
import { readNativeTaskProjection } from "../../studio/nativeTaskProjection.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

/** As much as one message of the page may have, so that the page can go on with a search of the terminal. */
const MOST_BYTES = 16_384;
const GO_ON = "Type /research to go on.";
interface Turn extends StudyTurn { readonly files: readonly string[] }

/** The questions and answers of the checked record. `whole`: the last answer is complete. */
function turnsOf({ workspace, sessionId, agentId }: ChatCommandView): { readonly turns: readonly Turn[]; readonly whole: boolean } {
  if (sessionId === null) return { turns: [], whole: true };
  const { events, ending } = readNativeTaskProjection(workspace, sessionId, agentId), opened = new Map<string, string>();
  const turns: { you: string; say: string; files: string[] }[] = [];
  for (const { kind, text, file, status, toolCallId = "" } of events) {
    const turn = turns.at(-1);
    if (kind === "user") turns.push({ you: text, say: "", files: [] });
    else if (kind === "assistant" && turn) turn.say += text;
    if (kind === "tool" && file && text.startsWith("fs.read")) opened.set(toolCallId, file);
    const read = status === "completed" ? opened.get(toolCallId) : undefined;
    if (read !== undefined && turn && !turn.files.includes(read)) turn.files.push(read);
  }
  return { turns, whole: ending === "complete" };
}

const studyNow = (chat: ChatCommandView): Study<Turn> | null => {
  const { turns, whole } = turnsOf(chat);
  return studyIn(turns, whole);
};

/** The person changes the plan line by line. `shown`: it stands above already. Null when nothing starts. */
async function agreed(chat: ChatCommandView, offer: readonly string[], shown: boolean): Promise<readonly string[] | null> {
  let parts = cleanParts(offer), fresh = shown;
  for (;;) {
    if (!fresh) chat.say("The plan:");
    if (!fresh) for (const [at, part] of parts.entries()) chat.say(`  ${at + 1}. ${escapeTerminalControls(part)}`);
    chat.say(`This takes ${parts.length + 1} answers with the report. To change it, type 2 and new words for part 2, 2 alone to take it out, or + and words to add a part.`);
    const typed = (await chat.question("Enter starts, no stops: "))?.trim();
    if (typed === undefined || /^(?:n|no|stop)$/i.test(typed)) return null;
    if (typed === "") return parts;
    fresh = false;
    const [, number, words = ""] = /^(\+|\d{1,2})[.)]?(?:\s+(.*))?$/.exec(typed) ?? [], at = Number(number) - 1;
    if (number === "+" && words && parts.length < MOST_PARTS) parts = cleanParts([...parts, words]);
    else if (parts[at] !== undefined && (words || parts.length > 1)) parts = cleanParts(parts.flatMap((part, index) => index === at ? words || [] : part));
    else chat.say(number === "+" && words ? `A plan has at most ${MOST_PARTS} parts.` : "AMC did not understand that. Nothing changed.");
  }
}

function showSources(chat: ChatCommandView, { you, say }: Turn): void {
  const sources = sourcesIn(you), { all, without } = checkSources(say, new Set(sources.map(({ n }) => n)));
  chat.say(sources.length > 0 ? "Sources:" : "This report has no source.");
  for (const { n, url, file } of sources) chat.log(`  ${n}. ${escapeTerminalControls(url ?? file ?? "")}`);
  if (all > 0) chat.say(`${without.length > 0 ? `${all - without.length} of ${all} sentences name` : "Every sentence names"} a source. AMC checked only that the number is on this list. Read the source before you rely on it.`);
  for (const one of without.slice(0, 10)) chat.say(`  Without a source: ${escapeTerminalControls(one)}`);
  if (without.length > 10) chat.say(`  And ${without.length - 10} more.`);
}

export const research: ChatCommand = {
  name: "research",
  group: "ai",
  words: "[question]",
  description: "Plan, look in the files, write a report",
  async run(words, chat) {
    if (chat.tools !== "workspace") throw new Error("For research the AI has to read the files of this folder. Start the chat with amc chat --tools workspace. AMC looks on the web only in the app.");
    let study = words === "" ? studyNow(chat) : null;
    if (words === "" && (study === null || study.report)) throw new Error("Type what you want to find out, for example /research What do the contracts say about notice?");
    if (study === null) {
      await chat.send(planAsk(words));
      study = studyNow(chat);
    }
    let parts = study?.parts ?? null;
    if (parts === null) {
      if (!study?.offer) { chat.say("The AI wrote no plan, so nothing starts."); return; }
      parts = await agreed(chat, study.offer.length > 0 ? study.offer : [study.question], words !== "" && study.offer.length > 0);
      if (parts === null) { chat.say("Nothing starts. Type /research to see the plan again."); return; }
    }
    for (let at = study?.next ?? 0; at < parts.length; at += 1) {
      chat.say(`Part ${at + 1} of ${parts.length}: ${escapeTerminalControls(parts[at]!)}`);
      await chat.send(partAsk(parts, at, "folder"));
      const now = studyNow(chat);
      if ((now?.next ?? 0) <= at) { chat.say(`This part is not complete. ${GO_ON}`); return; }
      study = now;
    }
    chat.say("Now the report.");
    const files = new Set((study?.answers ?? []).flatMap((turn) => turn?.files ?? []));
    await chat.send(reportAsk([...files].filter((file) => !/[\n\r]/.test(file)).map((file) => ({ file })), MOST_BYTES));
    const report = studyNow(chat)?.report;
    if (report) showSources(chat, report); else chat.say(`The report is not complete. ${GO_ON}`);
  }
};
