import type { NativeValidationPlan } from "../../agent/nativeValidation.js";
import type { NativeChatChildSummary } from "../nativeChatResult.js";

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
  /** Plan mode is on: the AI only reads. */
  readonly planMode: boolean;
  /** The checks that decide whether work is finished: the chosen ones, else the signed ones of the folder. Null when there is none. */
  readonly checks: () => NativeValidationPlan | null;
  /** One run of its own with the AI, tools and rules of this chat. A question for a yes comes to the person. */
  readonly run: (flags: readonly string[], prompt: string) => Promise<{ readonly stdout: string }>;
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
