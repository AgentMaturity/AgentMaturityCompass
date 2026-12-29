import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { chatTexts } from "../src/console/assets/oldChats/zip.js";
import { wordFile } from "../src/console/assets/chat/wordFile.js";
import { html } from "../src/console/assets/look/html.js";
import { attachedText, filesForAi } from "../src/documents/pdfsAtTerminal.js";
import { PdfProblem, pdfWords } from "../src/documents/pdfWords.js";
import { at, ownHome } from "./settings/home.js";

vi.mock("../src/documents/pdfWords.js", async original => ({
  ...await original<typeof import("../src/documents/pdfWords.js")>(), readsPdfHere: () => true, pdfWords: vi.fn()
}));
ownHome();
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

test("one message keeps all short runs of backticks inside its file", () => {
  const text = "` ".repeat(130_000) + "````";
  expect(attachedText("code", text) === "Attached file code:\n`````\n" + text + "\n`````").toBe(true);
});

test("the terminal sends the PDF or its exact words according to the AI", async () => {
  const file = join(at.project, "brief.PDF"), picture = join(at.project, "one.jpg");
  writeFileSync(file, "%PDF-1.4\n");
  expect((await filesForAi([file], "anthropic")).files).toEqual([file]);
  expect(pdfWords).not.toHaveBeenCalled();
  vi.mocked(pdfWords).mockResolvedValueOnce({ text: "A\nB\n", pages: 3, read: 2 });
  const result = await filesForAi([file, picture], "stub");
  expect(result.files).toEqual([picture]);
  expect(result.texts).toEqual(["Attached file brief.PDF (its words):\n```\nA\nB\n```"]);
  expect(result.notes[0]).toContain("first 2 pages");
  vi.mocked(pdfWords).mockRejectedValueOnce(new PdfProblem("No words.", true));
  expect((await filesForAi([file], "stub")).refusal).toContain("Send a page as a picture");
  vi.mocked(pdfWords).mockResolvedValueOnce({ text: "é".repeat(131073), pages: 1, read: 1 });
  expect((await filesForAi([file], "stub")).refusal).toContain("256 KB");
  const link = join(at.project, "other.pdf");
  symlinkSync(file, link);
  expect((await filesForAi([link], "stub")).refusal).toContain("link");
  expect(pdfWords).toHaveBeenCalledTimes(3);
});

test("a damaged chat archive gives one readable refusal", async () => {
  const bytes = new Uint8Array([80, 75]);
  const parts = chatTexts({ size: bytes.length, read: async (from, to) => bytes.slice(from, to) });
  await expect(parts.next()).rejects.toMatchObject({ plain: expect.stringContaining("cannot open this ZIP") });
});

test("Word keeps code identifiers and field names as plain text", async () => {
  const text = "constructor\ntoString\n<w:fldSimple>\nA & B";
  const node = { nodeType: 1, localName: "pre", matches: () => false, textContent: text };
  vi.stubGlobal("Node", { ELEMENT_NODE: 1, TEXT_NODE: 3 });
  vi.stubGlobal("document", { createElement: () => ({ content: { childNodes: [node], querySelectorAll: () => [] } }) });
  const archive = await wordFile(html`<pre>${text}</pre>`).text();
  expect(archive).not.toMatch(/<w:(?:fld|instrText|hyperlink)|TargetMode="External"/);
  for (const part of ["constructor", "toString", "&#60;w:fldSimple&#62;", "A &#38; B"]) expect(archive.includes(">" + part + "</w:t>")).toBe(true);
});

test("Word writes lists, formulas, tables and source addresses as readable document content", async () => {
  const text = (data: string) => ({ nodeType: 3, data, textContent: data });
  const element = (localName: string, ...childNodes: unknown[]) => ({
    nodeType: 1, localName, matches: () => false, childNodes, children: childNodes, textContent: localName
  });
  const formula = element("math", element("mfrac", text("a+b"), element("msup", text("c"), text("2"))));
  const source = { ...element("a", text("Source")), href: "https://example.org/data?a=1&b=2", matches: (selector: string) => selector.includes(".c-sources") };
  const childNodes = [
    element("h2", text("Title")), element("p", element("strong", text("A")), element("br"), formula),
    { ...element("ol", element("li", text("First"), element("p", text("More")))), start: 3 },
    element("ul", element("li", text("Next"))), element("blockquote", text("Quote")), element("hr"),
    { ...element("table"), rows: [{ cells: [element("th", text("Head"))] }, { cells: [element("td", text("Data"))] }] }, source
  ];
  vi.stubGlobal("Node", { ELEMENT_NODE: 1, TEXT_NODE: 3 });
  vi.stubGlobal("document", { createElement: () => ({ content: { childNodes, querySelectorAll: () => [] } }) });
  const archive = await wordFile(html`<article></article>`).text();
  for (const token of ["(a+b)/(c^2)", '<w:start w:val="3"/>', "<w:tblHeader/>", "https://example.org/data?a=1&#38;b=2"]) expect(archive.includes(token), token).toBe(true);
  expect(archive).not.toMatch(/<w:(?:fld|instrText|hyperlink)|TargetMode="External"/);
});
