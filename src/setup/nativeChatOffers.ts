/** What the chat offers under an answer because of the words that the person typed. It looks at these words only, and no AI decides. */
import { wishIn } from "../console/assets/chat/rememberWords.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";

/** "Use a helper", "send out two subagents". A wrong guess costs one line, once in a chat. */
const ASKS_FOR_HELPERS = /\b(?:use|send|start|ask|take|with|let|give)\b[^.?!\n]{0,40}\b(?:sub-?agents?|helpers?)\b(?!\s*(?:functions?|methods?|class(?:es)?|files?|modules?|scripts?))/i;
const LONGEST = 60;

export interface ChatOffers {
  /** The lines under the answer to these words. */
  readonly under: (words: string) => readonly string[];
  /** The sentence that the person wants to keep, "" without one. */
  readonly wish: () => string;
}

/** `now`: what counts in the chat at this moment. */
export function chatOffers(now: { readonly folder: () => boolean; readonly helpers: () => boolean; readonly aboutMe: () => boolean }): ChatOffers {
  let wish = "", named = false;
  return {
    wish: () => wish,
    under: words => {
      wish = now.aboutMe() ? wishIn(words) : "";
      const shown = escapeTerminalControls(wish.length > LONGEST ? `${wish.slice(0, LONGEST - 1).trimEnd()}…` : wish);
      const asks = !named && now.folder() && !now.helpers() && ASKS_FOR_HELPERS.test(words);
      named ||= asks;
      return [...(wish === "" ? [] : [`Keep "${shown}" for every chat? /remember e${now.folder() ? "  Only in this folder: /remember f" : ""}`]),
        ...(asks ? ["This chat works without helpers. Begin one that has them with: amc chat --set chat.helpers=on"] : [])];
    }
  };
}
