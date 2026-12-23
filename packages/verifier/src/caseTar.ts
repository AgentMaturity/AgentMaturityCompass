import { caseLimit, UnsupportedCase } from "../../../src/trust/caseArchive.js";
export { caseLimit, readCaseTar, reviewedLayout, UnsupportedCase } from "../../../src/trust/caseArchive.js";

export async function expandCase(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length > caseLimit || typeof DecompressionStream === "undefined") throw new UnsupportedCase();
  const stream = new Blob([Uint8Array.from(bytes)]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > caseLimit) {
      await reader.cancel().catch(() => {});
      throw new UnsupportedCase();
    }
    chunks.push(value);
  }
  const tar = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    tar.set(chunk, offset);
    offset += chunk.length;
  }
  return tar;
}
