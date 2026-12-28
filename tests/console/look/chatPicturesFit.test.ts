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
