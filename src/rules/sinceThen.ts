/** What changed in the list of tools since a chat began, for "Go on under the new rules". */
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { listBytes, listRows, parseList } from "./listRows.js";
import { changeWords } from "./ruleWords.js";

export interface SinceThen {
  /** False: a row or a copy is missing, and `words` says so. */
  readonly known: boolean;
  /** Every change in words, the oldest first. Empty when the list is the same. */
  readonly words: readonly string[];
  /** Tools that the list offers now and did not offer then, and the other way round. */
  readonly came: readonly string[]; readonly gone: readonly string[];
}

const UNKNOWN: SinceThen = { known: false, words: ["AMC cannot say what changed. Look at the rules first."], came: [], gone: [] };

/** `digest` is the fingerprint of the list that the chat began with. */
export function sinceThen(workspace: string, digest: string): SinceThen {
  try {
    const { config, digestSha256 } = loadVerifiedToolsConfigSnapshot(workspace);
    if (config === null || digestSha256 === null) return UNKNOWN;
    const words: string[][] = [];
    let at = digestSha256;
    for (const row of at === digest ? [] : listRows(workspace)) {
      if (row.digest !== at) return UNKNOWN; // somebody signed a list without a row
      words.unshift([...row.words]);
      at = row.previous;
      if (at === digest) break;
    }
    if (at !== digest) return UNKNOWN;
    const { came, gone } = changeWords(parseList(listBytes(workspace, digest)), config);
    return { known: true, words: words.flat(), came, gone };
  } catch { return UNKNOWN; }
}
