/** Pictures in the terminal chat: what goes to the AI with a question, and what AMC says when a picture cannot go along. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { initWorkspace } from "../src/workspace.js";
import { IMAGE_PNG_BASE64 } from "./fixtures/nativeAcpImageRuntime.js";
import { asTerminal, flagIn, talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
let root = "", at = { project: "", home: "" };
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
  root = mkdtempSync(join(tmpdir(), "amc-chat-pictures-"));
  at = { project: join(realpathSync(root), "project"), home: join(realpathSync(root), "home") };
  vi.stubEnv("AMC_HOME", at.home);
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
  trustFolderForTest(at.project);
  writeFileSync(join(at.project, "my photo.png"), Buffer.from(IMAGE_PNG_BASE64, "base64")); writeFileSync(join(at.project, "bad.png"), "no picture");
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.unstubAllEnvs(); });

test.each([
  { provider: "anthropic", model: "claude-opus-5" },
  { provider: "deepseek", model: "deepseek-chat", effort: "off" }
])("a picture behind @ goes along with its question only for $provider", async route => {
  const talked = await talk(runNativeInteractiveSession, at, ["What is @\"my photo.png\"?", "And now?"], route);
  expect(flagIn(talked, "--image")).toEqual([join(at.project, "my photo.png"), undefined]);
  expect(talked.questions[0]).toBe("What is @\"my photo.png\"?");
  expect(talked.said).toContain("Attached the picture @my photo.png.");
}, 60_000);

test("an AI without pictures or a file that is none gets nothing, the words come back and the chat goes on", async () => {
  const blind = await talk(runNativeInteractiveSession, at, ["What is @\"my photo.png\"?", "And now?"], { provider: "stub" });
  expect(blind.problems).toEqual(["This AI cannot look at pictures. Nothing was sent. /model takes another AI."]);
  expect(blind.said).toContain("1 message was not sent:   What is @\"my photo.png\"?");
  expect(blind.said).not.toContain("Attached the picture");
  expect(blind.questions).toEqual(["And now?"]);
  const bad = await talk(runNativeInteractiveSession, at, ["What is @bad.png?", "And now?"], { provider: "anthropic", model: "claude-opus-5" });
  expect(bad.problems).toEqual([expect.stringContaining("AMC cannot use this picture. It takes PNG, JPEG, GIF and WebP up to")]);
  expect(bad.questions).toEqual(["And now?"]);
}, 60_000);

import { symlinkSync } from "node:fs";
import { loadNativeImageFiles } from "../src/attachments/nativeImageFiles.js";
import { droppedPicture } from "../src/setup/nativeChatFiles.js";
import { attachMentionedFiles } from "../src/setup/nativeChatInput.js";

test("a PDF named in a question, dropped or given with --file goes along as the same file", async () => {
  const path = join(at.project, "report.pdf"), bytes = Buffer.from("%PDF-1.7\n%%EOF");
  writeFileSync(path, bytes);
  expect(droppedPicture('"' + path + '"')).toEqual({ path, name: "report.pdf" });
  expect(attachMentionedFiles(at.project, "Read", ["report.pdf"]).pictures).toEqual([path]);
  const result = await talk(runNativeInteractiveSession, at, ["Read @report.pdf", "Again"], { provider: "anthropic", model: "claude-opus-5" });
  expect(flagIn(result, "--image")).toEqual([path, undefined]);
  expect(result.said).toContain("Attached the PDF report.pdf. The whole file goes out, also its author and title.");
  for (const provider of ["anthropic", "gemini", "openai-responses"]) expect(loadNativeImageFiles([path], provider)).toEqual([{ filename: "report.pdf", mediaType: "application/pdf", bytes }]);
  expect(() => loadNativeImageFiles([path], "ollama")).toThrow("This AI gets no PDF");
});

test("the PDF reader explains a missing file, a link, a false PDF and the size limit", () => {
  const path = join(at.project, "report.pdf"), link = join(at.project, "link.pdf");
  const read = () => loadNativeImageFiles([path], "anthropic");
  expect(read).toThrow(/There is no/);
  writeFileSync(path, "plain text");
  expect(read).toThrow("This file is not a PDF.");
  symlinkSync(path, link);
  expect(() => loadNativeImageFiles([link], "anthropic")).toThrow(/link|cannot open/);
  expect(droppedPicture(link)).toBeNull();
  writeFileSync(path, Buffer.alloc(7 * 1024 * 1024 + 1));
  expect(read).toThrow("This PDF is larger than 7 MB.");
});

import { describe } from "vitest";
import * as reader from "../src/documents/pdfWords.js";
import { filesForAi } from "../src/documents/pdfsAtTerminal.js";

describe("a PDF for the AI at the terminal", () => {
  const bytes = Buffer.from("%PDF-1.7\n%%EOF");
  afterEach(() => { vi.restoreAllMocks(); });
  function ready() {
    const path = join(at.project, "report.pdf"), picture = join(at.project, "my photo.png");
    writeFileSync(path, bytes);
    const available = vi.spyOn(reader, "readsPdfHere").mockReturnValue(true);
    const read = vi.spyOn(reader, "pdfWords").mockResolvedValue({ text: "Grüße", pages: 1, read: 1 });
    return { path, picture, available, read };
  }

  test("an AI that takes PDFs gets the whole file", async () => {
    const { path, read } = ready();
    const along = await filesForAi([path], "anthropic");
    expect(along).toMatchObject({ files: [path], texts: [], refusal: null });
    expect(along.notes[0]).toContain("The whole file goes out, also its author and title.");
    expect(read).not.toHaveBeenCalled();
  });

  test("an AI that takes words gets those beside the other pictures", async () => {
    const { path, picture, read } = ready();
    read.mockResolvedValueOnce({ text: "Grüße\n```\n", pages: 201, read: 200 });
    const along = await filesForAi([picture, path], "ollama");
    expect(read).toHaveBeenCalledWith(bytes);
    expect(along).toEqual({ files: [picture], texts: ["Attached file report.pdf (its words):\n````\nGrüße\n```\n````"],
      notes: ["Attached report.pdf. Only its words go along (the first 200 pages)."], refusal: null });
  });

  test("without a reader the PDF still goes through the check for whole files", async () => {
    const { path, available, read } = ready();
    available.mockReturnValue(false);
    expect(await filesForAi([path], "ollama")).toMatchObject({ files: [path], texts: [], refusal: null });
    expect(read).not.toHaveBeenCalled();
  });

  test("the 256 KB limit counts bytes across all the PDFs of one question", async () => {
    const { path, read } = ready(), second = join(at.project, "other.pdf");
    writeFileSync(second, bytes);
    read.mockResolvedValue({ text: "ä".repeat(128 * 1024), pages: 2, read: 2 });
    expect((await filesForAi([path], "ollama")).refusal).toBeNull();
    const along = await filesForAi([path, second], "ollama");
    expect(along).toEqual({ files: [], texts: [], notes: [], refusal: expect.stringContaining("other.pdf does not go along.") });
    expect(along.refusal).toContain("one question takes 256 KB");
    read.mockResolvedValueOnce({ text: "x".repeat(256 * 1024 + 1), pages: 1, read: 1 });
    expect((await filesForAi([path], "ollama")).refusal).toContain("257 KB of words");
  });

  test.each([true, false])("a suggestion to send a scan as a picture depends on whether the AI sees pictures (%s)", async sees => {
    const { path, read } = ready();
    read.mockRejectedValueOnce(new reader.PdfProblem("This PDF holds no words.", true));
    const along = await filesForAi([path], "ollama", sees);
    expect(along.refusal).toBe("report.pdf does not go along. This PDF holds no words." + (sees ? " Send a page as a picture." : ""));
    expect(along.notes).toEqual([]);
  });
});
