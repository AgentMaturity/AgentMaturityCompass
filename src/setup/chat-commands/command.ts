import type { NativeChatChildSummary } from "../nativeChatResult.js";
import type { NativeInteractiveSessionSummary } from "../nativeInteractiveNavigation.js";
import type { ChatOwn } from "./own.js";

/** What counts from the next question on. A part that is left out stays as it is. */
export interface ChatChange {
  /** Another AI of the same company. A recorded chat keeps the AI it began with, so it goes on in a copy. */
  readonly model?: string;
  /** Planning: the AI only reads. */
  readonly plan?: boolean;
  /** The recorded chat to go on with; null for a new chat. */
  readonly chat?: NativeInteractiveSessionSummary | null;
  /** Go on in a copy of this chat, or not after all. */
  readonly copy?: boolean;
}

/** What a command of the terminal chat sees, and how it speaks. Every value is the one of this moment. */
export interface ChatCommandView {
  readonly workspace: string;
  readonly agentId: string;
  readonly provider: string;
  readonly model: string | null;
  /** `none`, `echo` or `workspace`. */
  readonly tools: string;
  /** The recorded chat, or the one that the next question copies; null before the first answer. */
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
  /** Asks the person for one line. Null when the chat closes. */
  readonly question: (prompt: string) => Promise<string | null>;
  /** Runs another AMC command in this folder, as this agent, and gives back what it printed. */
  readonly amc: (words: readonly string[]) => Promise<{ readonly code: number | null; readonly stdout: string; readonly truncated: boolean; readonly cancelRequested: boolean }>;
  /** Changes what counts from the next question on, and tells the person about the AI. Throws when AMC refuses it. */
  readonly change: (next: ChatChange) => void;
  /** Only for the commands of the chat itself. */
  readonly own: ChatOwn;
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
