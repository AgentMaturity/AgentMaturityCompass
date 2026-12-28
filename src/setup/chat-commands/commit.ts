import { copyOfChat } from "../../cli/copyOption.js";
import { commitChange, commitPlan, suggestedWords, type CommitPlace } from "../../toolhub/commitChange.js";
import { commitCommand, commitWords, FILTERED, HOOKS_WAIT, NO_COMMIT, STAYS_OUT } from "../../toolhub/personCommit.js";
import { branchOf } from "../../toolhub/copyPlaces.js";
import { oneLineText } from "../../utils/terminalEscape.js";
import { interactiveOperator, operatorRefusalText } from "../../vault/operatorContext.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

/** The name of a file. A line break in it stays in its line. */
const shown = (path: string): string => oneLineText(path, 1000);
type Speaks = Pick<ChatCommandView, "workspace" | "sessionId" | "say" | "log" | "question">;

/** The files a person means: nothing for the ones of this chat, `all`, or numbers of the list. Null when AMC did not understand. */
export function chosenFiles<T extends { readonly mine: boolean; readonly closed: boolean }>(files: readonly T[], words: string): readonly T[] | null {
  if (words === "" || words === "all") return files.filter(({ mine, closed }) => !closed && (words === "all" || mine));
  const numbers = words.split(/[\s,]+/).filter(Boolean).map(Number);
  if (numbers.some((one) => !Number.isInteger(one) || files[one - 1] === undefined)) return null;
  return files.filter((_, at) => numbers.includes(at + 1));
}

/** The person chooses the files and the words, sees what the commit will hold, and types commit. `/commit` and `amc session commit` ask the same. */
export async function commitInTerminal(words: string, { workspace, sessionId, say, log, question }: Speaks, backend?: CommitPlace["backend"]): Promise<void> {
  const operator = interactiveOperator({ workspace });
  if (!operator.ok) throw new Error(`Only a person at a terminal can make a commit here, and ${operatorRefusalText(operator)}. ${NO_COMMIT}`);
  if (sessionId === null) { say("Nothing changed in this chat yet."); return; }
  const folderCopy = copyOfChat(workspace, sessionId);
  const place: CommitPlace = { workspace, sessionId, person: terminalPerson(workspace), ...(folderCopy !== undefined && { folderCopy }), ...(backend && { backend }) }, plan = await commitPlan(place), { files, problem } = plan;
  if (files.length === 0) { say(`Nothing is open in ${folderCopy ?? "this Git folder"}. Every change is in a commit.`); return; }
  if (problem !== null && !problem.byHand) { say(problem.words); for (const command of problem.commands) log(`  ${command}`); return; }
  say(`Open changes in ${folderCopy === undefined ? "this Git folder" : `${folderCopy}, a copy of this folder. The commit goes on its branch ${branchOf(folderCopy)}`}. This chat changed the ones with a star:`);
  for (const [at, { path, kind, mine, closed }] of files.entries()) say(`  ${at + 1}${mine ? " *" : ""} ${shown(path)}${kind === "changed" ? "" : ` (${kind})`}${closed ? `. ${STAYS_OUT}` : ""}`);
  if (plan.more) say("There are more files than AMC can list.");
  const any = files.some(({ mine, closed }) => mine && !closed);
  const answer = await question(`Which files? ${any ? "Enter for the ones with a star, " : ""}all, or numbers such as 1 3: `);
  if (answer === null) return;
  const chosen = chosenFiles(files, answer.trim().toLowerCase());
  if (chosen === null || chosen.length === 0) { say(`${chosen === null ? "That is no number of the list." : "No file was chosen."} ${NO_COMMIT}`); return; }
  let message = words;
  if (message === "") {
    const ready = suggestedWords(plan.first, chosen.map(({ path, kind }) => ({ path: shown(path), kind }))), typed = await question(`What did you change? Enter for: ${ready.split("\n")[0]!}\n> `);
    if (typed === null) return;
    message = typed.trim() || ready;
  }
  const command = commitCommand({ files: chosen, words: [...commitWords(message), plan.end].filter(Boolean) });
  const filtered = chosen.find((file) => file.filtered);
  if (problem !== null || filtered !== undefined) { say(problem?.words ?? `${shown(filtered!.path)}: ${FILTERED}`); log(`  ${command}`); return; }
  say(`This commit holds ${chosen.length === 1 ? "1 file" : `${chosen.length} files`}, in the name of ${plan.who!.name} <${plan.who!.address}>:`);
  for (const line of [...message.split("\n"), ...plan.end.split("\n").filter(Boolean)]) say(`  ${line}`);
  if (plan.hooks) { say(HOOKS_WAIT); log(`  ${command}`); }
  const done = await commitChange(place, { files: chosen.map(({ path, mark }) => ({ path, mark })), message }, undefined,
    async () => (await question("Type commit to make it, anything else changes nothing: "))?.trim().toLowerCase() === "commit");
  if (done === null) { say(NO_COMMIT); return; }
  say(`${done.commit === null ? "The commit" : `Commit ${done.commit.slice(0, 10)}`} is made. Nothing was sent anywhere.`);
  if (done.record === null) say("AMC could not write the last row of its record about it.");
}

export const commit: ChatCommand = {
  name: "commit",
  pro: true,
  group: "files",
  words: "[words]",
  description: "Make a Git commit of files you choose",
  changes: true,
  run: async (words, chat) => commitInTerminal(words, chat)
};
