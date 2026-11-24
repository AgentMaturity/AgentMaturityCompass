import { constants as bufferConstants } from "node:buffer";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readBinding, readInPinnedDirectory, type PinnedRead } from "./pinnedReadBinding.js";

const HERE = fileURLToPath(import.meta.url);
const ENTRY = "--amc-toolhub-pinned-read";
const RECORD_BYTES = 128;
const safeCode = (value: unknown): string => typeof value === "string" && /^E[A-Z0-9_]{1,63}$/.test(value) ? value : "EIO";

// Return raw bytes on stdout, with a separate, bounded completion record on stderr.
if (process.argv[2] === ENTRY && process.argv[1] && realpathSync(process.argv[1]) === realpathSync(HERE)) {
  const fail = (error: NodeJS.ErrnoException) => {
    writeFileSync(2, safeCode(error?.code));
    process.exitCode = 1;
  };
  try {
    const job = JSON.parse(readFileSync(0, "utf8")) as PinnedRead & { id: string };
    const data = readInPinnedDirectory(job);
    // The parent drains a pipe. Let Node handle backpressure before announcing completion.
    process.stdout.once("error", fail);
    process.stdout.write(data, error => {
      if (!error) writeFileSync(2, `${job.id} ${data.length}`);
    });
  } catch (error) {
    fail(error as NodeJS.ErrnoException);
  }
}

/**
 * HP-36 fifth review: the whole file at `path` under a held `root`, read by the same pinned child ToolHub uses (the
 * root entered by identity, each folder by name with its identity checked, the leaf opened without following).
 * Null when the file is absent at binding time. Shared by the native file tools for a confined (eval attempt) call.
 */
export function readPinnedFile(root: PinnedRead["root"], path: string): Buffer | null {
  const binding = readBinding(root, path);
  if (binding.identity === null) return null;
  return runPinnedRead({ root, path, folders: binding.folders, identity: binding.identity, end: "Infinity" });
}

export function runPinnedRead(job: PinnedRead): Buffer {
  const id = randomUUID(), end = Number(job.end);
  const dataBytes = end < 0 ? bufferConstants.MAX_LENGTH : Math.min(Math.trunc(end) || 0, bufferConstants.MAX_LENGTH);
  const args = HERE.endsWith(".ts")
    ? ["--import", pathToFileURL(join(dirname(HERE), "../../../node_modules/tsx/dist/loader.mjs")).href, HERE, ENTRY]
    : [HERE, ENTRY];
  const child = spawnSync(process.execPath, args, { cwd: job.root.path, env: {}, input: JSON.stringify({ ...job, id }),
    maxBuffer: dataBytes + RECORD_BYTES, timeout: 6_000, killSignal: "SIGKILL", windowsHide: true });
  const record = child.stderr && child.stderr.length <= RECORD_BYTES ? child.stderr.toString() : "";
  if (!child.error && child.status === 0 && child.signal === null && child.stdout.length <= dataBytes &&
    record === `${id} ${child.stdout.length}`) return child.stdout;
  const code = safeCode((child.error as NodeJS.ErrnoException | undefined)?.code ?? record);
  const message = code === "ERR_AMC_NON_REGULAR_FILE" || code === "EISDIR" ? "ToolHub read requires a regular file." :
    `ToolHub could not read the checked file (${code}); it may have changed location.`;
  throw Object.assign(new Error(message), { code });
}
