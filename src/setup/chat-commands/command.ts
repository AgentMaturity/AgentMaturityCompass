import type { NativeValidationPlan } from "../../agent/nativeValidation.js";
import type { ChatServers } from "../../mcp/mcpForChat.js";
import type { NativeChatChildSummary } from "../nativeChatResult.js";
import type { NativeInteractiveSessionSummary } from "../nativeInteractiveNavigation.js";
import type { ChatOwn } from "./own.js";

/** The tool programs of the terminal chat. Another list counts through `change`. */
interface ChatToolPrograms {
  /** The AMC home that keeps the programs of this person, when the chat was started with one. */
  readonly home: string | undefined;
  /** The ones that the next question brings along because they are on. */
  readonly now: ChatServers;
  /** The short names of the ones that were named when the chat began. They stay for the whole chat. */
  readonly named: readonly string[];
  /** What the last answer really started. */
  readonly last: () => readonly string[];
}

/** What counts from the next question on. A part that is left out stays as it is. */
export interface ChatChange {
  /** How the AI answers: a value of the setting `chat.style`. */
  readonly style?: string;
  /** Planning: the AI only reads. */
  readonly plan?: boolean;
  /** The recorded chat to go on with; null for a new chat. */
  readonly chat?: NativeInteractiveSessionSummary | null;
  /** The copy of the folder that a new chat works in. Without it the new chat works in the folder itself. True: where this chat works, as long as that copy stands. */
  readonly folderCopy?: string | true;
  /** Go on in a copy of this chat, or not after all. "written": the person agreed that the steps and pictures stay behind. */
  readonly copy?: boolean | "written";
  /** The tool programs of the chat. A recorded chat goes on in a copy. */
  readonly servers?: ChatServers;
}

/** What a command of the terminal chat sees, and how it speaks. Every value is the one of this moment. */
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
  /** The recorded chat, or the one that the next question copies; null before the first answer. */
  readonly sessionId: string | null;
  /** The next question goes on in a copy, so `sessionId` is the chat before it. */
  readonly copyWaits: boolean;
  /** The answers of this chat, what they used and how they ended. */
  readonly summary: NativeChatChildSummary | null;
  /** The checks that decide whether work is finished: the chosen ones, else the signed ones of the folder. Null when there is none. */
  readonly checks: () => NativeValidationPlan | null;
  /** One run of its own with the AI, tools and rules of this chat. A question for a yes comes to the person. */
  readonly run: (flags: readonly string[], prompt: string) => Promise<{ readonly stdout: string }>;
  /** Words for the person, broken at the width of the window. */
  readonly say: (line: string) => void;
  /** A line as it is: an address, a command to copy, a table. */
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
  /** Asks the person for one line. Null when the chat closes, or when `signal` ends the question. */
  readonly question: (prompt: string, signal?: AbortSignal) => Promise<string | null>;
  readonly servers: ChatToolPrograms;
  /** Runs another AMC command in this folder, as this agent, and gives back what it printed. `input` is what it reads. */
  readonly amc: (words: readonly string[], input?: string) => Promise<{ readonly code: number | null; readonly stdout: string; readonly truncated: boolean; readonly cancelRequested: boolean }>;
  /** The switches that the next question gets: the AI, the tools, the limits, what asks first. */
  readonly switches: () => readonly string[];
  /** Changes what counts from the next question on. Gives back what the person should know about the tool programs. Throws when AMC refuses it. */
  readonly change: (next: ChatChange) => readonly string[];
  /** Shows a numbered list and gives back what the person takes. Null when the person takes nothing. */
  readonly pick: <T>(message: string, rows: readonly { readonly name: string; readonly value: T }[]) => Promise<T | null>;
  /** Asks the AI one question now, with switches of its own, and shows the answer. Throws when the chat has ended. */
  readonly send: (words: string, extra?: readonly string[]) => Promise<void>;
  /** Puts a question into the row of waiting messages. It is sent before the person is asked again. */
  readonly later: (words: string) => void;
  /** Only for the commands of the chat itself. */
  readonly own: ChatOwn;
}

/** A command that a person types in the terminal chat: `/name words`. One file each in this folder, joined in index.ts. */
export interface ChatCommand {
  readonly name: string;
  /** Other names that people know it by, without the slash. */
  readonly also?: readonly string[];
  /** Where it stands in /help; "tools" when left out. */
  readonly group?: "chat" | "ai" | "files" | "see" | "tools" | "amc";
  /** What may stand behind the name, for /help: `[words]`, `<level>`. */
  readonly words?: string;
  /** For /help, at most 41 letters, so that a line fits 60. */
  readonly description: string;
  /** Stands only in `/help all`. */
  readonly pro?: true;
  /** Refused before the first question of a chat. */
  readonly needsChat?: true;
  /** It may run while the AI works, so it only shows something: it asks nothing and starts no other command. */
  readonly whileWorking?: true;
  /** It changes something, so AMC notes in its history that it ran. */
  readonly changes?: true;
  /** A text that comes back is the person's next question to the AI. An error that is thrown is shown to the person. */
  readonly run: (words: string, chat: ChatCommandView) => Promise<string | void>;
}
