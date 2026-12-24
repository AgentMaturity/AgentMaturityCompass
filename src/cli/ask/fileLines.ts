/** `--file src/app.ts:10-24` and `@src/app.ts:10-24`: only these lines of a file go along with a question. */
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export interface FileLines { readonly file: string; readonly from: number; readonly to: number }

/** The file and its lines, or null when the name asks for a whole file. A file that has exactly this name wins. */
export function askedLines(folder: string, written: string): FileLines | null {
  const read = /^(.+):(\d{1,9})(?:-(\d{1,9}))?$/.exec(written);
  if (read === null || existsSync(resolve(folder, written))) return null;
  return { file: read[1]!, from: Number(read[2]), to: Number(read[3] ?? read[2]) };
}

/** The bytes of these lines with their name, or why there are none. Lines after the end of the file are left out. */
export function takeLines(bytes: Buffer, { file, from, to }: FileLines): { readonly bytes: Buffer; readonly name: string } | { readonly why: string } {
  if (from < 1 || to < from) return { why: `write the first line before the last, for example ${file}:10-24` };
  if (bytes.includes(0)) return { why: "it is not a text file" };
  const lines = bytes.toString("utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (from > lines.length) return { why: `the file has only ${lines.length} ${lines.length === 1 ? "line" : "lines"}` };
  const last = Math.min(to, lines.length);
  return { bytes: Buffer.from(lines.slice(from - 1, last).join("\n"), "utf8"), name: `${file}, ${from === last ? `line ${from}` : `lines ${from} to ${last}`}` };
}
