import { expect, test } from "vitest";
import { pdfForPage } from "../src/documents/pdfForPage.js";
import { readsPdfHere } from "../src/documents/pdfWords.js";
import { renderPdfFromLines } from "../src/utils/textPdf.js";

test("a PDF preview uses the installed reader or explains that this computer has none", async () => {
  const text = "Quarterly report (draft)";
  const data = renderPdfFromLines([text]).toString("base64");
  if (!readsPdfHere()) {
    await expect(pdfForPage({ data })).rejects.toMatchObject({ code: "NATIVE_PDF_NO_READER", statusCode: 409 });
    return;
  }
  const broken = Buffer.from("%PDF-1.4\nunfinished").toString("base64");
  await expect(pdfForPage({ data: broken })).rejects.toMatchObject({ code: "NATIVE_PDF_UNREADABLE", statusCode: 422 });
  await expect(pdfForPage({ data })).resolves.toEqual({ text, read: 1, pages: 1 });
});
