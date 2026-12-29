import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { pdfPages, pdfWords } from "../src/documents/pdfWords.js";

// Stand in for the two fenced programs. AMC still writes the file, waits its turn and reads the answer.
const programs = vi.hoisted(() => ({
  mac: vi.fn<(options: { argv: string[]; cwd: string; timeoutMs: number }) => { done: Promise<unknown> }>(),
  linux: vi.fn<(args: string[], cwd: string, options: object) => Promise<unknown>>()
}));
vi.mock("../src/exec/runProcess.js", async original => ({
  ...await original<typeof import("../src/exec/runProcess.js")>(), runProcess: programs.mac
}));
vi.mock("../src/sandbox/bwrapBackend.js", async original => ({
  ...await original<typeof import("../src/sandbox/bwrapBackend.js")>(), bwrapBackend: () => ({ run: programs.linux })
}));

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const on = (value: string) => Object.defineProperty(process, "platform", { ...platform, value });
const pdf = Buffer.from("%PDF-1.7\n%%EOF");
const words = { pages: 1, words: ["Grüße"] };
const answer = (data: object) => ({ exitCode: 0, stdout: { text: JSON.stringify(data) } });
const macSays = (data: object) => programs.mac.mockReturnValueOnce({ done: Promise.resolve(answer(data)) });
const linuxSays = (changes: object) => programs.linux.mockResolvedValueOnce({ confined: true, exitCode: 0, stdout: "", stderr: "", ...changes });
const broken = "AMC cannot read this PDF. Open it in its own program and save it again.";
const password = "This PDF has a password. Save it without one, then add it again.";

beforeEach(() => { on("darwin"); });
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  programs.mac.mockReset();
  programs.linux.mockReset();
});

describe("PDF words", () => {
  test("the reader sees one private file, returns umlauts and leaves no folder behind", async () => {
    programs.mac.mockImplementationOnce(({ cwd, argv }) => {
      expect(readdirSync(cwd)).toEqual(["file.pdf"]);
      const file = join(cwd, "file.pdf");
      expect(readFileSync(file)).toEqual(pdf);
      expect(statSync(cwd).mode & 0o777).toBe(0o700);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(argv.slice(-2)).toEqual([file, "200"]);
      return { done: Promise.resolve(answer({ pages: 1, words: [" Grüße \r\n\0aus Köln\r\n\n\nEnde "] })) };
    });
    const signal = new AbortController().signal;
    expect(await pdfWords(pdf, signal)).toEqual({ text: "Grüße\naus Köln\n\nEnde", pages: 1, read: 1 });
    const [{ cwd }] = programs.mac.mock.calls[0]!;
    expect(programs.mac).toHaveBeenCalledWith(expect.objectContaining({ signal, timeoutMs: 10_000, stderr: "ignore" }));
    expect(existsSync(cwd)).toBe(false);
  });

  test.each([
    { name: "another kind of file", bytes: Buffer.from("letter"), reason: "This file is not a PDF." },
    { name: "a script", bytes: Buffer.from("%PDF-1.7\n<< /S /JavaScript >>\n%%EOF"), reason: "This PDF holds a program or the words of a script, so AMC does not read it." },
    { name: "over seven MB", bytes: Buffer.concat([pdf, Buffer.alloc(7 * 1024 * 1024 + 1 - pdf.length)]), reason: "This PDF is larger than 7 MB." }
  ])("$name has its own explanation before the reader starts", async ({ bytes, reason }) => {
    await expect(pdfWords(bytes)).rejects.toMatchObject({ name: "PdfProblem", message: reason });
    expect(programs.mac).not.toHaveBeenCalled();
  });

  test.each([
    { name: "a password", result: answer({ locked: true }), reason: password, noWords: false },
    { name: "a broken file", result: answer({ locked: false }), reason: broken, noWords: false },
    { name: "blank pages", result: answer({ pages: 2, words: [" ", "\n"] }), reason: "This PDF holds no words. Its pages may be pictures, as from a scanner.", noWords: true },
    { name: "an unreadable answer", result: { exitCode: 0, stdout: { text: "incomplete" } }, reason: broken, noWords: false },
    { name: "a reader that stops", result: { exitCode: 1, stdout: { text: "" } }, reason: broken, noWords: false },
    { name: "ten seconds spent reading", result: { terminatedBy: "timeout", stdout: {} }, reason: "AMC stopped reading this PDF after 10 seconds. Save the pages that you need as a PDF of their own.", noWords: false },
    { name: "too many words", result: { stdout: { droppedBytes: 1 } }, reason: "This PDF is much larger inside than it looks. AMC stopped reading it.", noWords: false }
  ])("$name has its own explanation and leaves no file behind", async ({ result, reason, noWords }) => {
    programs.mac.mockReturnValueOnce({ done: Promise.resolve(result) });
    await expect(pdfWords(pdf)).rejects.toMatchObject({ name: "PdfProblem", message: reason, noWords });
    expect(existsSync(programs.mac.mock.calls[0]![0].cwd)).toBe(false);
  });

  test("pictures of a scan count only the pages that fit", async () => {
    macSays({ pages: 3, pictures: ["AQID", "BAUG"] });
    expect(await pdfPages(pdf)).toEqual({ pages: 3, read: 2, pictures: ["AQID", "BAUG"] });
    macSays({ pages: 3, pictures: [] });
    expect(await pdfPages(pdf)).toBeNull();
    on("linux");
    expect(await pdfPages(pdf)).toBeNull();
    expect(programs.linux).not.toHaveBeenCalled();
  });

  test("the reader takes one file at a time and keeps room for twenty including the first", async () => {
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    programs.mac.mockReturnValueOnce({ done: done.then(() => answer(words)) })
      .mockReturnValue({ done: Promise.resolve(answer({ ...words, words: ["second"] })) });
    const pending = Array.from({ length: 20 }, () => pdfWords(pdf));
    try {
      await expect(pdfWords(pdf)).rejects.toThrow("AMC still reads other PDFs. Try again in a moment.");
      expect(programs.mac).toHaveBeenCalledTimes(1);
    } finally { finish(); }
    const replies = await Promise.all(pending);
    expect(replies[0]?.text).toBe("Grüße");
    expect(replies[1]?.text).toBe("second");
    expect(programs.mac).toHaveBeenCalledTimes(20);
    expect((await pdfWords(pdf)).text).toBe("second");
  });

  test("the Linux reader stops at page 200 and says when there is more", async () => {
    on("linux");
    linuxSays({ stdout: "Grüße\f\f" + "words\f".repeat(198) + "last\f" });
    const signal = new AbortController().signal;
    const result = await pdfWords(pdf, signal);
    expect(result.pages).toBe(201);
    expect(result.read).toBe(200);
    expect(result.text).toContain("[Page 1]\nGrüße\n\n[Page 2]\n(no words)");
    expect(result.text.endsWith("[Page 200]\nwords\n\n[AMC read the first 200 pages. The PDF has more.]")).toBe(true);
    expect(result.text).not.toContain("last");
    const [args, folder, options] = programs.linux.mock.calls[0]!;
    expect(args).toEqual(["/usr/bin/pdftotext", "-enc", "UTF-8", "-l", "201", join(folder, "file.pdf"), "-"]);
    expect(options).toMatchObject({ writableRoots: [], timeoutMs: 10_000, signal });
    expect(existsSync(folder)).toBe(false);
  });

  test.each([
    { name: "a password", reply: { exitCode: 1, stderr: "Incorrect password" }, reason: password },
    { name: "a restriction on copying", reply: { exitCode: 3 }, reason: "The maker of this PDF does not let its words be taken out." },
    { name: "an unavailable fence", reply: { confined: false, stdout: "text\f" }, reason: broken }
  ])("the Linux reader explains $name", async ({ reply, reason }) => {
    on("linux");
    linuxSays(reply);
    await expect(pdfWords(pdf)).rejects.toThrow(reason);
  });
});
