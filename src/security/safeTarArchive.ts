import {
  lstatSync,
  readdirSync,
  statSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { posix, relative, resolve, sep } from "node:path";

export interface TarArchiveLimits {
  maxEntries: number;
  maxCompressedBytes: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxPathBytes: number;
}

export interface TarArchiveInspection {
  members: string[];
  totalBytes: number;
  compressedBytes: number;
}

const MONTH = /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function tarCommand(args: string[], label: string, input?: Buffer): string {
  const output = spawnSync("tar", args, {
    input,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (output.status !== 0) {
    throw new Error(`${label}: ${(`${output.stdout ?? ""}${output.stderr ?? ""}`).trim()}`);
  }
  return String(output.stdout ?? "");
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

function inspectArchive(file: string, compressedBytes: number, input: { label: string; limits: TarArchiveLimits }, bytes?: Buffer) {
  if (compressedBytes > input.limits.maxCompressedBytes) {
    throw new Error(`${input.label} compressed size exceeds the ${input.limits.maxCompressedBytes}-byte limit`);
  }

  const members = tarCommand(["-tzf", file], `failed to list ${input.label}`, bytes)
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

  const rows = tarCommand(["-tvzf", file], `failed to inspect ${input.label}`, bytes)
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

export function readTarGzipFiles(bytes: Buffer, label: string, limits: TarArchiveLimits): Map<string, { bytes: Buffer; mode: number }> {
  const { entries, totalBytes } = inspectArchive("-", bytes.length, { label, limits }, bytes);
  const regular = new Set(entries.filter(entry => entry.type === "-").map(entry => entry.path));
  if (regular.has(".")) throw new Error(`${label} contains a regular file at the archive root`);
  for (const { path } of entries) {
    for (let parent = posix.dirname(path); parent !== "."; parent = posix.dirname(parent)) {
      if (regular.has(parent)) throw new Error(`${label} contains a file used as a directory`);
    }
  }
  const output = spawnSync("tar", ["-xOzf", "-"], { input: bytes, maxBuffer: Math.max(totalBytes, 16 * 1024) });
  if (output.status !== 0 || output.stdout.length !== totalBytes) throw new Error(`failed to read ${label} contents`);
  let offset = 0;
  return new Map(entries.filter(entry => entry.type === "-").map(entry => {
    const content = output.stdout.subarray(offset, offset + entry.size);
    offset += entry.size;
    return [entry.path, { bytes: content, mode: entry.mode }];
  }));
}

function verifyExtractedTree(root: string, label: string, limits: TarArchiveLimits): void {
  const resolvedRoot = resolve(root);
  let entries = 0;
  let totalBytes = 0;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      entries += 1;
      if (entries > limits.maxEntries) {
        throw new Error(`${label} extracted entry count exceeds the ${limits.maxEntries}-entry limit`);
      }
      const path = resolve(dir, entry.name);
      const rel = relative(resolvedRoot, path);
      if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`)) {
        throw new Error(`${label} extracted outside its destination root`);
      }
      const metadata = lstatSync(path);
      if (metadata.isSymbolicLink() || (!metadata.isDirectory() && !metadata.isFile())) {
        throw new Error(`${label} extracted an unsupported link or special entry`);
      }
      if (metadata.isDirectory()) {
        walk(path);
      } else {
        totalBytes += metadata.size;
        if (metadata.size > limits.maxEntryBytes || totalBytes > limits.maxTotalBytes) {
          throw new Error(`${label} extracted size exceeds its configured byte limits`);
        }
      }
    }
  };
  walk(resolvedRoot);
}

export function extractValidatedTarGzipArchive(input: {
  file: string;
  destination: string;
  label: string;
  limits: TarArchiveLimits;
}): TarArchiveInspection {
  const inspection = inspectTarGzipArchive(input);
  const destination = resolve(input.destination);
  tarCommand(
    ["--no-same-owner", "--no-same-permissions", "-xzf", resolve(input.file), "-C", destination],
    `failed to extract ${input.label}`,
  );
  verifyExtractedTree(destination, input.label, input.limits);
  return inspection;
}
