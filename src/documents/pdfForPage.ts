import { z } from "zod";
import { MAX_NATIVE_PDF_BYTES } from "../attachments/nativeImageInput.js";
import { NativeTaskServiceError } from "../studio/nativeTaskTypes.js";
import { pdfPages, PdfProblem, pdfWords, readsPdfHere, type PdfPages, type PdfWords } from "./pdfWords.js";

/** `pictures`: the AI of the message sees pictures, so the pages of a scan may come as pictures. */
export const pdfWordsSchema = z.strictObject({ data: z.string().min(1).max(4 * Math.ceil(MAX_NATIVE_PDF_BYTES / 3)), agentId: z.string().max(128).optional(), pictures: z.literal(true).optional() });

/** What stands beside a message instead of a PDF that its AI does not take. Nothing is stored, and the message itself goes out later. */
export async function pdfForPage({ data, pictures }: z.output<typeof pdfWordsSchema>): Promise<PdfWords | PdfPages> {
  if (!readsPdfHere()) throw new NativeTaskServiceError("PDF_NO_READER", 409, "No program on this computer can read a PDF for AMC.");
  const bytes = Buffer.from(data, "base64");
  try {
    return await pdfWords(bytes);
  } catch (error) {
    const scan = error instanceof PdfProblem && error.noWords, pages = scan && pictures ? await pdfPages(bytes).catch(() => null) : null;
    if (pages) return pages;
    throw error instanceof PdfProblem ? new NativeTaskServiceError(scan ? "PDF_NO_WORDS" : "PDF_UNREADABLE", 422, error.message) : error;
  }
}
