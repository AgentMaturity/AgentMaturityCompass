import { settingsOf } from "../settings/settingsStore.js";
import { terminalPerson } from "../you/aboutYouPerson.js";

/** An answer that took this long: the person may look at something else by now. */
const LONG_MS = 20_000;
/** A question of AMC that comes this soon after the person did something finds the person still there. */
const STILL_THERE_MS = 5_000;

export interface ChatNotice {
  /** The AI begins to work on a question of the person. */
  works(): void;
  /** AMC asks the person something in the middle of the work. */
  asks(): void;
  answered(): void;
  ends(): void;
  /** Gives the window its old title back. */
  close(): void;
}

/**
 * Tells the person who looks away that an answer is done or that AMC asks something: a tone or a message of the terminal,
 * and the title of the window. It says nothing about the chat, because a locked screen may show it.
 */
export function createChatNotice(workspace: string, { out = process.stdout, env = process.env, now = Date.now }:
  { readonly out?: { readonly isTTY?: boolean; write(text: string): unknown }; readonly env?: NodeJS.ProcessEnv; readonly now?: () => number } = {}): ChatNotice {
  const how = out.isTTY !== true || env.TERM === "dumb" || env.SCREEN_READER ? "off" : settingsOf(terminalPerson(workspace), { workspace }).get("terminal.notice");
  let began: number | null = null, acted = 0, asking = false, titled = false;
  const title = (words: string): void => {
    if (how === "off") return;
    // The terminal keeps the title that was there, and close() takes it back.
    out.write(`${titled ? "" : "\x1b[22;0t"}\x1b]0;${words}\x07`);
    titled = true;
  };
  const tell = (words: string): void => { if (how !== "off") out.write(how === "tone" ? "\x07" : `\x1b]9;${words}\x07`); };
  return {
    works: () => { began = acted = now(); title("AMC works"); },
    asks: () => {
      if (began === null || asking) return;
      asking = true; title("AMC asks");
      if (now() - acted >= STILL_THERE_MS) tell("AMC asks you something.");
    },
    answered: () => { if (asking) { asking = false; acted = now(); title("AMC works"); } },
    ends: () => {
      if (began === null) return;
      title("AMC");
      if (now() - Math.max(began, acted) >= LONG_MS) tell("AMC has an answer.");
      began = null; asking = false;
    },
    // A terminal that keeps no titles gets an empty one, which brings back its own.
    close: () => { if (titled) out.write("\x1b]0;\x07\x1b[23;0t"); titled = false; }
  };
}
