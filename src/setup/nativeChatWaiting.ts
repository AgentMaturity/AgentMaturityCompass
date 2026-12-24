import { escapeTerminalControls } from "../utils/terminalEscape.js";

/** Something that a person wrote while the AI worked. It is in memory only, so taking it back leaves nothing behind. */
export interface WaitingMessage {
  /** What stands on the screen for it. */
  readonly line: string;
  /** The words with a mark for each pasted text, and what puts the pasted text in (nativeChatBox.ts). */
  readonly typed: string;
  readonly whole: (text: string) => string;
  /** The pictures that the person dropped into the window. */
  readonly pictures?: readonly string[];
  /** The words for the box, when the person takes them back. */
  readonly back: () => string;
}

/** A message that no person typed into the box: a command left it for later. */
export const plainMessage = (words: string): WaitingMessage => ({ line: words, typed: words, whole: text => text, back: () => words });

/** The beginning of a message on one line. */
export function firstWords({ line }: WaitingMessage): string {
  const words = escapeTerminalControls(line.replace(/\s+/g, " ").trim());
  return words.length > 50 ? `${words.slice(0, 47)}...` : words;
}

export interface ChatWaiting {
  readonly add: (message: WaitingMessage) => void;
  /** The message that is sent next. */
  readonly next: () => WaitingMessage | undefined;
  /** The message that came last, for the person who takes it back. */
  readonly takeBack: () => WaitingMessage | undefined;
  /** All of them; none waits afterwards. */
  readonly takeAll: () => readonly WaitingMessage[];
  /** The first words of each, in their order. */
  readonly show: () => readonly string[];
}

export function createChatWaiting(): ChatWaiting {
  let messages: readonly WaitingMessage[] = [];
  return {
    add: message => { messages = [...messages, message]; },
    next: () => { const [first, ...rest] = messages; messages = rest; return first; },
    takeBack: () => { const last = messages.at(-1); messages = messages.slice(0, -1); return last; },
    takeAll: () => { const all = messages; messages = []; return all; },
    show: () => messages.map(firstWords)
  };
}

/** Says which messages did not go out, when the chat ends or cannot put them back into the box. */
export function notSent(messages: readonly string[]): readonly string[] {
  return messages.length === 0 ? [] : [`${messages.length} message${messages.length === 1 ? " was" : "s were"} not sent:`, ...messages.map(words => `  ${words}`)];
}
