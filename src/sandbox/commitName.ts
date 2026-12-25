/**
 * "Your name in commits of an AI": the person's own setting, handed to the commands of their chats in the four names
 * that Git reads. A folder that holds a name of its own keeps it. The row of a command says only that these names were
 * there (homeForRecord), never what they hold.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findDeniedCommand, readShellCommand } from "../enforce/shellCommandJudge.js";
import { settingsOf } from "../settings/settingsStore.js";
import { terminalPerson } from "../you/aboutYouPerson.js";

/** `undefined`: nobody said whose chat this is, so it is the person at this terminal. */
let chatOf: string | null | undefined;
/** Studio starts the program of a chat and says whose chat it is. Null: nobody with an account. */
export function commitsFor(person: string | null): void { chatOf = person; }
export const personOfChat = (workspace: string): string | null => chatOf === undefined ? terminalPerson(workspace) : chatOf;
/** Studio said that nobody with an account stands behind this chat. Otherwise null means that AMC could not find out. */
export const nobodysChat = (): boolean => chatOf === null;

const WRITTEN = /^([^<>]+?) *<([^<>\s]+@[^<>\s]+)>$/u;

export function commitNames(workspace: string): Readonly<Record<string, string>> {
  let written: RegExpExecArray | null = null;
  try {
    written = WRITTEN.exec(settingsOf(personOfChat(workspace), { workspace }).get("code.chat-name").trim());
    if (written === null || namedHere(workspace)) return {};
  } catch { return {}; } // Git then says that it does not know the person, and AMC says what to type
  const [, name, address] = written as unknown as readonly [string, string, string];
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: address, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: address };
}

/** Whether this command makes a commit and Git would not know whose it is. A command that names somebody itself is left alone. */
export function commitWithoutName(workspace: string, person: string, command: string): boolean {
  if (!command.includes("commit") || /user\.email|GIT_(?:AUTHOR|COMMITTER)_/iu.test(command)) return false;
  if (!findDeniedCommand(/^git commit(?: |$)/u, readShellCommand(command))) return false;
  try { return !WRITTEN.test(settingsOf(person, { workspace }).get("code.chat-name").trim()) && !namedHere(workspace); } catch { return false; }
}

/** ponytail: reads the settings of an ordinary Git folder only. In a second working folder of Git the person's name counts. */
function namedHere(workspace: string): boolean {
  try { return /^\s*(?:\[user\]\s*)?email\s*=/im.test(readFileSync(join(workspace, ".git", "config"), "utf8")); } catch { return false; }
}
