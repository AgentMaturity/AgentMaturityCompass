import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const MAX_ENTRY_BYTES = 100 * 1024 * 1024;
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

export function openDesktopZip(path) {
  const bytes = readFileSync(path);
  const invalid = (reason) => { throw new Error(`invalid ZIP ${path}: ${reason}`); };
  const u16 = (offset) => bytes.readUInt16LE(offset);
  const u32 = (offset) => bytes.readUInt32LE(offset);
  let end = bytes.length - 22;
  const commentLimit = Math.max(0, end - 0xffff);
  while (end >= commentLimit && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < commentLimit) invalid("missing end of central directory");
  const count = u16(end + 10);
  const directory = u32(end + 16);
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count || count === 0xffff ||
      directory + u32(end + 12) !== end) invalid("unsupported or inconsistent central directory");

  const entries = new Map();
  const ranges = [];
  let cursor = directory;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) invalid("bad central directory entry");
    const flags = u16(cursor + 8), method = u16(cursor + 10), crc = u32(cursor + 16);
    const compressed = u32(cursor + 20), size = u32(cursor + 24), nameLength = u16(cursor + 28);
    const local = u32(cursor + 42);
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = nameBytes.toString("utf8");
    const next = cursor + 46 + nameLength + u16(cursor + 30) + u16(cursor + 32);
    if (next > end || u16(cursor + 34) || (flags & ~0x080e) || (method !== 0 && method !== 8) ||
        compressed === 0xffffffff || size === 0xffffffff) invalid(`unsupported or truncated entry ${name}`);
    if (!name || !Buffer.from(name).equals(nameBytes) || /[\\:\x00-\x1f\x7f]/.test(name) ||
        name.replace(/\/$/, "").split("/").some((part) => !part || part === "." || part === "..")) invalid("unsafe entry name");
    if (entries.has(name)) invalid(`duplicate entry ${name}`);
    if (local + 30 > directory || u32(local) !== 0x04034b50 || u16(local + 6) !== flags ||
        u16(local + 8) !== method || u16(local + 26) !== nameLength) invalid(`bad local header for ${name}`);
    const start = local + 30 + nameLength + u16(local + 28);
    let finish = start + compressed;
    if (finish > directory || !bytes.subarray(local + 30, local + 30 + nameLength).equals(nameBytes)) invalid(`bad entry bounds or name for ${name}`);
    if (flags & 8) {
      // Windows bsdtar streams ZIP entries and puts their CRC and sizes after the compressed data.
      const matchesDescriptor = (offset) => offset + 12 <= directory &&
        u32(offset) === crc && u32(offset + 4) === compressed && u32(offset + 8) === size;
      if (finish + 4 <= directory && u32(finish) === 0x08074b50 && matchesDescriptor(finish + 4)) finish += 16;
      else if (matchesDescriptor(finish)) finish += 12;
      else invalid(`bad data descriptor for ${name}`);
    } else if (u32(local + 14) !== crc || u32(local + 18) !== compressed || u32(local + 22) !== size) {
      invalid(`local header disagrees with central directory for ${name}`);
    }
    ranges.push([local, finish]);
    entries.set(name, { start, compressed, method, size, crc });
    cursor = next;
  }
  if (cursor !== end) invalid("unexpected central directory data");
  ranges.sort(([a], [b]) => a - b);
  if (ranges.some(([start], index) => index > 0 && start < ranges[index - 1][1])) invalid("overlapping entries");

  return {
    has: (name) => entries.has(name),
    read(name) {
      const entry = entries.get(name);
      if (!entry) invalid(`missing entry ${name}`);
      const { start, compressed, method, size, crc } = entry;
      if (size > MAX_ENTRY_BYTES || (method === 0 && compressed !== size)) invalid(`invalid size for ${name}`);
      const data = bytes.subarray(start, start + compressed);
      const output = method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, size) });
      if (output.length !== size || crc32(output) !== crc) invalid(`size or CRC mismatch for ${name}`);
      return output;
    }
  };
}
