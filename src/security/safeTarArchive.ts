import {
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { posix, relative, resolve, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

export interface TarArchiveLimits {
  maxEntries: number;
  maxCompressedBytes: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxPathBytes: number;
  maxListingBytes?: number;
}

export interface TarArchiveInspection {
  members: string[];
  totalBytes: number;
  compressedBytes: number;
}

const MONTH = /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Only for an archive that AMC packs, or whose signature it checked: there the computer is slow, not the file at fault. */
export class ArchiveTimeout extends Error {
  readonly advice: string;
  constructor(readonly seconds: number, label?: string, cause?: unknown) {
    const advice = `The archive tool timed out after ${seconds} seconds. Try again when the computer is less busy.`;
    super(label ? `${label}: ${advice}` : advice, { cause });
    this.advice = advice;
  }
}

function tarSeconds(bytes: number, entries = 0): number {
  return 60 + Math.floor(bytes / (2 * 1024 ** 2)) + Math.floor(entries / 200);
}

/** Without `seconds` the archive comes from outside: it gets a minute, however large it is. */
function runTar(args: string[], label: string, seconds?: number, input?: Buffer, maxBuffer = 16 * 1024 * 1024): Buffer {
  // A blocked archive pipe also blocks JS timers. Let the child runner enforce the deadline.
  const output = spawnSync("tar", args, { input, maxBuffer, timeout: (seconds ?? 60) * 1000, killSignal: "SIGKILL" });
  if (output.error || output.status !== 0) {
    const code = (output.error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ETIMEDOUT" && seconds !== undefined) throw new ArchiveTimeout(seconds, label, output.error);
    const detail = code === "ETIMEDOUT" ? "archive tool timed out after 60 seconds" :
      output.stderr?.toString("utf8").trim() || code || output.signal || `exit ${output.status}`;
    // Standard output can contain the private contents of the archive.
    throw new Error(`${label}: ${detail}`, { cause: output.error ?? output.signal ?? undefined });
  }
  return output.stdout;
}

/** Files that are `locked` cannot shrink. Packing them takes seconds and saves nothing, so AMC only wraps them. */
export function createTarGzipArchive(sourceDir: string, outFile: string, locked = false): void {
  const { totalBytes, entries } = measureTree(sourceDir, "archive source");
  const wrap = locked && totalBytes < 2e9; // Node reads less than 2 GiB at once.
  runTar([wrap ? "-cf" : "-czf", outFile, "-C", sourceDir, "."], "failed to create tarball", tarSeconds(totalBytes, entries));
  if (wrap) writeFileSync(outFile, gzipSync(readFileSync(outFile), { level: 0 }));
}

export function assertSafeTarMemberPath(input: {
  rawPath: string;
  label: string;
  maxPathBytes: number;
}): string {
  const { rawPath, label, maxPathBytes } = input;
  if (
    !rawPath
    || /[\u0000-\u001f\u007f]/.test(rawPath)
    || rawPath.includes("\\")
    || Buffer.byteLength(rawPath, "utf8") > maxPathBytes
  ) {
    throw new Error(`${label} contains an unsafe member path: ${JSON.stringify(rawPath)}`);
  }
  if (rawPath.startsWith("/") || /^[A-Za-z]:/.test(rawPath)) {
    throw new Error(`${label} contains an absolute member path: ${rawPath}`);
  }
  const portablePath = rawPath.replace(/\/+$/, "");
  // "." and "./" are the archive's own root entry, which `tar -czf -C dir .`
  // always emits. Extracting it is a no-op inside the destination, not an
  // escape, so it is permitted; ".." in any position still is not.
  if (portablePath === "." || portablePath === "") {
    return ".";
  }
  // A single leading "./" is how tar writes members of an archive created with
  // `-C dir .`; it is semantically identical to the bare path. Strip it before
  // the traversal checks so "./secret.txt" is treated as "secret.txt". Internal
  // "/./" and any ".." are left for the checks below to reject.
  const withoutLeadingDot = portablePath.startsWith("./")
    ? portablePath.slice(2)
    : portablePath;
  if (withoutLeadingDot === "" || withoutLeadingDot === ".") {
    return ".";
  }
  const normalized = posix.normalize(withoutLeadingDot);
  if (
    normalized === ".."
    || normalized.startsWith("../")
    || normalized.includes("/../")
    || normalized !== withoutLeadingDot
    || normalized.split("/").some((segment) => segment.length === 0 || segment === "." || segment === "..")
  ) {
    throw new Error(`${label} member escapes the extraction root: ${rawPath}`);
  }
  return normalized;
}

function parseVerboseSize(row: string, label: string): number {
  const tokens = row.trim().split(/\s+/);
  const dateIndex = tokens.findIndex((token, index) => index > 0 && (MONTH.test(token) || ISO_DATE.test(token)));
  if (dateIndex < 1) {
    throw new Error(`${label} member size could not be parsed safely`);
  }
  const rawSize = tokens[dateIndex - 1];
  if (!/^\d+$/.test(rawSize ?? "")) {
    throw new Error(`${label} member size is invalid`);
  }
  const size = Number(rawSize);
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new Error(`${label} member size is outside the supported range`);
  }
  return size;
}

export function inspectTarGzipArchive(input: {
  file: string;
  label: string;
  limits: TarArchiveLimits;
}): TarArchiveInspection {
  const file = resolve(input.file);
  const { entries: _entries, ...inspection } = inspectArchive(file, statSync(file).size, input);
  return inspection;
}

function inspectArchive(file: string, compressedBytes: number, input: { label: string; limits: TarArchiveLimits }, bytes?: Buffer, checked = false) {
  if (compressedBytes > input.limits.maxCompressedBytes) {
    throw new Error(`${input.label} compressed size exceeds the ${input.limits.maxCompressedBytes}-byte limit`);
  }

  const members = runTar(["-tzf", file], `failed to list ${input.label}`, checked ? tarSeconds(compressedBytes) : undefined, bytes, input.limits.maxListingBytes).toString("utf8")
    .split(/\r?\n/)
    .filter((entry) => entry.length > 0);
  if (members.length === 0 || members.length > input.limits.maxEntries) {
    throw new Error(`${input.label} has an invalid member count: ${members.length}`);
  }

  const normalizedMembers = members.map((rawPath) => assertSafeTarMemberPath({
    rawPath,
    label: input.label,
    maxPathBytes: input.limits.maxPathBytes,
  }));
  if (new Set(normalizedMembers).size !== normalizedMembers.length) {
    throw new Error(`${input.label} contains duplicate member paths`);
  }

  const rows = runTar(["-tvzf", file], `failed to inspect ${input.label}`, checked ? tarSeconds(compressedBytes, members.length) : undefined, bytes, input.limits.maxListingBytes).toString("utf8")
    .split(/\r?\n/)
    .filter((entry) => entry.length > 0);
  if (rows.length !== members.length) {
    throw new Error(`${input.label} type listing does not match its member listing`);
  }

  let totalBytes = 0;
  const entries = rows.map((row, index) => {
    const type = row[0];
    if (type !== "-" && type !== "d") {
      throw new Error(`${input.label} contains an unsupported link or special archive type: ${type ?? "unknown"}`);
    }
    const size = parseVerboseSize(row, input.label);
    if (size > input.limits.maxEntryBytes) {
      throw new Error(`${input.label} member size exceeds the ${input.limits.maxEntryBytes}-byte limit`);
    }
    totalBytes += size;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > input.limits.maxTotalBytes) {
      throw new Error(`${input.label} uncompressed size exceeds the ${input.limits.maxTotalBytes}-byte limit`);
    }
    return { path: normalizedMembers[index]!, size, type, mode: parseInt(row.slice(1, 10).split("").reduce((bits, char) => bits + (char === "-" ? "0" : "1"), ""), 2) & 0o777 };
  });

  return { members: normalizedMembers, totalBytes, compressedBytes, entries };
}

/** `checked`: AMC checked the signature on these bytes first, so the time may grow with them. */
export function readTarGzipFiles(bytes: Buffer, label: string, limits: TarArchiveLimits, checked = false): Map<string, { bytes: Buffer; mode: number }> {
  const { entries, totalBytes } = inspectArchive("-", bytes.length, { label, limits }, bytes, checked);
  const regular = new Set(entries.filter(entry => entry.type === "-").map(entry => entry.path));
  if (regular.has(".")) throw new Error(`${label} contains a regular file at the archive root`);
  for (const { path } of entries) {
    for (let parent = posix.dirname(path); parent !== "."; parent = posix.dirname(parent)) {
      if (regular.has(parent)) throw new Error(`${label} contains a file used as a directory`);
    }
  }
  const contents = runTar(["-xOzf", "-"], `failed to read ${label} contents`, checked ? tarSeconds(bytes.length, entries.length) : undefined, bytes, Math.max(totalBytes, 16 * 1024));
  if (contents.length !== totalBytes) throw new Error(`failed to read ${label} contents`);
  let offset = 0;
  return new Map(entries.filter(entry => entry.type === "-").map(entry => {
    const content = contents.subarray(offset, offset + entry.size);
    offset += entry.size;
    return [entry.path, { bytes: content, mode: entry.mode }];
  }));
}

/**
 * Reads an archive of a few plain files that nobody has checked yet. AMC unpacks it in memory and stops at the first entry
 * above a limit. No archive program sees it: a prepared file could hold that program for as long as it may run.
 */
export function readSmallArchive(packed: Buffer, label: string, limits: Required<TarArchiveLimits>): Map<string, { bytes: Buffer; mode: number }> {
  if (packed.length > limits.maxCompressedBytes) throw new Error(`${label} compressed size exceeds the ${limits.maxCompressedBytes}-byte limit`);
  let tar: Buffer;
  // Only the lists in it can get larger. What is locked in it cannot shrink, so it is as large here as in the file.
  try { tar = gunzipSync(packed, { maxOutputLength: packed.length + limits.maxListingBytes }); }
  catch (error) {
    const code = String((error as NodeJS.ErrnoException).code), atFault = code === "ERR_BUFFER_TOO_LARGE" || /^Z_(?!MEM)/.test(code);
    throw new Error(`failed to unpack ${label}: ${code}`, atFault ? {} : { cause: error });
  }
  const text = (from: number, length: number): string => tar.toString("utf8", from, from + length).split("\0", 1)[0]!;
  const octal = (from: number, length: number): number => /^ *[0-7]+ *$/.test(text(from, length)) ? parseInt(text(from, length), 8) : NaN;
  const files = new Map<string, { bytes: Buffer; mode: number }>(), seen = new Set<string>();
  // Each entry is a block of 512 bytes with its name, mode, size and type, and then its bytes. An empty block ends the archive.
  for (let at = 0, entries = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const size = octal(at + 124, 12), type = tar.toString("latin1", at + 156, at + 157), bytes = tar.subarray(at + 512, at + 512 + size);
    if (!(size <= limits.maxEntryBytes)) throw new Error(`${label} member size exceeds the ${limits.maxEntryBytes}-byte limit`);
    if (++entries > limits.maxEntries) throw new Error(`${label} has more than ${limits.maxEntries} members`);
    if (bytes.length !== size) throw new Error(`${label} is cut off`);
    // A short note of the archive program about the next file, such as its time. No name or size here needs one.
    const note = type === "x" || type === "g";
    if (note ? size > 1e6 || /(?:^|\n)\d+ (?:path|size)=/.test(bytes.toString("latin1")) : !["0", "\0", "5"].includes(type)) {
      throw new Error(`${label} contains an unsupported link or special archive type: ${JSON.stringify(type)}`);
    }
    if (!note) {
      const path = assertSafeTarMemberPath({ rawPath: text(at, 100), label, maxPathBytes: limits.maxPathBytes });
      if (seen.has(path)) throw new Error(`${label} contains duplicate member paths`);
      seen.add(path);
      if (type !== "5") files.set(path, { bytes, mode: octal(at + 100, 8) & 0o777 });
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

function measureTree(root: string, label: string, limits?: TarArchiveLimits): { entries: number; totalBytes: number } {
  const resolvedRoot = resolve(root);
  let entries = 0;
  let totalBytes = 0;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      entries += 1;
      if (limits && entries > limits.maxEntries) {
        throw new Error(`${label} extracted entry count exceeds the ${limits.maxEntries}-entry limit`);
      }
      const path = resolve(dir, entry.name);
      const rel = relative(resolvedRoot, path);
      if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`)) {
        throw new Error(`${label} extracted outside its destination root`);
      }
      const metadata = lstatSync(path);
      if (metadata.isSymbolicLink() || (!metadata.isDirectory() && !metadata.isFile())) {
        throw new Error(`${label} ${limits ? "extracted" : "contains"} an unsupported link or special entry`);
      }
      if (metadata.isDirectory()) {
        walk(path);
      } else {
        totalBytes += metadata.size;
        if (limits && (metadata.size > limits.maxEntryBytes || totalBytes > limits.maxTotalBytes)) {
          throw new Error(`${label} extracted size exceeds its configured byte limits`);
        }
      }
    }
  };
  walk(resolvedRoot);
  return { entries, totalBytes };
}

export function extractValidatedTarGzipArchive(input: {
  file: string;
  destination: string;
  label: string;
  limits: TarArchiveLimits;
}): TarArchiveInspection {
  const inspection = inspectTarGzipArchive(input);
  const destination = resolve(input.destination);
  runTar(
    ["--no-same-owner", "--no-same-permissions", "-xzf", resolve(input.file), "-C", destination],
    `failed to extract ${input.label}`,
  );
  measureTree(destination, input.label, input.limits);
  return inspection;
}
