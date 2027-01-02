import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createZipArchive } from "../src/evidence/zip.js";
import { partsOf } from "../src/console/assets/officeText.js";
import { officeWords } from "../src/attachments/officeFile.js";
import { readOfficePresentation } from "../src/tools/builtin/fsOfficeRead.js";
import { sha256Hex } from "../src/utils/hash.js";
import { at, ownHome } from "./settings/home.js";

ownHome();

// Deflated word/document.xml and a separate word/comments.xml.
const doc = Buffer.from("UEsDBBQAAAAIAKdtnF2SdF3uNgAAAFQAAAARAAAAd29yZC9kb2N1bWVudC54bWyzKbdKyU8uzU3NK7GzKbdKyk+pBNEFIKIIRJTYOSqoJeYWWCs42eiDuCCyCEwWgEmIFn0kcwBQSwMEFAAAAAgAp22cXRBRMd48AAAAWQAAABEAAAB3b3JkL2NvbW1lbnRzLnhtbLMpt0rJTy7NTc0rsbMpt0rKT6kE0QUgoghElNgVFGWWJZakKhSl5iYWZdvog8RAZBGYLACTEH36SIYBAFBLAQIUAxQAAAAIAKdtnF2SdF3uNgAAAFQAAAARAAAAAAAAAAAAAACAAQAAAAB3b3JkL2RvY3VtZW50LnhtbFBLAQIUAxQAAAAIAKdtnF0QUTHePAAAAFkAAAARAAAAAAAAAAAAAACAAWUAAAB3b3JkL2NvbW1lbnRzLnhtbFBLBQYAAAAAAgACAH4AAADQAAAAAAA=", "base64");

test("the reader shows document text and fingerprints the original archive", () => {
  const path = join(at.project, "brief.docx");
  writeFileSync(path, doc);
  const result = readOfficePresentation(path, "brief.docx", 4096, null);
  expect(result?.digest).toBe(sha256Hex(doc));
  expect(result?.output).toContain("A & B");
  expect(result?.output).not.toContain("private remark");
  expect(result?.output).toContain("cannot change it");
  expect(readOfficePresentation(path, "brief.txt", 4096, null)).toBeNull();
});

test("unreadable documents fall back to binary presentation", () => {
  const path = join(at.project, "brief.docx");
  expect(readOfficePresentation(path, "brief.docx", 4096, null)).toBeNull();
  const damaged = Buffer.from(doc);
  damaged[30 + "word/document.xml".length] = 255;
  writeFileSync(path, damaged);
  expect(readOfficePresentation(path, "brief.docx", 4096, null)).toBeNull();
  expect(() => officeWords("brief.docx", Buffer.alloc(0))).toThrow(/cannot read/);
});

test.each([
  { name: "brief.docx", wanted: ["word/document.xml", "word/footnotes.xml"], other: "word/comments.xml" },
  { name: "budget.xlsx", wanted: ["xl/workbook.xml", "xl/worksheets/sheet1.xml"], other: "xl/comments1.xml" },
  { name: "slides.pptx", wanted: ["ppt/presentation.xml", "ppt/slides/slide1.xml"], other: "ppt/notesSlides/notesSlide1.xml" }
])("$name supplies just the parts with the words of the document", ({ name, wanted, other }) => {
  const entries = [...wanted, other].map(path => ({ path, bytes: Buffer.from("<text>" + path + "</text>") }));
  const parts = partsOf(createZipArchive(entries), name);
  expect(parts.map(({ name, packed, data }) => [name, packed, Buffer.from(data).toString()]))
    .toEqual(wanted.map(path => [path, false, "<text>" + path + "</text>"]));
});

import { readFileSync } from "node:fs";
import { afterEach, describe, vi } from "vitest";
import * as reader from "../src/documents/pdfWords.js";
import { readPdfPresentation } from "../src/tools/builtin/fsOfficeRead.js";
import { fsTools } from "../src/tools/builtin/fsTools.js";
import { ReadBeforeEditLedger } from "../src/tools/builtin/readBeforeEdit.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { ToolRegistry } from "../src/tools/toolRegistry.js";

describe("fs.read of a PDF", () => {
  const path = "minutes.pdf", bytes = Buffer.from("%PDF-1.7\n\0\n%%EOF"), text = "One\nGrüße\nThree";
  afterEach(() => { vi.restoreAllMocks(); });

  function minutes() {
    const ledger = new ReadBeforeEditLedger(), registry = new ToolRegistry(), full = join(at.project, path);
    for (const tool of fsTools({ ledger })) registry.define(tool);
    const pipeline = new ToolPipeline({ registry, workspace: at.project });
    writeFileSync(full, bytes);
    vi.spyOn(reader, "readsPdfHere").mockReturnValue(true);
    const read = vi.spyOn(reader, "pdfWords").mockResolvedValue({ text, pages: 1, read: 1 });
    const run = (name: string, args = {}) => pipeline.execute({ name, agentId: "alice", arguments: { path, ...args }, requestedMode: "EXECUTE" });
    return { full, run, read, ledger };
  }

  test("shows all the words and fingerprints the original file without granting an overwrite", async () => {
    const { full, run, ledger } = minutes();
    const shown = await run("fs.read");
    expect(shown.ok).toBe(true);
    expect(shown.output).toContain("file tools cannot change it");
    expect(shown.output.endsWith(text)).toBe(true);
    expect((await readPdfPresentation(full, path, 4096, null))?.digest).toBe(sha256Hex(bytes));
    expect(ledger.hasObserved("alice", full)).toBe(false);
    expect((await run("fs.write", { content: "change" })).ok).toBe(false);
    expect(readFileSync(full)).toEqual(bytes);
  });

  test("counts the requested lines in the words", async () => {
    const { run } = minutes();
    const shown = await run("fs.read", { offset: 2, limit: 1 });
    expect(shown.ok).toBe(true);
    expect(shown.output.split("\n").slice(1)).toEqual(["     2\tGrüße", "[amc: lines 2-2 of 3]"]);
  });

  test("a scan comes back with the reason and the fingerprint of its bytes", async () => {
    const { run, read } = minutes();
    read.mockRejectedValueOnce(new reader.PdfProblem("This PDF holds no words.", true));
    const shown = await run("fs.read");
    expect(shown.ok).toBe(true);
    expect(shown.output).toContain("is binary");
    expect(shown.output).toContain(sha256Hex(bytes));
    expect(shown.output).toContain("This PDF holds no words.");
  });

  test("without a reader the tool describes the binary file", async () => {
    const { run, read } = minutes();
    vi.mocked(reader.readsPdfHere).mockReturnValue(false);
    const shown = await run("fs.read");
    expect(shown.ok).toBe(true);
    expect(shown.output).toContain("is binary");
    expect(shown.output).toContain(sha256Hex(bytes));
    expect(read).not.toHaveBeenCalled();
  });
});
