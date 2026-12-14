import { OutputCollector } from "../exec/outputCollector.js";

const MAX_LINE_BYTES = 1024 * 1024;
const OMITTED = "[amc: output line longer than 1 MiB omitted]";

/** Scrub exact credentials across chunks, decode UTF-8 once, then give the
 * caller complete lines for its gateway and workspace redaction policies.
 * Discard an entire overlong line, including its tail, before resuming. */
export function adapterOutput(lease: string, write: (text: string) => void) {
  let fragments: string[] = [];
  let bytes = 0;
  function accept(text: string): void {
    if (!text || bytes > MAX_LINE_BYTES) return;
    bytes += Buffer.byteLength(text);
    if (bytes <= MAX_LINE_BYTES) fragments.push(text);
    else fragments = [];
  }
  function finishLine(): string {
    const line = bytes > MAX_LINE_BYTES ? OMITTED : fragments.join("");
    fragments = [];
    bytes = 0;
    return line;
  }
  const collector = new OutputCollector(0, [lease], chunk => {
    let from = 0;
    const complete: string[] = [];
    for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", from)) {
      accept(chunk.slice(from, end));
      complete.push(finishLine(), "\n");
      from = end + 1;
    }
    accept(chunk.slice(from));
    if (complete.length) write(complete.join(""));
  });
  return {
    push(chunk: Buffer) { collector.push(chunk); },
    end() {
      collector.end();
      if (bytes > 0) write(finishLine());
    }
  };
}
