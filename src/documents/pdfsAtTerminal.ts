/** The files that a person named at a terminal, for one AI: a PDF goes out as it is, or its words do when the AI takes no PDF. */
import { basename, relative } from "node:path";
import { loadNativeImageFiles } from "../attachments/nativeImageFiles.js";
import { fileTypeForFilename, NativeImageInputError, PDF_MEDIA_TYPE, readsPdf } from "../attachments/nativeImageInput.js";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";
import { PdfProblem, pdfWords, readsPdfHere } from "./pdfWords.js";

/** The words that one question takes, as for the text files beside it. */
const MOST_WORDS = 256 * 1024;

export interface FilesForAi {
  /** The pictures, and the PDFs of an AI that takes them. */
  readonly files: readonly string[];
  /** The words of the other PDFs, each as a text that goes behind the question. */
  readonly texts: readonly string[];
  /** What a person hears about each PDF. */
  readonly notes: readonly string[];
  /** Why the question does not go out, or null. */
  readonly refusal: string | null;
}

/** The text of a file behind a question, as every AI gets it. */
export function attachedText(title: string, content: string): string {
  let width = 3;
  for (const run of content.matchAll(/`+/g)) width = Math.max(width, run[0].length + 1);
  const fence = "`".repeat(width);
  return `Attached file ${title}:\n${fence}\n${content}${content.endsWith("\n") ? "" : "\n"}${fence}`;
}

/** `sees`: whether this AI sees pictures, as far as AMC knows. */
export async function filesForAi(paths: readonly string[], provider: string, sees = true, workspace?: string): Promise<FilesForAi> {
  const shown = (path: string): string => workspace === undefined ? escapeTerminalControls(basename(path)) : oneLineText(relative(workspace, path));
  const isPdf = (path: string): boolean => fileTypeForFilename(path) === PDF_MEDIA_TYPE, pdfs = paths.filter(isPdf);
  if (readsPdf(provider) || pdfs.length === 0 || !readsPdfHere()) return { files: paths, texts: [], refusal: null,
    notes: pdfs.map(path => `Attached the PDF ${shown(path)}. The whole file goes out, also its author and title. A page can cost 1,500 to 3,000 tokens.`) };
  const texts: string[] = [], notes: string[] = [];
  let room = MOST_WORDS;
  for (const path of pdfs) {
    try {
      const { text, pages, read } = await pdfWords(loadNativeImageFiles([path], provider, true)[0]!.bytes), size = Buffer.byteLength(text);
      if ((room -= size) < 0) throw new PdfProblem(`It holds ${Math.ceil(size / 1024)} KB of words, and one question takes ${MOST_WORDS / 1024} KB. Save the pages that you need as a PDF of their own.`);
      texts.push(attachedText(`${basename(path)} (its words)`, text));
      notes.push(`Attached ${shown(path)}. Only its words go along (${read < pages ? `the first ${read} pages` : pages === 1 ? "1 page" : `${pages} pages`}).`);
    } catch (error) {
      if (!(error instanceof PdfProblem || error instanceof NativeImageInputError)) throw error;
      const scan = error instanceof PdfProblem && error.noWords && sees;
      return { files: [], texts: [], notes: [], refusal: `${escapeTerminalControls(basename(path))} does not go along. ${error.message}${scan ? " Send a page as a picture." : ""}` };
    }
  }
  return { files: paths.filter(path => !isPdf(path)), texts, notes, refusal: null };
}
