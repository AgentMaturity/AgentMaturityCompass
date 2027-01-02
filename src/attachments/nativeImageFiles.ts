import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { basename } from "node:path";
import { fileTypeForFilename, materializeNativeImages, MAX_NATIVE_IMAGE_BYTES, MAX_NATIVE_IMAGE_INPUT_BYTES, MAX_NATIVE_IMAGES, MAX_NATIVE_PDF_BYTES,
  NativeImageInputError, NO_PDF, PDF_MEDIA_TYPE, readsPdf, snapshotNativeImages, type NativeImageInput } from "./nativeImageInput.js";

/** Explicit operator paths only; no URL retrieval, symlink following or unbounded read. A PDF goes only to a `provider` whose AIs read one,
 *  or `pdfs` says that AMC itself reads its words. */
export function loadNativeImageFiles(paths: readonly string[] = [], provider = "", pdfs = readsPdf(provider)): readonly NativeImageInput[] {
  if (!Array.isArray(paths) || paths.length > MAX_NATIVE_IMAGES) throw new NativeImageInputError("Too many native image paths.");
  let total = 0;
  const images = paths.map(path => {
    if (typeof path !== "string" || !path || path.length > 4096 || path.includes("\0") || /^(?:https?|data|file):/i.test(path)) {
      throw new NativeImageInputError("--image requires an explicit local regular-file path, not a URL.");
    }
    const filename = basename(path), mediaType = fileTypeForFilename(filename), pdf = mediaType === PDF_MEDIA_TYPE, thing = pdf ? "PDF" : "picture";
    if (mediaType === null) throw new NativeImageInputError("--image supports explicit .png, .jpg, .jpeg, .gif, .webp or .pdf files only.");
    if (pdf && !pdfs) throw new NativeImageInputError(`${NO_PDF} AMC sent nothing.`);
    if (typeof constants.O_NOFOLLOW !== "number") throw new NativeImageInputError("This platform cannot enforce native image no-follow file admission.");
    let fd: number;
    try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) {
      // The system names the whole path; the name is enough for the person.
      const { code } = error as NodeJS.ErrnoException;
      throw new NativeImageInputError(`${code === "ENOENT" || code === "ENOTDIR" ? `There is no ${thing}` : code === "ELOOP" ? "AMC does not follow links, and this is one:" : `AMC cannot open the ${thing}`} ${JSON.stringify(filename)}. Nothing was sent.`);
    }
    try {
      const before = fstatSync(fd);
      if (pdf && before.isFile() && before.size > MAX_NATIVE_PDF_BYTES) throw new NativeImageInputError(`This PDF is larger than ${MAX_NATIVE_PDF_BYTES / 1024 / 1024} MB.`);
      if (!before.isFile() || before.size < 1 || (!pdf && before.size > MAX_NATIVE_IMAGE_BYTES)) throw new NativeImageInputError("--image requires a nonempty regular file within the native per-image byte limit.");
      total += before.size;
      if (total > MAX_NATIVE_IMAGE_INPUT_BYTES) throw new NativeImageInputError("--image paths exceed the native aggregate byte limit.");
      const buffer = Buffer.alloc(before.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const read = readSync(fd, buffer, length, buffer.length - length, null);
        if (read === 0) break;
        length += read;
      }
      const after = fstatSync(fd);
      if (length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
        throw new NativeImageInputError("Image file changed while it was being read; no input was queued.");
      }
      return { filename, mediaType, bytes: Buffer.from(buffer.subarray(0, length)) };
    } finally { closeSync(fd); }
  });
  return materializeNativeImages(snapshotNativeImages(images));
}
