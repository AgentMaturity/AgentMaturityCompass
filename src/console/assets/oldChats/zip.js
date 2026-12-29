// ChatGPT and Claude send a copy of all your data as one ZIP file. The chats stand in it as conversations.json, or as
// conversations-000.json and so on. AMC asks for the end of the file, for its list and for these parts only, so a gigabyte of
// pictures beside them does no harm. The page and the terminal use the same reader.
//
// The file comes from outside: no name in it becomes a path, nothing in it runs, and reading and unpacking stop at MOST_UNPACKED.
import { END_BYTES, endOf, entriesOf, headOf, OfficeProblem, unpack } from "../officeText.js";

const MOST_UNPACKED = 400 * 1024 * 1024, LONGEST_LIST = 32 * 1024 * 1024, MOST_PARTS = 200;
const isChats = (name) => /(?:^|\/)conversations(?:-\d{1,5})?\.json$/i.test(name) && !name.startsWith("__MACOSX/");
export const isZip = (name) => /\.zip$/i.test(name);

/** The text of each file with chats, one after the other. Nothing when the ZIP file holds no chats.
 *  @param {{ size: number, read: (from: number, to: number) => Promise<Uint8Array> }} file */
export async function* chatTexts({ size, read }) {
  const room = { bytes: MOST_UNPACKED };
  try {
    const { count, at, length } = endOf(await read(Math.max(0, size - END_BYTES), size));
    if (length > LONGEST_LIST || at + length > size) throw new Error("The list of files is too long, or it lies outside.");
    const parts = entriesOf(await read(at, at + length), count, isChats);
    if (parts.length > MOST_PARTS) throw new Error("It names more files with chats than ChatGPT or Claude write.");
    for (const { packed, size: bytes, local } of parts) {
      const from = local + headOf(await read(local, local + 30));
      if (from + bytes > size) throw new Error("The file is not whole.");
      if ((room.bytes -= bytes) < 0) throw new Error("Its files together are too large."); // several names can point at the same place
      const data = await read(from, from + bytes);
      yield new TextDecoder().decode(packed ? await unpack(data, room) : data);
    }
  } catch (error) {
    throw new OfficeProblem(room.bytes < 0 ? "Its chats are much larger inside than they look. AMC stopped reading them."
      : "AMC cannot open this ZIP file. Open it yourself, then choose conversations.json from it.", { cause: error });
  }
}
