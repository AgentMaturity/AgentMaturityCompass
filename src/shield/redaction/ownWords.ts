/**
 * "Words that an AI does not see": a person's own list, hidden in what the tools of their chats return. It runs after the
 * filter for keys, on the same output, so the AI, the signed rows and kept copies hold the placeholder. A row counts
 * the places. It never holds a word, and no error says one.
 *
 * What a word cannot be found in: a text that a program changed first (base64, one letter on each line), and a word that
 * two reads of a stream cut in half.
 */
import { nobodysChat, personOfChat } from "../../sandbox/commitName.js";
import { settingsOf } from "../../settings/settingsStore.js";
import type { ToolExecution } from "../../tools/toolTypes.js";
import { hideWords, redactionCountsFor, secretRedactionFilter } from "./toolOutputRedaction.js";

const LETTER_OF_PATTERN = /[\\^$.*+?()[\]{}|/]/g;
/** Matches everything, for a list that AMC cannot read: then nothing is shown. */
const ALL = "[^]+";
const UNREADABLE = "[AMC_REDACTED:output_withheld] AMC cannot read the person's list of words to hide, so it shows nothing here. The person sees the reason with: amc settings, or amc verify all";

/** The words as one pattern, longest first, each as typed and in both ways that Unicode writes an accent. Null: none. */
export function ownWordsPattern(workspace: string): string | null {
  let words: readonly string[];
  try {
    const person = personOfChat(workspace), settings = settingsOf(person, { workspace });
    if (settings.problem !== null || (person === null && !nobodysChat())) return ALL;
    words = settings.get("code.hidden-words");
  } catch { return ALL; }
  const forms = new Set(words.flatMap(word => { const one = word.trim(); return one === "" ? [] : [one, one.normalize("NFC"), one.normalize("NFD")]; }));
  return forms.size === 0 ? null
    : [...forms].sort((a, b) => b.length - a.length).map(one => one.replace(LETTER_OF_PATTERN, "\\$&").replace(/\s+/gu, "\\s+")).join("|");
}

function hideOwn(text: string, workspace: string): ReturnType<typeof hideWords> {
  const pattern = text === "" ? null : ownWordsPattern(workspace);
  return pattern === ALL ? { text: UNREADABLE, count: 1 } : hideWords(text, pattern);
}
export const withoutOwnWords = (text: string, workspace: string): string => hideOwn(text, workspace).text;

const hidden = new WeakMap<object, number>();

/** The output filter of a chat: keys, then the person's own words. */
export function chatOutputFilter(output: string, execution: ToolExecution): string {
  const { text, count } = hideOwn(secretRedactionFilter(output, execution), execution.workspace);
  if (count > 0) hidden.set(execution, count);
  return text;
}

/** What the filter hid in this call, by kind, or null when it hid nothing. */
export function hiddenInOutput(execution: object): Readonly<Record<string, number>> | null {
  const keys = redactionCountsFor(execution), own = hidden.get(execution);
  return own === undefined ? keys : { ...keys, own_word: own };
}
