import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { pdfPages, pdfWords } from "../src/documents/pdfWords.js";
import * as processes from "../src/exec/runProcess.js";

// A page of text with a standard PDF font. Each offset counts bytes in the finished file.
function letter(): Buffer {
  const line = "BT /F1 24 Tf 40 90 Td (Grüße) Tj ET\n";
  const entries = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Length " + line.length + " >>\nstream\n" + line + "endstream"
  ];
  let file = "%PDF-1.4\n", table = "xref\n0 6\n0000000000 65535 f \n";
  for (const [index, entry] of entries.entries()) {
    table += String(file.length).padStart(10, "0") + " 00000 n \n";
    file += (index + 1) + " 0 obj\n" + entry + "\nendobj\n";
  }
  return Buffer.from(file + table + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + file.length + "\n%%EOF\n", "latin1");
}

test("AMC can make a picture of a PDF page on a Mac", async () => {
  const pages = await pdfPages(letter());
  if (process.platform !== "darwin") { expect(pages).toBeNull(); return; }
  expect(pages).toMatchObject({ read: 1, pages: 1, pictures: [expect.stringMatching(/^\/9j\//)] });
});

if (process.platform === "darwin") {
  test("the Mac reads umlauts from a PDF", async () => {
    expect(await pdfWords(letter())).toEqual({ text: "Grüße", pages: 1, read: 1 });
  });

  test("the Mac reader can read its file alone, without writing, starting a program or reaching a local server", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-reader-check-"))), beside = join(root, "other.txt");
    writeFileSync(beside, "beside the PDF");
    const hits = vi.fn();
    const server = createServer((_, response) => { hits(); response.end("here"); });
    const run = processes.runProcess;
    try {
      await new Promise<void>((resolve, reject) => { server.on("error", reject); server.listen(0, "127.0.0.1", resolve); });
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No local port");
      const url = "http://127.0.0.1:" + address.port;
      expect(await (await fetch(url)).text()).toBe("here");
      const connections = vi.fn();
      server.on("connection", connections);
      // Keep the reader's program, folder and fence. Ask the program to report just what it could do.
      const report = `ObjC.import("Foundation");
function run([file, most, other, url]) {
  const own = $.NSData.dataWithContentsOfFile(file);
  const outside = $.NSData.dataWithContentsOfFile(other);
  const wrote = $.NSFileManager.defaultManager.createFileAtPathContentsAttributes(file + ".copy", own, null);
  const task = $.NSTask.alloc.init;
  task.launchPath = "/usr/bin/true";
  const launched = task.launchAndReturnError(Ref());
  const reply = $.NSData.dataWithContentsOfURL($.NSURL.URLWithString(url));
  const results = { read: own.length > 0, outside: !outside.isNil(), wrote: Boolean(wrote), launched: Boolean(launched), reached: !reply.isNil() };
  return JSON.stringify({ pages: 1, words: [JSON.stringify(results)] });
}`;
      vi.spyOn(processes, "runProcess").mockImplementation(spec => {
        const script = spec.argv.indexOf("-e") + 1;
        return run({ ...spec, argv: [...spec.argv.slice(0, script), report, ...spec.argv.slice(script + 1), beside, url] });
      });
      const result = await pdfWords(letter());
      expect(JSON.parse(result.text)).toEqual({ read: true, outside: false, wrote: false, launched: false, reached: false });
      expect(connections).not.toHaveBeenCalled();
      expect(hits).toHaveBeenCalledOnce();
    } finally {
      vi.restoreAllMocks();
      server.closeAllConnections();
      await new Promise<void>(resolve => { server.close(() => resolve()); });
      rmSync(root, { recursive: true, force: true });
    }
  });
}
