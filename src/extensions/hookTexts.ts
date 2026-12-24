import { join } from "node:path";
import { keyLineOf, SKILL_TEXT_MAX } from "../skills/skillTreeScan.js";
import { isClosedPath } from "../toolhub/closedPaths.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { HIDDEN_APPROVAL_CHARACTERS } from "../utils/terminalEscape.js";

/**
 * The texts of the hooks file and of the programs beside it: for the page that shows them before somebody trusts them, and
 * kept once somebody did, so that the next look can say line by line what is different. The kept copy decides nothing. It
 * stands in AMC's own folder, only this user can read it, and a file that holds a key is not copied there.
 */
export interface HookText {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  /** Null when AMC does not show it: not a text, over 256 KiB, one MiB is full, or a file that usually holds keys. */
  readonly text: string | null;
}
/**
 * A text as a person can judge it: every sign that nobody can see, or that turns the direction of a line, stands there as
 * its number, such as [U+202E]. Only what a page shows goes through here; the fingerprint and the kept copy are of the bytes.
 */
export function visible(text: string): { readonly text: string; readonly hidden: number } {
  let hidden = 0;
  const seen = text.replace(HIDDEN_APPROVAL_CHARACTERS, (sign: string, at: number) => {
    if (sign === " " || (sign === "\r" && text[at + 1] === "\n")) return sign;
    hidden++;
    return `[U+${sign.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`;
  });
  return { text: seen, hidden };
}
/** `hidden`: how many signs of the text stand there as their numbers. */
export type Shown<T> = T & { readonly hidden: number };
export const toShow = <T extends { readonly text: string | null }>(file: T): Shown<T> => file.text === null ? { ...file, hidden: 0 } : { ...file, ...visible(file.text) };

const FILE_BYTES = 4_194_304, ALL_BYTES = 1_048_576;

/** Reads exactly the versions that are named. Null when one of them is another one by now. */
export function readHookTexts(root: string, files: readonly { readonly rel: string; readonly sha256: string }[]): readonly HookText[] | null {
  let room = ALL_BYTES;
  const texts: HookText[] = [];
  for (const { rel, sha256 } of files) {
    let bytes: Buffer | null;
    try { bytes = readContainedOrNull(root, rel, FILE_BYTES); } catch { return null; }
    if (bytes === null || sha256Hex(bytes) !== sha256) return null;
    const text = isClosedPath(rel.replace(/^\.amc\//, "")) || bytes.length > SKILL_TEXT_MAX || bytes.length > room ? null : textOf(bytes);
    if (text !== null) room -= bytes.length;
    texts.push({ path: rel, sha256, bytes: bytes.length, text });
  }
  return texts;
}
function textOf(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
}

/** `place` is the record of the trust; the texts stand beside it. */
const besides = (place: string): string => place.replace(/\.json$/, ".texts.json");
export function keepHookTexts(stateDir: string, place: string, mark: string, texts: readonly HookText[]): void {
  const kept = texts.filter(({ text }) => text !== null && keyLineOf(text) === null).map(({ path, text }) => [path, text]);
  writeFileAtomic(join(stateDir, besides(place)), JSON.stringify({ mark, texts: Object.fromEntries(kept) }), 0o600);
}
/** The texts of the version with this mark, by file. Null when AMC did not keep them. */
export function keptHookTexts(stateDir: string, place: string, mark: string): ReadonlyMap<string, string> | null {
  try {
    const bytes = readContainedOrNull(stateDir, besides(place), 8 * ALL_BYTES);
    const kept = bytes === null ? null : JSON.parse(bytes.toString("utf8")) as { mark?: unknown; texts?: unknown } | null;
    if (kept === null || kept.mark !== mark || typeof kept.texts !== "object" || kept.texts === null) return null;
    return new Map(Object.entries(kept.texts).filter((one): one is [string, string] => typeof one[1] === "string"));
  } catch { return null; } // it only says what is different; without it the page names the files
}
