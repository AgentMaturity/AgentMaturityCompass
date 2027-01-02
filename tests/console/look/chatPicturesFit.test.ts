import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fitPictures } from "../../../src/console/assets/chat/pictures.js";
import { ask } from "../../../src/console/assets/chat/ask.js";
import { bar } from "../../../src/console/assets/chat/bar.js";
import { acts as help } from "../../../src/console/assets/chat/help.js";
import { acts, mayGo, pdfsFor, take, takeFiles } from "../../../src/console/assets/chat/menus.js";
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


describe("a PDF in the message bar", () => {
  const original = "%PDF-1.7\n%%EOF", data = btoa(original), name = "minutes.pdf";
  const file = new File([original], name, { type: "application/pdf" });
  const whole = { provider: "anthropic", model: "claude-opus-5" }, local = { provider: "ollama", model: "small" };
  const asWords = { text: "Grüße", pages: 1, read: 1 };

  function page(ai = local) {
    const box = { value: "", focus: vi.fn() };
    vi.stubGlobal("document", { getElementById: (id: string) => id === "c-in" ? box : null });
    vi.stubGlobal("CSS", { supports: () => true });
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("No preview")));
    vi.stubGlobal("FileReader", class {
      result = "";
      onload!: () => void;
      async readAsDataURL(input: File) {
        this.result = "data:" + input.type + ";base64," + Buffer.from(await input.arrayBuffer()).toString("base64");
        this.onload();
      }
    });
    const providers = [{ id: whole.provider, input: media }, { id: local.provider, local: true, input: { ...media, imageMimeTypes: ["image/jpeg"] } }];
    const state = { ai, files: [] as object[], signedOut: false, typed: "", open: "new", settings: {}, times: [], chat: null,
      can: { providers, scope: { ready: true, tools: [] }, limits: { maxPromptBytes: media.maxTextBytes }, pdfWords: true } };
    const set = (patch: object) => Object.assign(state, patch);
    const read = vi.spyOn(server, "pdfWords").mockResolvedValue(asWords);
    const api = { read, state, box, set, say: vi.fn(), toast: vi.fn(), shut: vi.fn(), draw: vi.fn((patch: object) => {
      set(patch);
      queueMicrotask(() => pdfsFor(api));
    }) };
    return api;
  }

  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout"] }); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  test("the name and the words-only note stand beside the question before it can go", async () => {
    const api = page();
    const waiting = takeFiles(api, [file]), send = mayGo(api);
    expect(await waiting).toBeNull();
    expect(api.read).toHaveBeenCalledWith(data, true);
    expect(await send).toBe(true);
    expect(api.state.files).toEqual([{ name, text: "Grüße", bytes: 7, made: "1 page. Only its words go along" }]);
    const shown = String(bar(api.state, true));
    expect(shown).toContain("Take minutes.pdf out");
    expect(shown).toContain("1 page. Only its words go along");
  });

  test("a scan brings its first pages as pictures", async () => {
    const api = page();
    const pictures = ["/9j/AQ==", "/9j/Ag=="];
    api.read.mockResolvedValueOnce({ pictures, pages: 3, read: 2 });
    expect(await takeFiles(api, [file])).toBeNull();
    expect(api.state.files).toMatchObject(pictures.map((image, index) => ({
      name: "minutes, page " + (index + 1) + ".jpg", mimeType: "image/jpeg", data: image
    })));
    const note = "“minutes.pdf” holds no words, so its first 2 of 3 pages go along as pictures.";
    expect(api.say).toHaveBeenCalledExactlyOnceWith(note);
    expect(String(bar(api.state, true))).toContain(note);
    expect(api.toast).not.toHaveBeenCalled();
  });

  test("a change of AI replaces the waiting PDF with its words", async () => {
    const api = page(whole);
    expect(await takeFiles(api, [file])).toBeNull();
    expect(api.read).not.toHaveBeenCalled();
    expect(api.state.files).toMatchObject([{ name, mimeType: file.type, data }]);
    await take(api, local);
    expect(await mayGo(api)).toBe(true);
    expect(api.read).toHaveBeenCalledWith(data, true);
    expect(api.state.files).toMatchObject([{ name, text: asWords.text }]);
    expect(api.state.files[0]).not.toHaveProperty("data");
  });

  test("after a failed question the person can review the words before asking the new AI", async () => {
    const api = page(whole);
    await takeFiles(api, [file]);
    const sent = { open: "new", before: 0, files: api.state.files, ai: whole, text: "What happened?" };
    api.set({ sent, fail: { ai: whole }, files: [] });
    await take(api, local);
    await mayGo(api);
    expect(api.state).toMatchObject({ ai: local, sent: null, fail: null, files: [{ name, text: asWords.text }] });
    expect(api.box.value).toBe(sent.text);
    expect(api.toast).toHaveBeenCalledWith(expect.stringContaining("Look at them, then send your question again."), { stay: true });
  });

  test("without a reader an AI that takes no PDF offers no conversion", async () => {
    const api = page();
    api.state.can.pdfWords = false;
    expect(await takeFiles(api, [file])).toContain("gets no PDF from AMC.");
    expect(api.read).not.toHaveBeenCalled();
    expect(api.state.files).toEqual([]);
  });

  test("a sign-in ending while AMC reads keeps the words and the question out of the chat", async () => {
    const api = page();
    api.read.mockImplementationOnce(async () => { api.set({ signedOut: true }); return asWords; });
    const waiting = takeFiles(api, [file]), send = mayGo(api);
    await waiting;
    expect(api.read).toHaveBeenCalledOnce();
    expect(await send).toBe(false);
    expect(api.draw).not.toHaveBeenCalled();
    expect(api.toast).not.toHaveBeenCalled();
  });

  test("when AMC is away the person hears how to start it again", async () => {
    const api = page();
    api.read.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await takeFiles(api, [file])).toBe("“minutes.pdf” does not go along. AMC did not answer. Check that it is running (amc up in the workspace folder), then try again.");
    expect(api.state.files).toEqual([]);
  });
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
