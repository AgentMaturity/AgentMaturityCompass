import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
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
