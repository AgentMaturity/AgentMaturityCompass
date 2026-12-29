import { existsSync, readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { pdfWords, PdfProblem } from "../src/documents/pdfWords.js";
import { pdfForPage, pdfWordsSchema } from "../src/documents/pdfForPage.js";
import { MAX_NATIVE_PDF_BYTES } from "../src/attachments/nativeImageInput.js";
import type { runProcess } from "../src/exec/runProcess.js";

const start = vi.hoisted(() => vi.fn());
vi.mock("../src/exec/runProcess.js", () => ({ runProcess: start }));
vi.mock("../src/sandbox/seatbeltNativeShell.js", () => ({ seatbeltPrerequisites: () => ({ ok: true }) }));
vi.mock("node:fs", async original => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, existsSync: (file: string) => file === "/usr/bin/osascript" || fs.existsSync(file) };
});
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });
const bytes = Buffer.from("%PDF-1.4\n");
const mac = () => vi.stubGlobal("process", Object.create(process, { platform: { value: "darwin" } }));
const done = (text: string, droppedBytes = 0, terminatedBy = "exit") => ({
  done: Promise.resolve({ exitCode: 0, stdout: { text, droppedBytes }, terminatedBy })
});

test("PDF preview asks a read-only Mac reader once per file and keeps the displayed words", async () => {
  mac();
  const folders: string[] = [];
  let running = 0;
  start.mockImplementation(({ argv, cwd, timeoutMs, maxCaptureBytes }: Parameters<typeof runProcess>[0]) => {
    expect(argv[0]).toBe("/usr/bin/sandbox-exec");
    expect(argv[2]).toContain("(deny network* file-write*");
    expect(timeoutMs).toBe(10_000);
    expect(maxCaptureBytes).toBe(9 * 1024 * 1024);
    expect(readFileSync(argv.at(-2)!)).toEqual(bytes);
    folders.push(cwd!);
    expect(++running).toBe(1);
    const result = done(JSON.stringify({ pages: 2, words: ["A\r\nB", "C"] }));
    return { done: result.done.finally(() => { running -= 1; }) };
  });
  const data = bytes.toString("base64");
  const previews = await Promise.all([pdfForPage({ data }), pdfForPage({ data })]);
  expect(previews).toEqual(Array(2).fill({ text: "[Page 1]\nA\nB\n\n[Page 2]\nC", read: 2, pages: 2 }));
  expect(new Set(folders).size).toBe(2);
  expect(folders.some(folder => existsSync(folder))).toBe(false);
});

test("PDF preview bounds the input, time and output and keeps reader errors private", async () => {
  mac();
  expect(pdfWordsSchema.safeParse({ data: "" }).success).toBe(false);
  await expect(pdfWords(Buffer.from("plain text"))).rejects.toThrow("not a PDF");
  await expect(pdfWords(Buffer.concat([bytes, Buffer.alloc(MAX_NATIVE_PDF_BYTES)]))).rejects.toThrow("larger");
  expect(start).not.toHaveBeenCalled();
  start.mockReturnValueOnce(done("", 0, "timeout")).mockReturnValueOnce(done("", 1)).mockReturnValueOnce(done("private detail"));
  await expect(pdfWords(bytes)).rejects.toThrow("10 seconds");
  await expect(pdfWords(bytes)).rejects.toThrow("larger inside");
  await expect(pdfWords(bytes)).rejects.toEqual(new PdfProblem("AMC cannot read this PDF. Open it in its own program and save it again."));
});
