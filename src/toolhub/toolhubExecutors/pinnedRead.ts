import { constants as bufferConstants } from "node:buffer";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { presentationError, type PresentationCode } from "../../tools/builtin/fsReadPresentation.js";
import { readBinding, readInPinnedDirectory, type PinnedRead } from "./pinnedReadBinding.js";

const HERE = fileURLToPath(import.meta.url);
const ENTRY = "--amc-toolhub-pinned-read";
const RECORD_BYTES = 128;
const safeCode = (value: unknown): string => typeof value === "string" && /^E[A-Z0-9_]{1,63}$/.test(value) ? value : "EIO";

/**
 * HP-36 fifth review: what else the same pinned child can do for the native file tools in a confined call (an eval
 * attempt). `present` streams fs.read's presentation of the checked leaf inside the held folder (bounded memory, the
 * native output and digest); `search` runs glob or grep inside the held folder (src/tools/builtin/heldSearch.ts).
 */
export type PinnedPresent = { readonly path: string; readonly maxBytes: number; readonly range: { readonly offset: number; readonly limit: number } | null };
type PinnedJobMode = PinnedRead & { present?: PinnedPresent; search?: unknown };

/** The child's answer for one job: raw bytes, or a JSON answer for a native presentation or search. */
async function answer(job: PinnedJobMode): Promise<Buffer> {
  if (job.search !== undefined) {
    const { scanHeld } = await import("../../tools/builtin/heldSearch.js");
    return Buffer.from(JSON.stringify(await scanHeld(job.search as Parameters<typeof scanHeld>[0])));
  }
  if (job.present === undefined) return readInPinnedDirectory(job);
  const present = job.present;
  const { CONFINED_READ_LIMIT, presentationError, readPresentation } = await import("../../tools/builtin/fsReadPresentation.js");
  const { scanRegularFile } = await import("../../tools/builtin/fsRegularFile.js");
  return readInPinnedDirectory(job, (leaf, identity) => {
    // HP-36 sixth review: an admission limit (no more than CONFINED_READ_LIMIT bytes are ever read for a confined
    // read), and the presentation's own refusals passed back typed, never as arbitrary child error text.
    try {
      if (lstatSync(leaf).size > CONFINED_READ_LIMIT) throw presentationError("ERR_AMC_FILE_TOO_LARGE", present.path, present.range);
      return Buffer.from(JSON.stringify(readPresentation((consume) => {
        const seen = scanRegularFile(leaf, consume, identity, CONFINED_READ_LIMIT + 1);
        if (seen.bytes > CONFINED_READ_LIMIT) throw presentationError("ERR_AMC_FILE_TOO_LARGE", present.path, present.range);
        return seen;
      }, present.path, present.maxBytes, present.range)));
    } catch (error) {
      const { code, totalLines } = error as { code?: unknown; totalLines?: unknown };
      if (code !== "ERR_AMC_READ_NOT_TEXT" && code !== "ERR_AMC_READ_PAST_END" && code !== "ERR_AMC_FILE_TOO_LARGE") throw error;
      return Buffer.from(JSON.stringify({ refusal: { code, totalLines: typeof totalLines === "number" ? totalLines : 0 } }));
    }
  });
}

// Return raw bytes on stdout, with a separate, bounded completion record on stderr.
if (process.argv[2] === ENTRY && process.argv[1] && realpathSync(process.argv[1]) === realpathSync(HERE)) {
  const fail = (error: NodeJS.ErrnoException) => {
    writeFileSync(2, safeCode(error?.code));
    process.exitCode = 1;
  };
  // No top-level await: it would make every module that imports this one impossible to require() from CommonJS.
  void (async () => {
    try {
      const job = JSON.parse(readFileSync(0, "utf8")) as PinnedJobMode & { id: string };
      const data = await answer(job);
      // The parent drains a pipe. Let Node handle backpressure before announcing completion.
      process.stdout.once("error", fail);
      process.stdout.write(data, error => {
        if (!error) writeFileSync(2, `${job.id} ${data.length}`);
      });
    } catch (error) {
      fail(error as NodeJS.ErrnoException);
    }
  })();
}

export function runPinnedRead(job: PinnedJobMode, timeoutMs = 6_000): Buffer {
  const id = randomUUID(), end = Number(job.end);
  const dataBytes = end < 0 ? bufferConstants.MAX_LENGTH : Math.min(Math.trunc(end) || 0, bufferConstants.MAX_LENGTH);
  const args = HERE.endsWith(".ts")
    ? ["--import", pathToFileURL(join(dirname(HERE), "../../../node_modules/tsx/dist/loader.mjs")).href, HERE, ENTRY]
    : [HERE, ENTRY];
  const child = spawnSync(process.execPath, args, { cwd: job.root.path, env: {}, input: JSON.stringify({ ...job, id }),
    maxBuffer: dataBytes + RECORD_BYTES, timeout: timeoutMs, killSignal: "SIGKILL", windowsHide: true });
  const record = child.stderr && child.stderr.length <= RECORD_BYTES ? child.stderr.toString() : "";
  if (!child.error && child.status === 0 && child.signal === null && child.stdout.length <= dataBytes &&
    record === `${id} ${child.stdout.length}`) return child.stdout;
  const code = safeCode((child.error as NodeJS.ErrnoException | undefined)?.code ?? record);
  const message = code === "ERR_AMC_NON_REGULAR_FILE" || code === "EISDIR" ? "ToolHub read requires a regular file." :
    `ToolHub could not read the checked file (${code}); it may have changed location.`;
  throw Object.assign(new Error(message), { code });
}

/** A JSON answer is at most this many bytes per byte of text it carries (escapes), plus room for the framing. */
const answerBytes = (textBytes: number): string => String(6 * textBytes + 64 * 1024);

/**
 * HP-36 fifth review: fs.read's presentation of `path` under the held `root`, made in the pinned child as it streams
 * the file (only the shown prefix or range is kept, so a large file costs no more memory than on the native path).
 */
export function readPinnedPresentation(root: PinnedRead["root"], path: string, present: PinnedPresent): { digest: string; bytes: number; retainedBytes: number; seen: readonly [number, number] | null; output: string } {
  const binding = readBinding(root, path);
  if (binding.identity === null) throw Object.assign(new Error(`"${present.path}" does not exist`), { code: "ENOENT" });
  const answered = JSON.parse(runPinnedRead({ root, path, folders: binding.folders, identity: binding.identity, end: answerBytes(present.maxBytes), present }).toString("utf8")) as
    ReturnType<typeof readPinnedPresentation> & { refusal?: { code: PresentationCode; totalLines: number } };
  if (answered.refusal !== undefined) throw presentationError(answered.refusal.code, present.path, present.range, answered.refusal.totalLines);
  return answered;
}

/**
 * HP-36 fifth review: at most `maxBytes` of the file at `path` under a held `root`, by the same pinned child; null when
 * absent at binding time; a larger file is refused (`ERR_AMC_FILE_TOO_LARGE`), never read whole.
 */
export function readPinnedFile(root: PinnedRead["root"], path: string, maxBytes: number): Buffer | null {
  const binding = readBinding(root, path);
  if (binding.identity === null) return null;
  const bytes = runPinnedRead({ root, path, folders: binding.folders, identity: binding.identity, end: String(maxBytes + 1) });
  if (bytes.length > maxBytes) throw Object.assign(new Error(`the file is larger than ${maxBytes} bytes; a confined write or edit does not read it (ERR_AMC_FILE_TOO_LARGE)`), { code: "ERR_AMC_FILE_TOO_LARGE" });
  return bytes;
}

/** HP-36 fifth review: a confined glob or grep, run inside the held folder by the same child; its JSON answer. */
export function runPinnedSearch(root: PinnedRead["root"], search: unknown, maxAnswerBytes: number, timeoutMs: number): Buffer {
  return runPinnedRead({ root, path: root.path, folders: [], identity: null, end: answerBytes(maxAnswerBytes), search }, timeoutMs);
}
