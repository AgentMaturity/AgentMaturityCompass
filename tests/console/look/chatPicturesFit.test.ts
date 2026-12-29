import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fitPictures } from "../../../src/console/assets/chat/pictures.js";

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
afterEach(() => vi.unstubAllGlobals());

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

import { describe } from "vitest";
import { bar } from "../../../src/console/assets/chat/bar.js";
import { mayGo, take, takeFiles } from "../../../src/console/assets/chat/menus.js";
import * as server from "../../../src/console/assets/chat/server.js";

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
    return { read, state, box, set, draw: vi.fn(set), toast: vi.fn(), shut: vi.fn() };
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
    expect(api.toast).toHaveBeenCalledWith("“minutes.pdf” holds no words, so its first 2 of 3 pages go along as pictures.", { stay: true });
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
