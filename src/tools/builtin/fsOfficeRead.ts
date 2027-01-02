import { fileTypeForFilename, MAX_NATIVE_PDF_BYTES, PDF_MEDIA_TYPE } from "../../attachments/nativeImageInput.js";
import { isOffice, OFFICE_MOST_BYTES, officeWords } from "../../attachments/officeFile.js";
import { PdfProblem, pdfWords, readsPdfHere } from "../../documents/pdfWords.js";
import { readPresentation, type ReadPresentation, type ReadRange } from "./fsReadPresentation.js";
import { regularFileStat, scanRegularFile } from "./fsRegularFile.js";

/**
 * fs.read of a Word, Excel, PowerPoint or OpenDocument file: its words, with the digest of the file itself. Null for every
 * other file, one that is too large and one that AMC cannot take apart: those are described as binary, as before.
 * The caller grants no right to overwrite the file, because the agent saw its words and not its bytes.
 */
export function readOfficePresentation(full: string, path: string, maxBytes: number, range: ReadRange | null): ReadPresentation | null {
  if (!isOffice(path) || (regularFileStat(full)?.size ?? Infinity) > OFFICE_MOST_BYTES) return null;
  const { bytes, seen } = whole(full);
  let words: string;
  try { words = officeWords(path, bytes); }
  catch { return null; }
  return inWords(words, seen, path, maxBytes, range);
}

/** The same for a PDF: a program of this computer reads its words (src/documents/pdfWords.ts). A PDF without words is described as binary, with the reason. */
export async function readPdfPresentation(full: string, path: string, maxBytes: number, range: ReadRange | null, signal?: AbortSignal): Promise<ReadPresentation | null> {
  if (fileTypeForFilename(path) !== PDF_MEDIA_TYPE || (regularFileStat(full)?.size ?? Infinity) > MAX_NATIVE_PDF_BYTES || !readsPdfHere()) return null;
  const { bytes, seen } = whole(full);
  try { return inWords((await pdfWords(bytes, signal)).text, seen, path, maxBytes, range); }
  catch (error) {
    if (!(error instanceof PdfProblem)) throw error;
    const shown = readPresentation(consume => { consume(bytes); return seen; }, path, maxBytes, null);
    return { ...shown, output: `${shown.output}\n[amc: ${error.message}]` };
  }
}

function whole(full: string): { readonly bytes: Buffer; readonly seen: ReturnType<typeof scanRegularFile> } {
  const chunks: Buffer[] = [], seen = scanRegularFile(full, chunk => { chunks.push(Buffer.from(chunk)); });
  return { bytes: Buffer.concat(chunks), seen };
}
function inWords(words: string, seen: ReturnType<typeof scanRegularFile>, path: string, maxBytes: number, range: ReadRange | null): ReadPresentation {
  const shown = readPresentation(consume => { consume(Buffer.from(words, "utf8")); return seen; }, path, maxBytes, range);
  return { ...shown, output: `[amc: the words of "${path}"; its pictures, remarks and hidden parts are left out, and the file tools cannot change it]\n${shown.output}` };
}
