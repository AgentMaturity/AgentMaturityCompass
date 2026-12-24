import { join } from "node:path";
import { keyLineOf, SKILL_TEXT_MAX } from "../skills/skillTreeScan.js";
import { isClosedPath } from "../toolhub/closedPaths.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { writeFileAtomic } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";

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
