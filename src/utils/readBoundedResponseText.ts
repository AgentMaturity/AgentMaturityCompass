/** Decode strict UTF-8 after bounding all received bytes, including split code points. */
export async function readBoundedResponseText(
  response: Response,
  byteLimit: number,
  messages: { missing: string; overflow: string },
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error(messages.missing);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > byteLimit) {
        await reader.cancel();
        throw new Error(messages.overflow);
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
