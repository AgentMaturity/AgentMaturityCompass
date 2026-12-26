/** fs.read's presentation of a file, shared by the native tool and the pinned reader's child (HP-36 fifth review). */
// No imports: the pinned reader's child loads this module while its own entry is still running (no cycle back to it).
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The exact text of `raw`, or null when it is not valid UTF-8: decoding would replace bytes, and writing back would change them. */
export function utf8(raw: Buffer): string | null {
  try {
    return UTF8.decode(raw);
  } catch {
    return null;
  }
}

/** Header-only signatures: the retained prefix is enough to name a common binary type (R15). */
function binaryMediaType(prefix: Buffer): string {
  if (prefix.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return "image/png";
  if (prefix.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (prefix.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (prefix.subarray(0, 4).toString("latin1") === "RIFF" && prefix.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (prefix.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return "application/octet-stream";
}

export type ReadRange = { readonly offset: number; readonly limit: number };

/** HP-36 sixth review: the presentation's own refusals, typed, so the pinned child can pass the code and the parent says the same words. */
export type PresentationCode = "ERR_AMC_READ_NOT_TEXT" | "ERR_AMC_READ_PAST_END" | "ERR_AMC_FILE_TOO_LARGE";
export const CONFINED_READ_LIMIT = 64 * 1024 * 1024;

export function presentationError(code: PresentationCode, path: string, range: ReadRange | null, totalLines = 0): Error {
  const message = code === "ERR_AMC_READ_NOT_TEXT" ? `"${path}" is not UTF-8 text (binary or another encoding); read it without offset and limit`
    : code === "ERR_AMC_READ_PAST_END" ? `offset ${range?.offset ?? 0} is past the end of the file (${totalLines} lines)`
      : `"${path}" is larger than ${CONFINED_READ_LIMIT} bytes; a read confined to an eval attempt refuses it (ERR_AMC_FILE_TOO_LARGE)`;
  return Object.assign(new Error(message), { code, totalLines });
}
export type ReadPresentation = { readonly image?: boolean; readonly digest: string; readonly bytes: number; readonly retainedBytes: number; readonly seen: readonly [number, number] | null; readonly output: string };

/**
 * Stream the full observation while retaining only a capped raw prefix or numbered line range. `observe` streams the
 * file's bytes: the native tool passes its checked scan; the pinned child (HP-36 fifth review) passes the scan of the
 * leaf inside the held folder, so a confined read keeps the same bounded memory and the same output byte for byte.
 */
export function readPresentation(observe: (consume: (chunk: Buffer) => void) => { readonly digest: string; readonly bytes: number }, path: string, maxBytes: number,
  range: ReadRange | null): ReadPresentation {
  const chunks: Buffer[] = [];
  let retained = 0;
  let shownBytes = 0;
  const append = (chunk: Buffer): void => {
    shownBytes += chunk.length;
    // Up to four lookahead bytes let the final cut keep a whole UTF-8 character.
    const count = Math.min(chunk.length, maxBytes + 4 - retained);
    if (count > 0) {
      chunks.push(Buffer.from(chunk.subarray(0, count)));
      retained += count;
    }
  };
  const decoder = range === null ? null : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let line = 1;
  let lineStarted = false;
  let selectedLines = 0;
  let endsWithNewline = true;
  const notText = () => presentationError("ERR_AMC_READ_NOT_TEXT", path, range);
  const observation = observe(chunk => {
    if (range === null) { append(chunk); return; }
    try {
      if (chunk.includes(0)) throw notText();
      decoder!.decode(chunk, { stream: true });
    } catch { throw notText(); }
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      if (line >= range.offset && line - range.offset < range.limit) {
        if (!lineStarted) {
          append(Buffer.from(`${selectedLines === 0 ? "" : "\n"}${String(line).padStart(6)}\t`, "utf8"));
          selectedLines++;
          lineStarted = true;
        }
        append(chunk.subarray(start, end));
      }
      endsWithNewline = newline !== -1;
      if (newline === -1) break;
      line++;
      lineStarted = false;
      start = newline + 1;
    }
  });
  if (decoder !== null) {
    try { decoder.decode(); } catch { throw notText(); }
  }
  const totalLines = line - (endsWithNewline ? 1 : 0);
  if (range !== null && range.offset > totalLines) {
    throw presentationError("ERR_AMC_READ_PAST_END", path, range, totalLines);
  }
  const shown = Buffer.concat(chunks, retained);
  let end = Math.min(shown.length, maxBytes);
  // A cut before a continuation byte falls inside its character: omit that character.
  while (end > 0 && end < shown.length && (shown[end]! & 0xc0) === 0x80) end--;
  const slice = shown.subarray(0, end);
  const truncated = shownBytes > slice.length
    ? `\n[amc: truncated at ${maxBytes} bytes; ${shownBytes - slice.length} more]`
    : "";
  const trailer = range === null ? "" : `\n[amc: lines ${range.offset}-${Math.min(totalLines, range.offset + range.limit - 1)} of ${totalLines}]`;
  // A NUL in the first 8 KB marks binary content (grep's heuristic): describe it rather than decode bytes into the
  // model's context and the ledger. NUL-free invalid UTF-8 (Latin-1, CP1252) is still shown, lossily and labelled.
  if (range === null && slice.subarray(0, 8_000).includes(0)) {
    const media = binaryMediaType(slice);
    const description = `[amc: "${path}" is binary (${media}, ${observation.bytes} bytes, sha256 ${observation.digest}); fs.read shows UTF-8 text only]`;
    return { ...observation, retainedBytes: 0, seen: null, image: media.startsWith("image/"), output: description };
  }
  const notice = range === null && utf8(slice) === null ? "\n[amc: not valid UTF-8; shown with replacement characters]" : "";
  // HP-13: the lines this read showed, so a later edit's hint stays inside them (null: the whole file).
  const shownLines = slice.toString("utf8").split("\n").length;
  const seen: readonly [number, number] | null = range === null ? (truncated === "" ? null : [1, shownLines])
    : [range.offset, Math.min(totalLines, range.offset + (truncated === "" ? range.limit : shownLines) - 1)];
  return { ...observation, retainedBytes: slice.length, seen, output: `${slice.toString("utf8")}${truncated}${notice}${trailer}` };
}

