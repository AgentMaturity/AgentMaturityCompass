import { crc32, deflateRawSync } from "node:zlib";
import { expect, test, vi } from "vitest";
import { createZipArchive } from "../../../src/evidence/zip.js";
import { oldChatsActs } from "../../../src/console/assets/oldChats/actions.js";
import { chatTexts } from "../../../src/console/assets/oldChats/zip.js";

const claude = JSON.stringify([{ uuid: "a", name: "Letters", chat_messages: [{ sender: "human", text: "Hello" }] }]);
const chatgpt = JSON.stringify([{ conversation_id: "b", title: "Notes", current_node: "q",
  mapping: { q: { message: { author: { role: "user" }, content: { content_type: "text", parts: ["Hi"] } } } } }]);
const archive = (files: Record<string, string>): Buffer =>
  createZipArchive(Object.entries(files).map(([path, text]) => ({ path, bytes: Buffer.from(text) })));
const directory = (bytes: Buffer): number => bytes.readUInt32LE(bytes.length - 6);

function packed(text: string): Buffer {
  const raw = Buffer.from(text), bytes = createZipArchive([{ path: "conversations.json", bytes: deflateRawSync(raw) }]);
  const list = directory(bytes);
  bytes.writeUInt16LE(8, 8);
  bytes.writeUInt16LE(8, list + 10);
  bytes.writeUInt32LE(crc32(raw), 14);
  bytes.writeUInt32LE(crc32(raw), list + 16);
  bytes.writeUInt32LE(raw.length, 22);
  bytes.writeUInt32LE(raw.length, list + 24);
  return bytes;
}

async function texts(bytes: Buffer): Promise<string[]> {
  const found: string[] = [];
  for await (const text of chatTexts({ size: bytes.length, read: (from, to) => Promise.resolve(bytes.subarray(from, to)) })) found.push(text);
  return found;
}

test("a packed Claude export gives the conversation text", async () => {
  expect(await texts(packed(claude))).toEqual([claude]);
});

test("the parts of an export come in order without the copies from Finder", async () => {
  const zip = archive({ "data/conversations-001.json": claude, "data/conversations-000.json": chatgpt, "__MACOSX/conversations.json": "copy" });
  expect(await texts(zip)).toEqual([chatgpt, claude]);
});

test("a ZIP without chat files gives an empty list", async () => {
  expect(await texts(archive({ "pictures/a.jpg": "photo", "notes.json": "[]" }))).toEqual([]);
});

test("a ZIP with a password asks the person to choose conversations.json", async () => {
  const bytes = archive({ "conversations.json": claude });
  bytes.writeUInt16LE(1, 6);
  bytes.writeUInt16LE(1, directory(bytes) + 8);
  await expect(texts(bytes)).rejects.toMatchObject({ plain: expect.stringContaining("conversations.json"), cause: expect.objectContaining({ plain: expect.stringContaining("password") }) });
});

test("a cut ZIP asks the person to open it separately", async () => {
  await expect(texts(packed(chatgpt).subarray(0, -1))).rejects.toThrow("Open it yourself");
});

test("the list of files must fit inside the archive", async () => {
  const bytes = packed(claude);
  bytes.writeUInt32LE(bytes.length, bytes.length - 6);
  await expect(texts(bytes)).rejects.toMatchObject({ cause: expect.objectContaining({ message: expect.stringContaining("outside") }) });
});

test("a chat export can hold up to 200 parts", async () => {
  const parts = Array.from({ length: 200 }, (_, index) => ["conversations-" + index + ".json", "[]"]);
  expect(await texts(archive(Object.fromEntries(parts)))).toHaveLength(200);
  await expect(texts(archive({ ...Object.fromEntries(parts), "conversations-200.json": "[]" }))).rejects.toThrow("cannot open this ZIP");
});

// A small stand-in for the data range keeps these tests below a megabyte.
const limit = 400 * 1024 * 1024;
function largeFile(bytes: Buffer, dataLength: number) {
  const size = limit + 1024;
  const read = vi.fn((from: number, to: number) => {
    if (to === size) return Promise.resolve(bytes);
    if (to - from === dataLength) return Promise.resolve(bytes.subarray(from, directory(bytes)));
    return Promise.resolve(bytes.subarray(from, to));
  });
  return { size, read };
}

test("two names for the same data count twice towards the 400 MB limit", async () => {
  const first = "conversations-1.json", dataLength = limit / 2 + 1;
  const bytes = archive({ [first]: "[]", "conversations-2.json": "[]" });
  const one = directory(bytes), two = one + 46 + first.length;
  bytes.writeUInt32LE(dataLength, one + 20);
  bytes.writeUInt32LE(dataLength, two + 20);
  bytes.writeUInt32LE(0, two + 42);
  const file = largeFile(bytes, dataLength), stream = chatTexts(file);
  expect((await stream.next()).done).toBe(false);
  await expect(stream.next()).rejects.toThrow("stopped reading");
  expect(file.read.mock.calls.filter(([from, to]) => to - from === dataLength)).toHaveLength(1);
});

test("reading stops as the unpacked text fills the remaining space", async () => {
  const bytes = packed("x".repeat(64 * 1024)), dataLength = limit - 256;
  bytes.writeUInt32LE(dataLength, directory(bytes) + 20);
  await expect(chatTexts(largeFile(bytes, dataLength)).next()).rejects.toThrow("stopped reading");
});

test("the file chooser takes a ZIP beside JSON and names the ZIP it cannot open", async () => {
  const files = [new File(["partial"], "incomplete.zip", { lastModified: 3 }),
    new File([new Uint8Array(packed(claude))], "letters.zip", { lastModified: 2 }),
    new File([chatgpt], "notes.json", { lastModified: 1 })];
  const input = { files, click: vi.fn(), onchange: vi.fn(), accept: "", multiple: false };
  const state = { list: { chats: [] } }, toast = vi.fn();
  vi.stubGlobal("document", { createElement: () => input });
  try {
    oldChatsActs["o-files"]("", null, { state, toast, draw: (patch: object) => Object.assign(state, patch) });
    expect(input.click).toHaveBeenCalledOnce();
    expect(input.multiple).toBe(true);
    expect(input.accept.split(",")).toContain(".zip");
    input.onchange();
    await vi.waitFor(() => expect(state).toMatchObject({ found: { chats: [
      { program: "claude", title: "Letters" }, { program: "chatgpt", title: "Notes" }
    ] } }));
    expect(toast).toHaveBeenCalledWith(expect.stringContaining("incomplete.zip"), { stay: true });
  } finally {
    vi.unstubAllGlobals();
  }
});
