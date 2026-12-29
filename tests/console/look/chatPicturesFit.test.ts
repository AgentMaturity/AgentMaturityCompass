import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fitPictures } from "../../../src/console/assets/chat/pictures.js";
import { ask } from "../../../src/console/assets/chat/ask.js";
import { bar } from "../../../src/console/assets/chat/bar.js";
import { acts as help } from "../../../src/console/assets/chat/help.js";
import { acts, pdfsFor, takeFiles } from "../../../src/console/assets/chat/menus.js";
import * as messages from "../../../src/console/assets/chat/send.js";
import * as server from "../../../src/console/assets/chat/server.js";

const MB = 1024 * 1024;
const media = { modelSupport: "not-probed", formats: ["amc-image-input@2"], maxParts: 20, maxImages: 10, maxAudios: 0,
  maxTextBytes: 262144, maxSerializedPartsBytes: 12 * MB, maxPromptFrameBytes: 12 * MB, maxFileBytes: 5 * MB, maxImagesBytes: 7 * MB,
  imageMimeTypes: ["image/png", "image/jpeg", "image/gif", "application/pdf"], audioMimeTypes: [] };
const file = (size: number, type = "image/png") => Object.defineProperty(new File([], type === "application/pdf" ? "a.pdf" : "a.png", { type }), "size", { value: size });
const pdf = (size: number) => file(size, "application/pdf");
const fit = (files: File[], there: object[] = [], limits = media) => fitPictures(files, limits, { words: "", there });

beforeEach(() => {
  vi.stubGlobal("createImageBitmap", async () => ({ width: 3000, height: 1500, close: vi.fn() }));
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ fillRect: vi.fn(), drawImage: vi.fn() }),
    toBlob: (done: (blob: Blob) => void) => done(new Blob(["small"], { type: "image/jpeg" })) }) });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test.each([5, 2])("a picture over the workspace limit names the %i MB limit as it shrinks", async max => {
  const image = file(max * MB + 1);
  const result = await fit([image], [], { ...media, maxFileBytes: max * MB });
  expect(result.get(image)?.file?.type).toBe("image/jpeg");
  expect(result.get(image)?.made).toContain("One picture may have up to " + max + " MB.");
});

test("pictures that fit separately share the seven MB message allowance", async () => {
  const first = file(3 * MB), next = file(4.5 * MB);
  const result = await fit([first, next]);
  expect(result.get(first)?.file).toBe(first);
  expect(result.get(next)?.made).toContain("Up to 7 MB fit into one message.");
});

test("a PDF in the selection leaves less room for the picture", async () => {
  const image = file(4 * MB), doc = pdf(4 * MB);
  const result = await fit([image, doc]);
  expect(result.has(doc)).toBe(false);
  expect(result.get(image)?.made).toContain("7 MB");
});

test("the second PDF names the allowance when the first leaves too little room", async () => {
  const first = pdf(4 * MB), next = pdf(4 * MB);
  const result = await fit([first, next]);
  expect(result.has(first)).toBe(false);
  expect(result.get(next)?.error?.message).toContain("There is no room left for it in this message. Up to 7 MB");
});

test.each(["image/png", "application/pdf"])("a file selected later counts the picture already there (%s)", async type => {
  const next = file(MB, type);
  const result = await fit([next], [{ type: "image", bytes: 7 * MB, data: "" }]);
  expect(result.get(next)?.error?.message).toContain("There is no room left for it in this message. Up to 7 MB");
});

test("a moving picture over five MB stays unaltered and gets its own explanation", async () => {
  const gif = file(6 * MB, "image/gif");
  const result = await fit([gif]);
  expect(result.get(gif)?.error?.message).toContain("AMC does not make a moving picture smaller. One picture may have up to 5 MB.");
});

function pdfChat() {
  vi.useFakeTimers();
  vi.stubGlobal("FileReader", class {
    result = "";
    onload?: () => void;
    async readAsDataURL(file: File) {
      this.result = "data:application/pdf;base64," + Buffer.from(await file.arrayBuffer()).toString("base64");
      this.onload?.();
    }
  });
  const field = { value: "Read this", focus: vi.fn() };
  vi.stubGlobal("document", { ...document, getElementById: (id: string) => id === "c-in" ? field : null });
  vi.stubGlobal("CSS", { supports: () => true });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const input = { ...media, imageMimeTypes: ["image/jpeg"] };
  const can = { pdfWords: true, limits: { maxPromptBytes: 16384 }, providers: [{ id: "ollama", input }, { id: "anthropic", input: media }] };
  const state = { open: "new", can, ai: { provider: "ollama", model: "local", pictures: true }, files: [] as object[], servers: [], tune: {} };
  const set = (patch: object) => Object.assign(state, patch);
  const api = { state, draw: set, set, say: vi.fn(), toast: vi.fn() };
  const file = new File(["%PDF-1.7"], "scan.pdf", { type: "application/pdf" });
  return { api, field, file, read: vi.spyOn(server, "pdfWords"), show: () => String(bar(state, false)) };
}

test("a scan is announced once and its note stays with the last page in the message", async () => {
  const { api, file, read, show } = pdfChat();
  const note = "“scan.pdf” holds no words, so its pages go along as pictures.";
  read.mockResolvedValue({ pages: 2, read: 2, pictures: ["/9j/AQ==", "/9j/Ag=="] });
  await takeFiles(api, [file]);
  expect(read).toHaveBeenCalledWith(btoa("%PDF-1.7"), true);
  expect(api.state.files).toMatchObject([{ name: "scan, page 1.jpg" }, { name: "scan, page 2.jpg" }]);
  expect(api.say.mock.calls).toEqual([[note]]);
  expect(api.toast).not.toHaveBeenCalled();
  expect(show().split(note)).toHaveLength(2);
  acts.drop("0", null, api);
  expect(show()).toContain(note);
  acts.drop("0", null, api);
  expect(show()).not.toContain(note);
});

test("the note goes with the question and comes back when the person changes the words after a refusal", async () => {
  const { api, file, field, read, show } = pdfChat();
  read.mockResolvedValue({ pages: 2, read: 2, pictures: ["/9j/AQ==", "/9j/Ag=="] });
  await takeFiles(api, [file]);
  const pages = api.state.files;
  const deliver = vi.spyOn(messages, "deliver").mockRejectedValue({ code: "NATIVE_INPUT_TOO_LARGE" });
  await ask(api, field.value, pages);
  expect(deliver).toHaveBeenCalledOnce();
  expect(api.state).toMatchObject({ files: [], fail: { kind: "long" } });
  expect(show()).not.toContain("holds no words");
  help.back("", null, api);
  expect(field.value).toBe("Read this");
  expect(api.state.files).toEqual(pages);
  expect(show()).toContain("“scan.pdf” holds no words, so its pages go along as pictures.");
  expect(read).toHaveBeenCalledOnce();
});

test("an AI without pictures gets one refusal for a scan after the company changes", async () => {
  const { api, file, read } = pdfChat();
  api.set({ ai: { provider: "anthropic" } });
  await takeFiles(api, [file]);
  expect(api.state.files).toMatchObject([{ name: "scan.pdf", mimeType: "application/pdf" }]);
  pdfsFor(api);
  expect(read).not.toHaveBeenCalled();
  read.mockRejectedValue({ code: "NATIVE_PDF_NO_WORDS", message: "This PDF holds no words." });
  api.set({ ai: { provider: "ollama", pictures: false } });
  pdfsFor(api);
  pdfsFor(api);
  await vi.runAllTimersAsync();
  expect(api.state.files).toEqual([]);
  expect(read.mock.calls).toEqual([[btoa("%PDF-1.7"), false]]);
  expect(api.toast.mock.calls).toEqual([["“scan.pdf” does not go along. This PDF holds no words. This AI cannot see pictures.", { stay: true }]]);
});
