import { expect, test } from "vitest";
import { decodeNativeImageInput, encodeNativeImageInput, materializeNativeImages, MAX_NATIVE_PDF_BYTES, snapshotNativeImages } from "../src/attachments/nativeImageInput.js";
import { detonateAttachment } from "../src/shield/attachmentDetonation.js";

test("queued PDF bytes round trip and the declared format, filename and size must agree", () => {
  const pdf = { mediaType: "application/pdf" as const, filename: "notes.PDF", bytes: Buffer.from("%PDF-1.7\n%%EOF") };
  const images = snapshotNativeImages([pdf]);
  const input = Buffer.from(encodeNativeImageInput("read", images));
  expect(materializeNativeImages(decodeNativeImageInput(input).images)).toEqual([pdf]);
  expect(() => snapshotNativeImages([{ ...pdf, filename: "notes.png" }])).toThrow(/must agree/);
  expect(() => snapshotNativeImages([{ ...pdf, filename: "../notes.PDF" }])).toThrow(/plain filename/);
  expect(() => snapshotNativeImages([{ ...pdf, bytes: Buffer.from("other") }])).toThrow(/not a PDF/);
  const big = Buffer.alloc(MAX_NATIVE_PDF_BYTES + 1);
  pdf.bytes.copy(big);
  expect(() => snapshotNativeImages([{ ...pdf, bytes: big }])).toThrow(/larger/);
  for (const marker of ["#!/bin/sh", "PowerShell.exe -EncodedCommand AA", "/S /JavaScript", "/S /Launch", "/JS (text)", "stream\nxx\nendstream /JS (text)"]) {
    expect(() => snapshotNativeImages([{ ...pdf, bytes: Buffer.from(`%PDF-1.7\n${marker}\n%%EOF`) }])).toThrow(/This PDF holds a program or the words of a script/);
  }
  expect(snapshotNativeImages([{ ...pdf, filename: "notes.v2.pdf" }])).toHaveLength(1);
  // A guide may name the program, and packed bytes may hold these letters by chance.
  for (const plain of ["/Title (PowerShell for beginners)", "stream\nq/JS (x\nendstream"]) expect(snapshotNativeImages([{ ...pdf, bytes: Buffer.from(`%PDF-1.7\n${plain}\n%%EOF`) }])).toHaveLength(1);
  expect(() => snapshotNativeImages([{ ...pdf, filename: "notes.EXE.pdf" }])).toThrow(/ending of another kind/);
  expect(detonateAttachment("notes.v2.pdf", "text").threats).toContain("Double extension detected");
  expect(() => encodeNativeImageInput("read", [])).toThrow(/at least one/);
  expect(() => decodeNativeImageInput(Buffer.from("{"))).toThrow(/not JSON/);
  expect(() => decodeNativeImageInput(Buffer.from("{}"))).toThrow(/unsupported/);
  expect(() => decodeNativeImageInput(Buffer.concat([input, Buffer.from(" ")]))).toThrow(/canonical/);
  expect(() => materializeNativeImages([{ ...images[0]!, data: "AB==" }])).toThrow(/canonical/);
});

test("picture checks distinguish short incidental bytes from a program header", () => {
  const check = (bytes: Buffer) => detonateAttachment("photo", bytes.toString("latin1"), bytes);
  expect(check(Buffer.from("MZ"))).toMatchObject({ safe: true, quarantined: false });
  const bytes = Buffer.alloc(80);
  bytes.write("MZ");
  bytes.writeUInt32LE(68, 60);
  expect(check(bytes).safe).toBe(true);
  bytes.write("PE", 68);
  expect(check(bytes)).toMatchObject({ quarantined: true, threats: ["PE executable signature"] });
  expect(detonateAttachment("file.py", "").safe).toBe(false);
  expect(detonateAttachment("file.xlsm", "").safe).toBe(false);
  expect(detonateAttachment("file.exe", "").safe).toBe(false);
  expect(detonateAttachment("file.txt", "MZ\x00").safe).toBe(false);
});

test.each([["a.b.png", true], ["a.exe.png", false], ["a.sh.png", false], ["a.docm.pdf", false]] as const)(
  "attachment names are checked before the final extension (%s)", (name, safe) => {
    const bytes = name.endsWith(".pdf") ? Buffer.from("%PDF-1.7") : Buffer.from("89504e470d0a1a0a", "hex");
    const verdict = detonateAttachment(name, bytes.toString("latin1"), bytes);
    expect(verdict.safe).toBe(safe);
    if (!safe) expect(verdict.threats).toContain("Double extension detected");
  });
