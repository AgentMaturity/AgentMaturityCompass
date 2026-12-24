import type { ChatServers } from "../../mcp/mcpForChat.js";
import type { NativeChatChildSummary } from "../nativeChatResult.js";

/** The tool programs of the terminal chat. */
export interface ChatToolPrograms {
  /** The AMC home that keeps the programs of this person, when the chat was started with one. */
  readonly home: string | undefined;
  /** The ones that the next question brings along because they are on. */
  readonly now: ChatServers;
  /** The short names of the ones that were named when the chat began. They stay for the whole chat. */
  readonly named: readonly string[];
  /** What the last answer really started. */
  readonly last: () => readonly string[];
  /** From the next question on these. A recorded chat goes on in a copy. Gives back what else the person should know. */
  readonly use: (servers: ChatServers) => readonly string[];
}

/** What a command of the terminal chat sees, and how it speaks. */
export interface ChatCommandView {
  readonly workspace: string;
  readonly agentId: string;
  readonly provider: string;
  readonly model: string | null;
  /** `none`, `echo` or `workspace`. */
  readonly tools: string;
  /** The recorded chat; null before the first answer. */
  readonly sessionId: string | null;
  /** The next question goes on in a copy, so `sessionId` is the chat before it. */
  readonly copyWaits: boolean;
  /** The answers of this chat, what they used and how they ended. */
  readonly summary: NativeChatChildSummary | null;
  /** Words for the person, broken at the width of the window. */
  readonly say: (line: string) => void;
  /** A line as it is: an address, a command to copy, a table. */
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
  /** Asks the person for one line. Null when the chat closes, or when `signal` ends the question. */
  readonly question: (prompt: string, signal?: AbortSignal) => Promise<string | null>;
  readonly servers: ChatToolPrograms;
  /** Runs another AMC command in this folder, as this agent, and gives back what it printed. */
  readonly amc: (words: readonly string[]) => Promise<{ readonly code: number | null; readonly stdout: string; readonly truncated: boolean }>;
}

/** A command that a person types in the terminal chat: `/name words`. One file each in this folder, joined in index.ts. */
export interface ChatCommand {
  readonly name: string;
  /** One sentence for /help. */
  readonly description: string;
  /** It changes something, so AMC notes in its history that it ran. */
  readonly changes?: true;
  /** A text that comes back is the person's next question to the AI. An error that is thrown is shown to the person. */
  readonly run: (words: string, chat: ChatCommandView) => Promise<string | void>;
}
