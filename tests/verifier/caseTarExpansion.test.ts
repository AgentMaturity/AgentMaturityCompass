import { gzipSync } from "node:zlib";
import { expect, test, vi } from "vitest";
import { caseLimit, expandCase, UnsupportedCase } from "../../packages/verifier/src/caseTar.js";

test("expansion preserves every byte across gzip output chunks", async () => {
  const original = Buffer.alloc(128 * 1024 + 17, "case-record\0");
  const expanded = await expandCase(gzipSync(original));
  expect(Buffer.from(expanded).equals(original)).toBe(true);
});

test("an oversized case stays unsupported even if the stream cannot cancel cleanly", async () => {
  const bytes = gzipSync(Buffer.alloc(caseLimit + 1));
  const cancel = ReadableStreamDefaultReader.prototype.cancel;
  const cleanup = vi.spyOn(ReadableStreamDefaultReader.prototype, "cancel")
    .mockImplementationOnce(async function (this: ReadableStreamDefaultReader) {
      await cancel.call(this);
      throw new Error("stream already closed");
    });
  try {
    await expect(expandCase(bytes)).rejects.toBeInstanceOf(UnsupportedCase);
    expect(cleanup).toHaveBeenCalledOnce();
  } finally {
    cleanup.mockRestore();
  }
});
