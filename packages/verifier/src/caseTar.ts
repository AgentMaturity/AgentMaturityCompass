import type { TarMembers } from "./tarMembers.js";

export const caseLimit = 32 * 1024 * 1024;
export class UnsupportedCase extends Error {}
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const bad = (): never => {
  throw new Error("Invalid case archive");
};

export async function expandCase(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length > caseLimit || typeof DecompressionStream === "undefined") throw new UnsupportedCase();
  const stream = new Blob([Uint8Array.from(bytes)]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > caseLimit) {
      await reader.cancel().catch(() => {});
      throw new UnsupportedCase();
    }
    chunks.push(value);
  }
  const tar = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    tar.set(chunk, offset);
    offset += chunk.length;
  }
  return tar;
}

function pathOf(raw: string, dir: boolean) {
  const name = raw.replace(/^(\.\/)+/, "").replace(dir ? /\/$/ : /$^/, "");
  if (dir && (!name || name === ".") && /^\.(\/\.)*\/?$/.test(raw)) return ".";
  if (
    !name ||
    name.length > 1024 ||
    /[\\:\p{Cc}\p{Cf}]/u.test(name) ||
    name.split("/").some((part) => !part || part === "." || part === ".." || part.trim() !== part)
  )
    bad();
  return name;
}

function stringOf(data: Uint8Array) {
  const end = data.indexOf(0);
  if (end !== -1 && data.subarray(end).some((b) => b !== 0)) bad();
  return decoder.decode(end === -1 ? data : data.subarray(0, end));
}

function numberOf(data: Uint8Array) {
  const value = decoder.decode(data);
  if (!/^ *[0-7]+[ \0]*$/.test(value)) bad();
  return parseInt(value, 8);
}

function extended(data: Uint8Array): string | null {
  let path: string | null = null;
  for (let pos = 0; pos < data.length; ) {
    const space = data.indexOf(32, pos);
    if (space <= pos || space - pos > 8) bad();
    const raw = decoder.decode(data.subarray(pos, space));
    const end = pos + Number(raw);
    if (!/^[1-9][0-9]*$/.test(raw) || end <= space + 3 || end > data.length || data[end - 1] !== 10) bad();
    const entry = data.subarray(space + 1, end - 1);
    const equals = entry.indexOf(61);
    if (equals <= 0) bad();
    const key = decoder.decode(entry.subarray(0, equals));
    // macOS writes the raw bytes of this extended attribute into SCHILY records.
    // Ignore the value only after bounding the record and checking its exact name.
    if (key !== "SCHILY.xattr.com.apple.provenance") {
      const value = decoder.decode(entry.subarray(equals + 1));
      if (key === "path" && path === null) path = value;
      else if (
        !/^(?:atime|mtime|ctime|birthtime|LIBARCHIVE\.creationtime|LIBARCHIVE\.xattr\.com\.apple\.provenance|uid|gid|uname|gname)$/.test(
          key
        )
      )
        bad();
    }
    pos = end;
  }
  return path;
}

/** Binder mode rejects links and unsupported records before interpreting a member. */
export function readCaseTar(tar: Uint8Array): TarMembers {
  if (tar.length > caseLimit) throw new UnsupportedCase();
  if (tar.length % 512) bad();
  const members = new Map<string, Uint8Array>(),
    seen = new Set<string>();
  let pending: string | null = null,
    extension = false,
    count = 0;
  for (let at = 0; at + 512 <= tar.length; ) {
    const h = tar.subarray(at, at + 512);
    if (h.every((b) => b === 0)) {
      if (extension || at + 1024 > tar.length || tar.subarray(at).some((b) => b !== 0)) bad();
      const roots = [...members.keys()].filter((s) => /^(?:[^/]+\/)?binder\.json$/.test(s));
      if (roots.length !== 1) bad();
      const prefix = roots[0]!.slice(0, -11);
      for (const key of seen) {
        if (key !== "." && key !== prefix.slice(0, -1) && !key.startsWith(prefix)) bad();
        const parts = key.split("/");
        while (parts.length > 1) {
          parts.pop();
          if (members.has(parts.join("/"))) bad();
        }
      }
      // Older macOS tar writers add AppleDouble sidecars. Keep them out of
      // legacy rendering, but count them so indexed reports can refuse them.
      let appleDouble = 0;
      for (const [name, bytes] of members) {
        const target = name.replace(/(^|\/)\._([^/]+)$/, "$1$2");
        if (name === target) continue;
        if (
          !members.has(target) ||
          bytes.length < 26 ||
          new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0) !== 0x00051607
        )
          bad();
        members.delete(name);
        appleDouble++;
      }
      return { members, appleDouble };
    }
    if (++count > 2048) throw new UnsupportedCase();
    const checksum = h.reduce((sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b), 0);
    if (checksum !== numberOf(h.subarray(148, 156))) bad();
    const size = numberOf(h.subarray(124, 136));
    const type = String.fromCharCode(h[156]!);
    const start = at + 512,
      data = tar.subarray(start, start + size);
    at = start + Math.ceil(size / 512) * 512;
    if (at > tar.length || tar.subarray(start + size, at).some((b) => b !== 0)) bad();
    const raw = stringOf(h.subarray(0, 100));
    const prefix = stringOf(h.subarray(345, 500));
    if (type === "x" || type === "L") {
      if (extension || size > 65536 || !size) bad();
      pathOf(raw, false);
      pending = type === "x" ? extended(data) : stringOf(data);
      extension = true;
      continue;
    }
    const dir = type === "5";
    if ((dir && size) || (!dir && type !== "0" && type !== "\0")) bad();
    const fallback = pathOf(prefix ? prefix + "/" + raw : raw, dir);
    const name = pending === null ? fallback : pathOf(pending, dir);
    pending = null;
    extension = false;
    if (seen.has(name)) bad();
    seen.add(name);
    if (!dir) members.set(name, data);
  }
  return bad();
}
