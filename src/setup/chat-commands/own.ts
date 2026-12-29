import type { ChatEvery } from "../nativeChatEvery.js";
import type { NativeExtensionManager } from "../../extensions/nativeExtensionRuntime.js";
import { toErrorMessage } from "../../utils/errors.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import type { ChatContextReading } from "../nativeChatDisplay.js";
import type { ChosenAi } from "../starterAi.js";
import type { StatusLine } from "../starterStatus.js";
import type { NativeChatRow } from "../nativeInteractiveNavigation.js";
import type { ChatCommand, ChatCommandView } from "./command.js";

/** What a recorded chat was begun with. A part that is left out stays as it is. */
export interface ChatAiChange { readonly provider?: string; readonly model?: string; readonly effort?: string; readonly approvalMode?: string; /** Another address on this computer than the one that counts here. */ readonly baseUrl?: string }

/** False when AMC refuses the change or the person says no; the person has the reason then, and the chat stays as it was. */
export async function turned(own: ChatOwn, next: ChatAiChange, error: (line: string) => void, agree?: (stepsStay: boolean) => Promise<boolean>): Promise<boolean> {
  try { return await own.goOnWith(next, agree); }
  catch (refused) { error(escapeTerminalControls(toErrorMessage(refused))); return false; }
}

/** Asks before a change that only a copy without the steps can take. */
export const mayLeaveSteps = ({ question }: Pick<ChatCommandView, "question">) => async (stepsStay: boolean): Promise<boolean> => !stepsStay
  || /^y(?:es)?$/i.test((await question("The chat goes on in a copy with your questions and the finished answers. The steps with tools and the pictures stay in the chat until now. Go on? Type y (Enter cancels): "))?.trim() ?? "");

/** The inside of the chat that its own commands show and switch. Other commands use the rest of ChatCommandView. */
export interface ChatOwn {
  readonly commands: readonly ChatCommand[];
  readonly extensions: NativeExtensionManager;
  readonly plan: { readonly on: boolean; readonly refusal: string | null };
  /** The lines at the start of a chat: which AI, which tools, what asks first. */
  readonly scope: () => readonly string[];
  /** The AI runs on this computer, so nobody sends a bill. */
  readonly free: () => boolean;
  /** `all`: every detail. Without it the lines that fit how much the person wants to see. */
  readonly status: (all: boolean) => readonly StatusLine[];
  /** The sentence of the last message that begins with "Remember that ...", "" without one. */
  readonly wish: () => string;
  /** The question that comes again and again. */
  readonly every: ChatEvery;
  /** The first words of the messages that wait until the answer is there. */
  readonly waiting: () => readonly string[];
  /** The record of the answer that is being written, or of the last one. */
  readonly record: () => string | null;
  /** Goes on with an old chat or a copy of it, with the AI, the tools and the limits that it was begun with, and shows its last words. Throws when AMC refuses it. */
  readonly open: (row: NativeChatRow, copy: boolean) => Promise<void>;
  /** Where AMC looks for the saved keys, when the person named a place. */
  readonly credentialsHome: string | undefined;
  readonly credentialsFile: string | undefined;
  /** The choice of the first screen: an AI, the address of one on this computer, or the key of a company. Null where this terminal cannot show it. */
  readonly firstChoice: () => Promise<ChosenAi | "type" | null> | null;
  /** Waits with a moving sign. Null when the person stops it with Esc or Ctrl+C; the chat goes on then. */
  readonly until: <T>(label: string, work: Promise<T>) => Promise<T | null>;
  /** How often AMC asks the person: the mode, null without one, and why it stays as it is. */
  readonly asking: { readonly mode: string | null; readonly refusal: string | null };
  /** Another AI, another level of thinking or another way of asking, from the next question on. A recorded chat goes on in a copy. `agree` is asked when nothing else is in the way, and hears whether the steps and pictures have to stay behind; without it AMC refuses such a copy. Throws when AMC refuses it. */
  readonly goOnWith: (next: ChatAiChange, agree?: (stepsStay: boolean) => Promise<boolean>) => Promise<boolean>;
  /** How much the AI read with the last question, when the program that answered said it. */
  readonly fill: () => ChatContextReading | null;
  /** From the next question on a new chat, which begins with the short form in this file. */
  readonly goOnFrom: (note: string) => void;
  /** Opens these words in the editor of the person. What the person saves stands in the box afterwards. */
  readonly write: (words: string) => Promise<void>;
  /** A yes for small changes in a chat that has no record yet: `give` writes it down once the chat has one. Null takes it back. */
  readonly small: { readonly waits: boolean; readonly wait: (give: ((sessionId: string) => Promise<void>) | null) => void };
  /** Opens the vault again, for a record that the person signs here. */
  readonly openVault: () => void;
  readonly leave: () => void;
  /** Runs `amc account` at this terminal until it ends. Null when this terminal cannot be given away. */
  readonly makeAccount: () => Promise<void> | null;
}
