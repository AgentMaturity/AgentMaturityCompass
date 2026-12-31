/**
 * The chats of a person at the terminal: `amc sessions list`, and `amc session open`, `rename`, `away`, `back`, `find`,
 * `plan` and `delete`. The rows come from src/session/chatRows.ts; docs/CHATS.md explains the commands. `open` starts `amc chat`, which checks the
 * chat itself before it writes in it.
 */
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { createInterface } from "node:readline/promises";
import type { Command } from "commander";
import chalk from "chalk";
import { sayKeptToPlan } from "./cli-session-plan-command.js";
import { resolveAgentId } from "./fleet/paths.js";
import { ledgerDekPath } from "./ledger/encryption/dataKeys.js";
import { assertChatPerson, chatBy, chatNames, chatsNamed, listChats, LOCKED, nameStays, NoChatList, renameChat, shortNumbers, type ChatList, type ChatRow } from "./session/chatRows.js";
import { prepareForkConversation } from "./session/forkConversation.js";
import { faultWords } from "./session/recordFaults.js";
import { SessionHistoryRefused } from "./session/sessionHistoryReader.js";
import { resumeSession } from "./session/sessionResume.js";
import { holdsAnswer } from "./setup/nativeChatCopies.js";
import { loadChatSettings } from "./setup/nativeChatInput.js";
import { isPrivateChat, PRIVATE_COPY } from "./setup/nativeChatOpening.js";
import { WAITS } from "./setup/nativeInteractiveNavigation.js";
import { plainLines } from "./setup/terminalChoices.js";
import { chatVaultPassphrase, defaultChatVaultDeps } from "./setup/nativeChatVault.js";
import { blobCurrentKeyPath } from "./storage/blobs/blobKeys.js";
import type { ChatToDelete } from "./studio/nativeTaskDelete.js";
import { NativeTaskDescriptors } from "./studio/nativeTaskDescriptors.js";
import { UNREADABLE } from "./studio/nativeTaskNames.js";
import { noCopyWords } from "./studio/nativeTaskFork.js";
import { searchChats, searchWords } from "./studio/nativeTaskSearch.js";
import { chatMarks, markChats } from "./studio/nativeTaskLocalData.js";
import { isPersonOnlyProvider, NativeTaskServiceError, type NativeTaskProvider } from "./studio/nativeTaskTypes.js";
import { pathExists } from "./utils/fs.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";
import { unlockVault, vaultExists, vaultStatus } from "./vault/vault.js";

/** Starts another AMC command in this terminal and waits for its end. */
export type StartAmc = (args: readonly string[]) => Promise<number>;
const startAmc: StartAmc = async args => (await import("./setup/frontDoor.js")).attached(process.execPath, [...process.execArgv, process.argv[1]!, ...args], process.cwd(), process.env);

/** Asks a person at this terminal. Nobody else can say yes, so there is no option that answers. */
export type AskPerson = (question: string) => Promise<string>;
const askPerson: AskPerson = async question => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("AMC asks you first. Type this command yourself in a terminal.");
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try { return await prompt.question(question); } finally { prompt.close(); }
};

const say = (line: string): void => { console.log(escapeTerminalControls(line)); };
function when(at: number): string {
  const day = new Date(at), year = day.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" as const };
  return day.toLocaleString("en-GB", { day: "numeric", month: "short", ...year, hour: "2-digit", minute: "2-digit" });
}
const STATES: Readonly<Record<ChatRow["state"], string | null>> = { open: null, busy: "open in another window", stopped: "its last answer broke off", closed: "finished" };
function rowLine(row: ChatRow, number: string): string {
  const ai = row.ai && [row.ai.provider, row.ai.model].filter(Boolean).join(" ");
  return oneLineText([`${number}  ${row.name}`, when(row.at), row.messages === 1 ? "1 message" : `${row.messages} messages`, ai,
    row.waits === undefined ? null : WAITS[row.waits], row.begun === "browser" ? "begun in the browser" : null, row.state === "busy" && row.begun === "browser" ? "an answer is being written" : STATES[row.state], row.away ? "put away" : null, row.project === undefined ? null : `project ${row.project}`].filter(Boolean).join(" · "), 1024);
}

/** Without a name the person takes a chat from the list, the newest first. Null when they take none. */
async function chooseChat(workspace: string, list: ChatList, ask: AskPerson): Promise<ChatRow | null> {
  const rows = list.rows.filter(row => !row.away), short = shortNumbers(list.rows);
  if (rows.length === 0) throw new NativeTaskServiceError("CHAT_NOT_FOUND", 404, "There is no chat here yet. Start one: amc chat");
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Name the chat, by the letters in front of it or by its name: amc session open <chat>. To see them all: amc sessions list");
  const { rowPicker } = await import("./setup/starterAi.js");
  return rowPicker({ plain: plainLines(workspace), log: say, ask })("Go on with which chat?", rows.map(row => ({ name: rowLine(row, short.get(row.number)!), value: row })));
}

/** The lines of `amc sessions list`. A record that cannot be read stands first, for every agent, and is never left out. */
export function chatLines(list: ChatList, options: { readonly words?: string; readonly away?: boolean; readonly full?: boolean; readonly limit?: number } = {}): string[] {
  const { words = "", limit = 20 } = options, short = shortNumbers(list.rows);
  const chosen = words ? chatsNamed(list.rows, words) : list.rows.filter(row => row.away === (options.away === true));
  const put = words || options.away ? 0 : list.rows.length - chosen.length, more = chosen.length - limit, locked = list.notes.includes(LOCKED); // the note says why, once
  return [
    ...list.unreadable.map(entry => `${oneLineText(entry.sessionId)} · ${entry.disposition === "quarantined" ? "quarantined" : `cannot be read (${entry.code})`} · ${oneLineText(entry.reason, 1024)}`),
    ...chosen.slice(0, limit).map(row => rowLine(locked && row.name === UNREADABLE ? { ...row, name: "locked" } : row, options.full ? row.sessionId ?? row.number : short.get(row.number)!)),
    ...(chosen.length === 0 && words ? ["No chat has these words in its name."] : []),
    ...(chosen.length === 0 && !words && options.away ? ["Nothing is put away."] : []),
    ...(more > 0 ? [`${more} more. To see them, type: amc sessions list${words ? ` ${words}` : ""}${options.away ? " --away" : ""} --limit ${chosen.length}`] : []),
    ...(put > 0 ? [`Put away: ${put}. To see them, type: amc sessions list --away`] : []),
    ...list.notes
  ];
}
/** While an answer is being written, the record can change under the reader. Then AMC reads it again, a few times. This waits in place, so it is for commands only. */
export function readChats(workspace: string, agentId: string, json = false): ChatList {
  for (let again = 4; ; again -= 1) {
    try { return listChats(workspace, agentId); }
    catch (error) {
      if (!(error instanceof SessionHistoryRefused) || error.code !== "CHANGED") throw error;
      if (again === 0) throw json ? error : new Error("Something was recorded while AMC read. Try this command again.", { cause: error });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
}
/** The chats, or null when the record of the folder does not check out and AMC said so. A program (`json`) gets the exact reason as an error. */
export function chatsOrWhy(workspace: string, agentId: string, json = false): ChatList | null {
  try { return readChats(workspace, agentId, json); }
  catch (error) {
    if (json || !(error instanceof NoChatList)) throw error;
    console.error(chalk.red("AMC cannot show your chats, because the record of this folder does not check out."));
    for (const line of faultWords(error.findings, error.events, { named: chatNames(error.rows) })) console.error(line);
    process.exitCode = 1;
    return null;
  }
}

/** The same chats for a program. */
export const chatData = (list: ChatList, options: { readonly words?: string; readonly away?: boolean; readonly limit?: number }): readonly ChatRow[] =>
  (options.words ? chatsNamed(list.rows, options.words) : options.away ? list.rows.filter(row => row.away) : list.rows).slice(0, options.limit ?? 20);

/** The words and names of chats are locked with the keys of the folder. AMC asks for the passphrase only when a person sees the question.
 *  Nothing is asked where the keys open no words, as in a folder that keeps none yet. In unsigned mode they open those inside the record, but no file.
 *  A command that also `signs` asks in any case. */
export async function openVaultForChats(workspace: string, ask = process.stdout.isTTY === true, signs = false): Promise<"cancelled" | void> {
  if (!vaultExists(workspace) || vaultStatus(workspace).unlocked) return;
  const locks = [ledgerDekPath(workspace), ...(process.env.AMC_NO_SIGN === "1" ? [] : [blobCurrentKeyPath(workspace)])];
  if (!signs && !locks.some(pathExists)) return;
  const deps = defaultChatVaultDeps("it opens the words of your chats");
  let asked = false;
  const passphrase = await chatVaultPassphrase(workspace, { ...deps, ask: async (folder, opens) => {
    if (!ask) return null;
    asked = true;
    return deps.ask(folder, opens);
  } });
  if (passphrase !== null) unlockVault(workspace, passphrase);
  else if (asked) return "cancelled";
}

/** The record of a chat that the person names as in the list, for example by its first letters. Letters of two chats are refused. Anything else stays as it was typed. */
export function recordNamed(workspace: string, typed: string, agent?: string): string {
  if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(typed)) return typed;
  try { return chatBy(readChats(workspace, resolveAgentId(workspace, agent)).rows, typed).sessionId ?? typed; }
  catch (error) {
    if ((error as { code?: unknown }).code === "NATIVE_CHAT_AMBIGUOUS") throw error;
    return typed;
  }
}

/** Why the terminal cannot copy this chat, or null. The copy itself checks all of it again. */
function noCopy(workspace: string, list: ChatList, row: ChatRow): string | null {
  if (row.sessionId === null || row.messages === 0) return "Nothing was said in this chat yet.";
  try { prepareForkConversation(workspace, list.history.events.filter(event => event.session_id === row.sessionId)); return null; }
  catch (error) {
    return noCopyWords((error as { code?: unknown }).code);
  }
}

/** What `amc chat` needs to go on, or a reason in words. */
function goOn(workspace: string, list: ChatList, row: ChatRow): { readonly args: readonly string[]; readonly note?: string; /** The person says yes to a copy first. */ readonly asks?: true } | string {
  const ai = row.ai === null || isPersonOnlyProvider(row.ai.provider as NativeTaskProvider) ? [] : ["--provider", row.ai.provider, ...(row.ai.model === null ? [] : ["--model", row.ai.model])];
  const copy = ["--fork-from", row.sessionId!, "--as-begun", ...ai];
  if (row.sessionId !== null && isPrivateChat(workspace, row.sessionId)) return PRIVATE_COPY;
  if (row.begun === "browser" && row.state === "busy") return "An answer is being written in this chat. Wait for its end, then try again.";
  if (row.begun === "browser" || row.state === "closed") {
    const why = noCopy(workspace, list, row);
    if (why !== null) return row.begun === "browser" ? `${why} Go on with it in the browser.` : why;
    return { args: copy, note: row.begun === "browser"
      ? "This chat was begun in the browser. Going on makes a copy of it here. The chat in the browser stays as it is."
      : "This chat is finished. Going on makes a copy of it here. The old chat stays as it is." };
  }
  if (row.state === "busy" && !holdsAnswer(workspace, row.sessionId!)) return "This chat is open in another window, and its first answer is not finished. So there is nothing to copy yet.";
  if (row.state === "busy") return { args: copy, note: "This chat is open in another window. Close it there, or go on in a copy of it here.", asks: true };
  return { args: ["--session", row.sessionId!, ...(loadChatSettings(workspace, row.sessionId!) === null ? ai : [])] };
}

/** Closes a chat of the terminal for good, under the settings that it began with. */
function closeHere(workspace: string, list: ChatList, sessionId: string): void {
  const opened = list.history.events.find(event => event.session_id === sessionId && event.event_type === "session/open");
  const begun = JSON.parse(opened?.meta_json ?? "{}") as { agentId: string; harnessVersion: string; compositionDigest: string; policyDigest: string };
  try {
    const { service } = resumeSession({ workspace, sessionId, agentId: begun.agentId, harnessVersion: begun.harnessVersion, compositionDigest: begun.compositionDigest, policyDigest: begun.policyDigest,
      claimant: { pid: process.pid, hostId: hostname(), bootId: randomUUID(), startedAt: Math.round(Date.now() - process.uptime() * 1000) } });
    try { service.close({ reason: "closed" }); } finally { service.disposeWithoutClosing(); }
  } catch { throw new Error("AMC could not close this chat, so it deleted nothing. Try again in a moment."); }
}

async function deleteHere(workspace: string, list: ChatList, row: ChatRow, ask: AskPerson): Promise<void> {
  if (list.person === null) throw new Error(list.notes[0]);
  if (row.sessionId === null) throw new Error("Nothing was said in this chat yet, so there is nothing to delete.");
  if (row.state === "busy") throw new Error("This chat is open in another window. Close it there first.");
  const { assertDeletable, copiesOf, deleteChatWords, deleteQuestion, earlierParts, unlistedCopy } = await import("./studio/nativeTaskDelete.js");
  const descriptors = new NativeTaskDescriptors(workspace), all = [...descriptors.scan()];
  const chat: ChatToDelete = { number: row.number, agentId: list.agentId, sessionId: row.sessionId, earlier: earlierParts(all, row.number) };
  assertDeletable(workspace, chat);
  if (row.begun === "browser" && row.state !== "closed") throw new Error("This chat was begun in the browser and is not closed. Open it there and choose “Delete this chat” in its menu.");
  const copies = copiesOf(workspace, chat), others = list.rows.filter(other => copies.has(other.sessionId ?? ""));
  say(`Delete “${row.name}”? ${deleteQuestion(others.map(other => other.name), unlistedCopy(copies, others.map(other => other.sessionId), all))}`);
  if ((await ask("To delete it, type yes: ")).trim().toLowerCase() !== "yes") { say("AMC deleted nothing."); return; }
  if (row.state !== "closed") closeHere(workspace, list, row.sessionId);
  await deleteChatWords(workspace, chat, { account: list.person, descriptors });
  markChats(list.person, { [row.number]: { away: null, name: null, project: null } }, { workspace });
  say("The chat is deleted. AMC signed a note of it, without the words.");
}

/** Every chat of the person in which the words were said, each as soon as it is found. */
async function findSaid(workspace: string, list: ChatList, words: string, tell: (line: string) => void): Promise<void> {
  const short = shortNumbers(list.rows), rows = new Map(list.rows.map(row => [row.number, row]));
  let after: string | undefined, found = 0, unread = 0;
  do {
    const part = await searchChats(workspace, list.rows, words, { after });
    for (const { number, line } of part.hits) { tell(rowLine(rows.get(number)!, short.get(number)!)); tell(`    ${line}`); }
    found += part.hits.length; unread += part.unread; after = part.after ?? undefined;
  } while (after !== undefined);
  if (found === 0) tell("These words were not said in your chats. To look in the names, type: amc sessions list <words>");
  else tell("Go on with a chat: amc session open <number>");
  if (unread > 0) tell(`AMC could not read the words of ${unread === 1 ? "1 chat" : `${unread} chats`}.`);
  for (const note of list.notes) tell(note);
}

/** Puts away what nobody used for some days: not a pinned chat, and not one in which an answer is being written. */
function awayOlder(workspace: string, list: ChatList, olderThan: string): string {
  const days = Number(/^([1-9]\d{0,4})d?$/.exec(olderThan.trim())?.[1]);
  if (Number.isNaN(days)) throw new Error("Type the number of days, for example: --older-than 90d");
  if (list.person === null) throw new Error(list.notes[0]);
  const { marks } = chatMarks(list.person), before = Date.now() - days * 86_400_000;
  const old = list.rows.filter(row => row.at < before && !row.away && row.state !== "busy" && !marks[row.number]?.pinned);
  if (old.length === 0) return `No chat in the list is older than ${days === 1 ? "1 day" : `${days} days`}.`;
  markChats(list.person, Object.fromEntries(old.map(row => [row.number, { away: row.messages }])), { workspace });
  return `Put away: ${old.length === 1 ? "1 chat" : `${old.length} chats`}. To see them, type: amc sessions list --away`;
}

export function registerSessionListCommands(session: Command, start: StartAmc = startAmc, ask: AskPerson = askPerson): void {
  const withList = async (command: Command, act: (list: ChatList, workspace: string) => Promise<void> | void): Promise<void> => {
    const workspace = process.cwd(), { agent } = command.opts<{ agent?: string }>();
    let list: ChatList | null = null;
    try {
      assertChatPerson(workspace);
      await openVaultForChats(workspace);
      list = chatsOrWhy(workspace, resolveAgentId(workspace, agent));
      if (list !== null) await act(list, workspace);
    } catch (error) {
      console.error(chalk.red(oneLineText(error instanceof Error ? error.message : String(error), 1024)));
      if ((error as { code?: unknown }).code === "NATIVE_CHAT_NOT_FOUND") for (const note of list?.notes ?? []) console.error(note);
      process.exitCode = 1;
    }
  };
  const person = (command: Command, act: (list: ChatList, row: ChatRow, workspace: string, name: string) => Promise<void> | void): Command => command
    .option("--agent <id>", "Choose which agent's chats to use.")
    .action((chat: string, ...rest: unknown[]) => withList(rest.at(-1) as Command, (list, workspace) => act(list, chatBy(list.rows, chat), workspace, String(rest[0]))));
  const mark = (list: ChatList, row: ChatRow, workspace: string, away: number | null): string => {
    if (list.person === null) throw new Error(list.notes[0]);
    markChats(list.person, { [row.number]: { away } }, { workspace });
    return shortNumbers(list.rows).get(row.number)!;
  };

  session.command("open [chat] [question...]").description("Go on with one of your chats. Name it by the letters in front of it in amc sessions list or by its name, or choose it from the list.")
    .option("--agent <id>", "Choose which agent's chats to use.")
    .action((chat: string | undefined, question: string[], _options: unknown, command: Command) => withList(command, async (list, workspace) => {
      const row = chat === undefined ? await chooseChat(workspace, list, ask) : chatBy(list.rows, chat);
      if (row === null) return say("No chat was opened.");
      const next = goOn(workspace, list, row);
      if (typeof next === "string") throw new Error(next);
      say(row.name);
      if (next.note !== undefined) say(next.note);
      if (next.asks && (await ask("Make a copy? Type y (Enter cancels): ")).trim().toLowerCase() !== "y") return say("No chat was opened.");
      process.exitCode = await start(["chat", "--agent", list.agentId, ...next.args, ...question]);
    }));
  person(session.command("rename <chat> <name>").description("Give one of your chats another name. Name the chat by the letters in front of it in amc sessions list, or by its name. An empty name (\"\") brings back its first words."), (list, row, workspace, name) => {
    say(`The chat is now called: “${renameChat(workspace, list, row, name)}”`);
    const stays = nameStays(workspace, row);
    if (stays) say(stays);
  });
  session.command("away [chat]").description("Put a chat away. It leaves the list and does not end.")
    .option("--older-than <days>", "Put away all chats without a message for so many days, for example 90d. Pinned ones stay.")
    .option("--agent <id>", "Choose which agent's chats to use.")
    .action((chat: string | undefined, { olderThan }: { olderThan?: string }, command: Command) => withList(command, (list, workspace) => {
      if ((chat === undefined) === (olderThan === undefined)) throw new Error("Name one chat, or say how old: amc session away --older-than 90d");
      if (olderThan !== undefined) return say(awayOlder(workspace, list, olderThan));
      const row = chatBy(list.rows, chat!);
      say(`Put away: “${row.name}”. Its next message brings it back, or type: amc session back ${mark(list, row, workspace, row.messages)}`);
    }));
  person(session.command("back <chat>").description("Bring a chat that you put away back into the list."), (list, row, workspace) => {
    mark(list, row, workspace, null);
    say(`Back in the list: “${row.name}”`);
  });
  person(session.command("project <chat> <name>").description("Give one of your chats a project name. An empty name (\"\") takes it off."), (list, row, workspace, name) => {
    if (list.person === null) throw new Error(list.notes[0]);
    const { project } = markChats(list.person, { [row.number]: { project: name } }, { workspace })[row.number] ?? {};
    say(project === undefined ? `This chat has no project now: “${row.name}”` : `“${row.name}” belongs to “${project}” now. To see what your projects cost, type: amc usage --by project`);
  });
  person(session.command("delete <chat>").description("Delete the words of one of your chats, after a question. A signed note stays."), (list, row, workspace) => deleteHere(workspace, list, row, ask));
  const plan = session.command("plan <chat>").description("Compare the files that a chat changed with the files that its plan named.").option("--json", "Output as JSON");
  person(plan, (_list, row, workspace) => { sayKeptToPlan(workspace, row.sessionId, plan.opts<{ json?: boolean }>().json === true); });
  session.command("find <words...>").description("Find the chats in which you or the AI said these words.")
    .option("--agent <id>", "Choose which agent's chats to use.")
    .action((words: string[], _options: unknown, command: Command) => withList(command, async (list, workspace) => {
      searchWords(words.join(" "));
      await findSaid(workspace, list, words.join(" "), say);
    }));
}
