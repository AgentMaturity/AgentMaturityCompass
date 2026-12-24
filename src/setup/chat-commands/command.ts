import type { NativeChatChildSummary } from "../nativeChatResult.js";

/** What counts from the next question on. A part that is left out stays as it is. */
export interface ChatChange {
  /** How the AI answers: a value of the setting `chat.style`. */
  readonly style?: string;
}

/** What a command of the terminal chat sees, and how it speaks. */
export interface ChatCommandView {
  readonly workspace: string;
  readonly agentId: string;
  readonly provider: string;
  readonly model: string | null;
  /** `none`, `echo` or `workspace`. */
  readonly tools: string;
  /** How the AI answers. Null: this agent keeps its own instruction. */
  readonly style: string | null;
  /** Whether the AI gets what AMC knows about the person. */
  readonly aboutMe: boolean;
  /** The recorded chat; null before the first answer. */
  readonly sessionId: string | null;
  /** The next question goes on in a copy, so `sessionId` is the chat before it. */
  readonly copyWaits: boolean;
  /** The answers of this chat, what they used and how they ended. */
  readonly summary: NativeChatChildSummary | null;
  readonly change: (next: ChatChange) => void;
  /** Words for the person, broken at the width of the window. */
  readonly say: (line: string) => void;
  /** A line as it is: an address, a command to copy, a table. */
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
  /** Asks the person for one line. Null when the chat closes. */
  readonly question: (prompt: string) => Promise<string | null>;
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
