import { AsyncLocalStorage } from "node:async_hooks";
import { readSync } from "node:fs";
import { relative } from "node:path";
import { readContainedStream } from "../../utils/containedFs.js";

const CHUNK_SIZE = 64 * 1024;
const MAX_LINE_BYTES = 16 * 1024 * 1024;
const containment = new AsyncLocalStorage<boolean>();

export function withContainedJsonlReads<T>(read: () => T): T {
  return containment.run(true, read);
}

export function containedJsonlReadsRequired(): boolean {
  return containment.getStore() === true;
}

/** Visit nonblank lines in order with memory bounded to a single record. */
export function visitContainedJsonl(workspace: string, path: string, visit: (line: string, lineNumber: number) => void): void {
  readContainedStream(workspace, relative(workspace, path), (fd, opened) => {
    const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
    let parts: Buffer[] = [], bytes = 0, lineNumber = 0;
    for (let offset = 0; offset < opened.size;) {
      const length = readSync(fd, buffer, 0, Math.min(opened.size - offset, buffer.length), null);
      if (length === 0) throw new Error("JSONL evidence shrank while being read");
      offset += length;
      const chunk = buffer.subarray(0, length);
      for (let start = 0; start < length;) {
        const newline = chunk.indexOf(10, start);
        const end = newline === -1 ? length : newline;
        bytes += end - start;
        if (bytes > MAX_LINE_BYTES) throw new Error("A JSONL evidence record exceeds its 16 MiB line limit");
        parts.push(Buffer.from(chunk.subarray(start, end)));
        start = end + 1;
        if (newline !== -1) {
          const line = Buffer.concat(parts, bytes).toString("utf8");
          if (line.trim().length > 0) visit(line, ++lineNumber);
          parts = [];
          bytes = 0;
        }
      }
    }
    if (bytes > 0) {
      const line = Buffer.concat(parts, bytes).toString("utf8");
      if (line.trim().length > 0) visit(line, ++lineNumber);
    }
  });
}
