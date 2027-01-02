export async function readUpstreamBody(
  body: ReadableStream<Uint8Array> | null,
  onChunk?: (chunk: Buffer) => void | Promise<void>
): Promise<Buffer> {
  if (!body) {
    return Buffer.alloc(0);
  }
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value || value.byteLength === 0) {
      continue;
    }
    const chunk = Buffer.from(value);
    chunks.push(chunk);
    if (onChunk) {
      await onChunk(chunk);
    }
  }
  return Buffer.concat(chunks);
}

export function extractUsage(payload: unknown): Record<string, unknown> | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const row = payload as Record<string, unknown>;
  if (row.usage && typeof row.usage === "object") {
    return row.usage as Record<string, unknown>;
  }
  if (row.usageMetadata && typeof row.usageMetadata === "object") {
    return row.usageMetadata as Record<string, unknown>;
  }
  return null;
}

export function extractModel(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) {
    return null;
  }
  const row = payload as Record<string, unknown>;
  if (typeof row.model === "string") {
    return row.model;
  }
  if (typeof row.modelId === "string") {
    return row.modelId;
  }
  return null;
}
