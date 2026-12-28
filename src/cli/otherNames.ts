/**
 * What people type who know Claude Code, Codex or pi. `asAmcCalls` gives the words of AMC's own command where it does the
 * same, and `calledByOthers` names AMC's commands for a word that is no command here. docs/CHAT_WITH_AN_AI.md shows both.
 * The page and the terminal chat have tables of their own: console/assets/look/otherNames.js and setup/chat-commands/find.ts.
 */

import { SURFACES } from "../surfaces/card.js";

const ASK = ["ask"], CONTINUE = ["chat", "--continue"], OPEN = ["session", "open"];
/** The first word stands for these words. What comes behind it goes along. */
const SAME: ReadonlyMap<string, readonly string[]> = new Map([
  ["-p", ASK], ["--print", ASK], ["exec", ASK], ["-c", CONTINUE], ["--continue", CONTINUE], ["-r", OPEN], ["--resume", OPEN], ["resume", OPEN],
  ["--ai", ["chat", "--ai"]], ["--model", ["chat", "--model"]], ["--effort", ["chat", "--effort"]]
]);

/** These words alone printed only their help. `score` alone asks its questions, so it is not here. */
const CARDS: ReadonlySet<string> = new Set(SURFACES.filter(name => name !== "score"));

/**
 * Groups of commands that have a list. Their name alone shows it, and `--help` says what else they do. Each of these lists only reads and stays on
 * this computer. `models list` asks the AI companies for their models, so `amc models` alone is not one of them.
 */
const LISTS: ReadonlyMap<string, readonly string[]> = new Map([["rules", ["rules", "show"]], ["session", ["sessions", "list"]],
  ...["backup", "credentials", "mcp", "pass", "sessions", "skills"].map((name): [string, string[]] => [name, [name, "list"]])]);
/** Whether these words show a list and name no command behind the group. */
export const showsListAlone = (words: readonly string[]): boolean => words.length === 1 && LISTS.has(words[0]!);

/** `session` and `sessions` take the same words, so nobody has to know which one it is. */
const OF_ONE_CHAT: ReadonlySet<string> = new Set(["open", "rename", "away", "back", "project", "delete", "plan", "find", "show", "check", "changes", "rewind", "commit", "export", "latest"]);

/** The words of a command line, without the program itself, as AMC calls them. */
export function asAmcCalls(words: readonly string[]): string[] {
  const [first = "", second = "", ...rest] = words, own = SAME.get(first);
  if (/\S\s+\S/.test(first)) return ["chat", ...words]; // `amc "What is in this folder?"`: no command has a space in it
  if (words.length === 1 && CARDS.has(first)) return ["look", first];
  if (showsListAlone(words)) return [...LISTS.get(first)!];
  if (first === "sessions" && OF_ONE_CHAT.has(second)) return ["session", ...words.slice(1)];
  if (first === "session" && ["list", "bring", "brought"].includes(second)) return ["sessions", ...words.slice(1)];
  if (own === CONTINUE && SAME.get(second) === ASK) return ["ask", "--continue", ...rest];
  if (own === OPEN && second === "--last") return [...CONTINUE, ...rest];
  if (first === "config" && ["get", "list", "set"].includes(second)) return ["settings", second, ...rest];
  if (first === "settings" && /^[a-z]+\.[a-z0-9.-]+$/.test(second)) return ["settings", rest.every(word => word.startsWith("-")) ? "get" : "set", second, ...rest];
  return own === undefined ? [...words] : [...own, ...words.slice(1)];
}

const CHATS = ["sessions list", "session open", "session find"], ADD_ONS = ["plugin list", "skills plugins"], CHANGED = ["session changes", "session rewind"];
const CALLED: ReadonlyMap<string, readonly string[]> = new Map([
  ["agents", ["agent list", "sessions list"]], ["apply", CHANGED], ["auth", ["login", "credentials list", "account"]], ["chats", CHATS], ["conversations", CHATS],
  ["cost", ["usage", "models list"]], ["diff", CHANGED], ["extensions", ADD_ONS], ["logout", ["credentials unset", "account"]], ["model", ["models list", "models first"]],
  ["new", ["chat"]], ["permissions", ["rules"]], ["plugins", ADD_ONS], ["rewind", CHANGED], ["theme", ["settings list look"]], ["undo", ["session rewind", "settings undo"]]
]);
/** AMC's own commands for a word that another assistant has, or undefined. */
export const calledByOthers = (word: string): readonly string[] | undefined => CALLED.get(word.trim().toLowerCase());
