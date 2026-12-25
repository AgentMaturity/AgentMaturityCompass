import { readCaseTar } from "./caseTar.js";
// Shared by the offline Node verifier and the browser bundle checker. Never extract to disk.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const MiB = 1024 * 1024;
export const ARCHIVE_LIMITS = { expanded: 512 * MiB, members: 20_000 };

export interface TarMembers {
  members: Map<string, Uint8Array>;
  /** AppleDouble attribute members that were skipped. */
  appleDouble: number;
}

export const isGzip = (bytes: Uint8Array) => bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;

function field(block: Uint8Array, start: number, length: number): string {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return decoder.decode(raw.subarray(0, end === -1 ? raw.length : end));
}

function octal(block: Uint8Array, start: number, length: number): number {
  const text = field(block, start, length).trim();
  if (!/^[0-7]+$/.test(text)) throw new Error("a tar header has a size that is not octal");
  return parseInt(text, 8);
}

/** The `path` record of a pax extended header, if any. */
function paxPath(data: Uint8Array): string | null {
  let at = 0;
  let path: string | null = null;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    if (space === -1) break;
    const length = Number(decoder.decode(data.subarray(at, space)));
    if (!Number.isSafeInteger(length) || length <= 0) throw new Error("a pax header is malformed");
    const record = decoder.decode(data.subarray(space + 1, at + length - 1));
    if (record.startsWith("path=")) path = record.slice(5);
    at += length;
  }
  return path;
}

/** Strips "./" and refuses absolute names and ".." segments, so a member name is always a plain relative path. */
function cleanName(name: string): string {
  const clean = name.replace(/^(\.\/)+/, "");
  if (clean.startsWith("/") || clean.split("/").includes("..")) throw new Error(`the archive member ${JSON.stringify(name)} points outside the archive`);
  return clean;
}

export function readTarMembers(tar: Uint8Array, mode?: "binder"): TarMembers {
  if (mode === "binder") return readCaseTar(tar);
  const members = new Map<string, Uint8Array>();
  let appleDouble = 0;
  let longName: string | null = null;
  let at = 0;
  let count = 0;
  while (at + 512 <= tar.length) {
    const header = tar.subarray(at, at + 512);
    if (header.every(byte => byte === 0)) break;
    if (++count > ARCHIVE_LIMITS.members) throw new Error(`more than ${ARCHIVE_LIMITS.members} archive members`);
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const dataStart = at + 512;
    if (dataStart + size > tar.length) throw new Error("the archive ends inside a member");
    const data = tar.subarray(dataStart, dataStart + size);
    at = dataStart + Math.ceil(size / 512) * 512;
    if (type === "x") { longName = paxPath(data); continue; }
    if (type === "L") { longName = field(data, 0, data.length); continue; }
    if (type === "g") continue;
    const prefix = field(header, 345, 155);
    const name = cleanName(longName ?? (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100)));
    longName = null;
    if (type !== "0" && type !== "\0") continue;
    if ((name.split("/").pop() ?? "").startsWith("._")) { appleDouble += 1; continue; }
    if (members.has(name)) throw new Error(`the archive holds ${name} twice`);
    members.set(name, data);
  }
  return { members, appleDouble };
}
