/**
 * Everything of one person as one zip (docs/CHATS.md): their chats with every word, what AMC keeps about them, and the settings
 * they chose. It only calls what the pages use, so it holds nothing that the person could not save one by one. No key and no
 * password goes in, no private chat, and no chat that somebody else could have written.
 */
import { setImmediate } from "node:timers/promises";
import { listVerifiedUsers, usersConfigPath } from "../auth/authApi.js";
import { createZipArchive, type ZipEntryInput } from "../evidence/zip.js";
import { listAgents } from "../fleet/registry.js";
import { listChats, type ChatRow } from "../session/chatRows.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import { settingsView } from "../settings/settingsView.js";
import { settingsFile } from "../settings/transfer.js";
import { chatFile } from "../studio/nativeTaskExport.js";
import { NativeTaskServiceError } from "../studio/nativeTaskTypes.js";
import { oldChats } from "../studio/oldChats.js";
import { pathExists } from "../utils/fs.js";
import { aboutYouView } from "./aboutYouView.js";

// ponytail: the zip is made in memory. Write it to the disk part by part when somebody has more than this.
const MOST_BYTES = 200 * 1024 * 1024;

export interface TakenOut {
  readonly zip: Buffer;
  readonly chats: number;
  readonly lines: number;
  readonly settings: number;
  /** What is not in the zip, and why, in sentences. */
  readonly left: readonly string[];
}
interface Asked {
  readonly workspace: string;
  /** Whose lines and settings these are. */
  readonly person: string;
  /** The person who signed in on the page. Without it, the one at this terminal. */
  readonly signedIn?: string;
  /** Throws once the person is no longer signed in. */
  readonly still?: () => void;
}

/** The record of a terminal chat does not say who wrote it, so it belongs to somebody only where one account exists. */
const oneAccount = (workspace: string): boolean => !pathExists(usersConfigPath(workspace)) || listVerifiedUsers(workspace).users.length < 2;
const json = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
/** Every program that opens a zip can read such a name. The whole name stands in chats.json. */
const fileName = (row: ChatRow, at: number): string =>
  `chats/${String(at + 1).padStart(3, "0")} ${row.name.normalize("NFKD").replace(/[^A-Za-z0-9 _-]+/g, "").replace(/ +/g, " ").trim().slice(0, 50) || "chat"}.html`;

const readMe = (saved: number, left: readonly string[]): string => [
  "What AMC keeps of you in this workspace", "",
  `chats/          ${saved} ${saved === 1 ? "chat" : "chats"} with every word. Open a file in a browser.`,
  "chats.json      The list of all your chats: name, AI, project, day.",
  "about-you.json  The sentences that AMC keeps about you, your text for every AI, your own way of answering, and which AI companies do not get them.",
  "settings.json   The settings that you chose, with your name for commits, the words that you hide from an AI, and the sentences about you. Another AMC takes them with Bring settings from a file.", "",
  "These files are not locked. Whoever gets them can read them.",
  "AMC puts no key and no password in here. When you typed one into a chat, AMC hid it where it recognized it.",
  "Files and records of agents belong to the workspace, so they are not in here.",
  ...(left.length === 0 ? [] : ["", "Not in here:", ...left.map(one => `- ${one}`)]), ""].join("\n");

export async function takeOut({ workspace, person, signedIn, still = () => undefined }: Asked): Promise<TakenOut> {
  const left: string[] = [], lists = [...new Set(["default", ...listAgents(workspace).map(({ id }) => id)])].map(id => listChats(workspace, id, signedIn === undefined ? {} : { signedIn }));
  const found = [...new Map(lists.flatMap(({ rows }) => rows).map(row => [row.number, row])).values()], alone = oneAccount(workspace);
  const ofPerson = found.filter(row => alone || row.begun === "browser"), rows = ofPerson.filter(row => !row.private), secret = ofPerson.length - rows.length;
  if (secret > 0) left.push(`${secret === 1 ? "One private chat" : `${secret} private chats`}. A copy would stay when you end ${secret === 1 ? "it" : "them"}.`);
  if (ofPerson.length < found.length) left.push(`${found.length - ofPerson.length} chats of the terminal. Their records do not say who wrote them, and this workspace has several accounts.`);
  left.push(...new Set(lists.flatMap(({ notes }) => notes)));

  const files: ZipEntryInput[] = [], kept: { readonly row: ChatRow; readonly file: string | null }[] = [];
  let bytes = 0;
  for (const [at, row] of rows.entries()) {
    still();
    await setImmediate(); // a page of somebody else must not wait for all of it
    const file = fileName(row, at), why = row.sessionId === null ? "Nothing was said in it." : bytes >= MOST_BYTES ? "The file has no more room. Save this chat by itself." : null;
    try {
      if (row.sessionId === null || why !== null) throw new NativeTaskServiceError("LEFT_OUT", 409, why ?? "");
      const words = Buffer.from(chatFile(workspace, row.sessionId, "html").text);
      bytes += words.length;
      files.push({ path: file, bytes: words, modifiedTs: row.at });
      kept.push({ row, file });
    } catch (error) {
      if (!(error instanceof NativeTaskServiceError || error instanceof SessionHistoryRefused)) throw error;
      left.push(`The chat "${row.name}". ${error instanceof NativeTaskServiceError ? error.message : "Its record did not pass its checks."}`);
      kept.push({ row, file: null });
    }
  }

  const about = aboutYouView(workspace, person), settings = settingsView(person), chosen = settings.settings.filter(({ from }) => from === "you");
  if (about.damaged) left.push("The sentences about you. AMC cannot read their file. Your name for commits and the words that you hide from an AI are not in settings.json then.");
  if (settings.problem !== null) left.push(`Your settings. ${settings.problem}`);
  const old = oldChats(person);
  if (old.problem !== null || old.chats.length > 0) left.push("Your old chats from other programs. AMC did not record them, and the page Old chats has them.");
  still();
  const zip = createZipArchive([...files,
    { path: "chats.json", bytes: json(kept.map(({ row: { name, begun, ai, at, messages, project, away }, file }) => ({ name, begun, ai, at: new Date(at).toISOString(), messages, ...(project === undefined ? {} : { project }), away, file }))) },
    { path: "about-you.json", bytes: json({ on: about.on, lines: about.lines, always: about.always, way: about.way, order: about.order, work: about.work, hiddenFrom: about.hiddenFrom }) },
    { path: "settings.json", bytes: Buffer.from(settingsFile(person, !about.damaged)) },
    { path: "read-me.txt", bytes: Buffer.from(readMe(files.length, left)) }]);
  return { zip, chats: files.length, lines: about.lines.length, settings: chosen.length, left };
}
