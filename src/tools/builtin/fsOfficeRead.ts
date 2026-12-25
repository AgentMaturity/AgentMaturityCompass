import { isOffice, OFFICE_MOST_BYTES, officeWords } from "../../attachments/officeFile.js";
import { readPresentation, type ReadPresentation, type ReadRange } from "./fsReadPresentation.js";
import { regularFileStat, scanRegularFile } from "./fsRegularFile.js";

/**
 * fs.read of a Word, Excel, PowerPoint or OpenDocument file: its words, with the digest of the file itself. Null for every
 * other file, one that is too large and one that AMC cannot take apart: those are described as binary, as before.
 * The caller grants no right to overwrite the file, because the agent saw its words and not its bytes.
 */
export function readOfficePresentation(full: string, path: string, maxBytes: number, range: ReadRange | null): ReadPresentation | null {
  if (!isOffice(path) || (regularFileStat(full)?.size ?? Infinity) > OFFICE_MOST_BYTES) return null;
  const chunks: Buffer[] = [];
  const seen = scanRegularFile(full, chunk => { chunks.push(Buffer.from(chunk)); });
  let words: Buffer;
  try { words = Buffer.from(officeWords(path, Buffer.concat(chunks)), "utf8"); }
  catch { return null; }
  const shown = readPresentation(consume => { consume(words); return seen; }, path, maxBytes, range);
  return { ...shown, output: `[amc: the words of "${path}"; its pictures, remarks and hidden parts are left out, and the file tools cannot change it]\n${shown.output}` };
}
