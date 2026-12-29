import { extname } from "node:path";
import { detonateAttachment } from "../shield/attachmentDetonation.js";
import { canonicalize } from "../utils/json.js";

/** Local admission limits, not a claim about a remote model's capabilities. */
export const MAX_NATIVE_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_NATIVE_IMAGE_INPUT_BYTES = 8 * 1024 * 1024;
export const MAX_NATIVE_IMAGES = 20;
/** All pictures of a chat in one request. As text they still fit into the 32 MiB that an encoder writes. */
export const MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_REQUEST_IMAGES = 100;
export const NATIVE_IMAGE_INPUT_FORMAT = "amc-image-input@1";
/** A PDF goes the way of a picture: its bytes as they are, in the same signed rows. Only some companies read it. */
export const PDF_MEDIA_TYPE = "application/pdf";
export const MAX_NATIVE_PDF_BYTES = 7 * 1024 * 1024;
export type NativeImageMediaType = "image/png" | "image/jpeg" | "image/gif" | "image/webp" | typeof PDF_MEDIA_TYPE;
export interface NativeImageInput {
  readonly filename: string;
  readonly mediaType: NativeImageMediaType;
  readonly bytes: Buffer;
}
/** Base64 is immutable and exists in the blob-backed inbox payload, never metadata. */
export interface QueuedNativeImage {
  readonly filename: string;
  readonly mediaType: NativeImageMediaType;
  readonly data: string;
}
export class NativeImageInputError extends Error {
  constructor(message: string) { super(message); this.name = "NativeImageInputError"; }
}
const TYPES: Readonly<Record<string, NativeImageMediaType>> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"
};
export function imageTypeForFilename(filename: string): NativeImageMediaType | null {
  return TYPES[extname(filename).toLowerCase()] ?? null;
}
/** The same for a picture or a PDF. */
export const fileTypeForFilename = (filename: string): NativeImageMediaType | null => /\.pdf$/i.test(filename) ? PDF_MEDIA_TYPE : imageTypeForFilename(filename);
/** Claude, Gemini and OpenAI's newer interface read a PDF. AMC sends it to them as it is. The others get its words (documents/pdfWords.ts). */
export const readsPdf = (provider: string): boolean => ["openai-responses", "anthropic", "gemini", "gemini-audio"].includes(provider);
export const NO_PDF = "This AI gets no PDF from AMC. Claude, Gemini and OpenAI Responses do, with a key.";
/** Header/container checks only; no decoder, malware or prompt-injection verdict. */
export function nativeImageMediaType(bytes: Buffer): NativeImageMediaType | null {
  if (!Buffer.isBuffer(bytes)) return null;
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
      && bytes.readUInt32BE(8) === 13 && bytes.toString("ascii", 12, 16) === "IHDR"
      && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0) return "image/png";
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8
      && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9) return "image/jpeg";
  if (bytes.length >= 14 && ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))
      && bytes.readUInt16LE(6) > 0 && bytes.readUInt16LE(8) > 0 && bytes[bytes.length - 1] === 0x3b) return "image/gif";
  if (bytes.length >= 20 && bytes.toString("ascii", 0, 4) === "RIFF"
      && bytes.toString("ascii", 8, 12) === "WEBP" && bytes.readUInt32LE(4) + 8 === bytes.length
      && ["VP8 ", "VP8L", "VP8X"].includes(bytes.toString("ascii", 12, 16))) return "image/webp";
  return null;
}
export function assertNativeImageBytes(bytes: Buffer, mediaType: unknown): asserts mediaType is NativeImageMediaType {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_NATIVE_IMAGE_BYTES) {
    throw new NativeImageInputError(`An image requires original nonempty bytes, at most ${MAX_NATIVE_IMAGE_BYTES} bytes; URLs and file IDs are not image bytes.`);
  }
  const detected = nativeImageMediaType(bytes);
  if (detected === null || detected !== mediaType) throw new NativeImageInputError("Image bytes and declared supported media type disagree, or the image header/container is malformed.");
}
/** A picture, or a PDF. An encoder that does not send PDF asks `assertNativeImageBytes` and so refuses one. */
export function assertNativeFileBytes(bytes: Buffer, mediaType: unknown): asserts mediaType is NativeImageMediaType {
  if (mediaType !== PDF_MEDIA_TYPE) return assertNativeImageBytes(bytes, mediaType);
  if (!Buffer.isBuffer(bytes) || !bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) throw new NativeImageInputError("This file is not a PDF.");
  if (bytes.length > MAX_NATIVE_PDF_BYTES) throw new NativeImageInputError(`This PDF is larger than ${MAX_NATIVE_PDF_BYTES / 1024 / 1024} MB.`);
}
export function snapshotNativeImages(images: readonly NativeImageInput[] = []): readonly QueuedNativeImage[] {
  if (!Array.isArray(images) || images.length > MAX_NATIVE_IMAGES) throw new NativeImageInputError(`At most ${MAX_NATIVE_IMAGES} native images may be queued in one input.`);
  let total = 0;
  return Object.freeze(images.map(image => {
    if (!image || typeof image.filename !== "string" || !image.filename || image.filename.length > 255
        || /[\\/\u0000-\u001f\u007f]/.test(image.filename)) throw new NativeImageInputError("An image filename must be a bounded plain filename, not a path or URL.");
    assertNativeFileBytes(image.bytes, image.mediaType);
    if (fileTypeForFilename(image.filename) !== image.mediaType) throw new NativeImageInputError("Image filename, media type and original bytes must agree.");
    total += image.bytes.length;
    if (total > MAX_NATIVE_IMAGE_INPUT_BYTES) throw new NativeImageInputError("Native image input exceeds the aggregate byte limit; no input was queued.");
    const verdict = detonateAttachment(image.filename, image.bytes.toString("latin1"), image.bytes);
    if (!verdict.safe) throw new NativeImageInputError(`This ${image.mediaType === PDF_MEDIA_TYPE ? "PDF" : "picture"} ${verdict.threats.includes("Double extension detected")
      ? "has the ending of another kind of file inside its name, such as .exe or .docm. Give it another name." : "holds a program or the words of a script, so AMC does not send it."}`);
    return Object.freeze({ filename: image.filename, mediaType: image.mediaType, data: image.bytes.toString("base64") });
  }));
}
export function materializeNativeImages(images: readonly QueuedNativeImage[]): readonly NativeImageInput[] {
  if (!Array.isArray(images) || images.length > MAX_NATIVE_IMAGES) throw new NativeImageInputError("Malformed queued native image list.");
  const materialized = images.map(image => {
    if (!image || typeof image.data !== "string" || image.data.length > 4 * Math.ceil(MAX_NATIVE_PDF_BYTES / 3)
        || image.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) {
      throw new NativeImageInputError("Queued image requires bounded canonical base64, not a URL or permissively decoded text.");
    }
    const bytes = Buffer.from(image.data, "base64");
    if (bytes.toString("base64") !== image.data) throw new NativeImageInputError("Queued image base64 is not canonical.");
    return { filename: image.filename, mediaType: image.mediaType, bytes };
  });
  snapshotNativeImages(materialized);
  return materialized;
}
export function encodeNativeImageInput(text: string, images: readonly QueuedNativeImage[]): string {
  if (typeof text !== "string" || images.length === 0) throw new NativeImageInputError("A native image input requires text and at least one image.");
  materializeNativeImages(images);
  const payload = canonicalize({ format: NATIVE_IMAGE_INPUT_FORMAT, text, images });
  if (Buffer.byteLength(payload, "utf8") > 2 * MAX_NATIVE_IMAGE_INPUT_BYTES) throw new NativeImageInputError("Queued image payload exceeds the local input bound.");
  return payload;
}
export function decodeNativeImageInput(payload: Buffer): { readonly text: string; readonly images: readonly QueuedNativeImage[] } {
  if (payload.length > 2 * MAX_NATIVE_IMAGE_INPUT_BYTES) throw new NativeImageInputError("Queued image payload exceeds the local input bound.");
  let parsed: unknown;
  try { parsed = JSON.parse(payload.toString("utf8")); } catch { throw new NativeImageInputError("Queued image payload is not JSON."); }
  const value = parsed as { format?: unknown; text?: unknown; images?: unknown } | null;
  if (!value || value.format !== NATIVE_IMAGE_INPUT_FORMAT || typeof value.text !== "string" || !Array.isArray(value.images)) {
    throw new NativeImageInputError("Queued image payload has an unsupported format.");
  }
  const images = snapshotNativeImages(materializeNativeImages(value.images as QueuedNativeImage[]));
  if (encodeNativeImageInput(value.text, images) !== payload.toString("utf8")) throw new NativeImageInputError("Queued image payload is not the exact canonical input shape.");
  return { text: value.text, images };
}
