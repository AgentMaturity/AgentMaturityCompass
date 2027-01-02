import { MAX_NATIVE_IMAGE_BYTES, MAX_NATIVE_IMAGES, nativeImageMediaType } from "../../attachments/nativeImageInput.js";
import type { ToolPicture } from "../toolTypes.js";

/** For the result of a tool: the picture when an AI can get it, and the sentence for the AI. */
export function pictureOf(name: string, bytes: number, read: () => Buffer): { readonly pictures?: readonly ToolPicture[]; readonly note: string } {
  const most = MAX_NATIVE_IMAGE_BYTES / 1024 / 1024;
  if (bytes > MAX_NATIVE_IMAGE_BYTES) return { note: `\n[amc: this picture is too large. AMC gives an AI pictures of up to ${most} MB.]` };
  const content = read();
  return nativeImageMediaType(content) === null ? { note: "" } : { pictures: [{ name, bytes: content }], note: "\n[amc: an AI that can look at pictures gets this one right after this result]" };
}

/** The pictures among what a tool program gave back. */
export function picturesIn(tool: string, content: unknown): readonly ToolPicture[] {
  const pictures: ToolPicture[] = [];
  if (!Array.isArray(content)) return pictures;
  for (const item of content as unknown[]) {
    if (!item || typeof item !== "object" || !("type" in item) || item.type !== "image" || !("data" in item) || typeof item.data !== "string") continue;
    if (item.data.length > 4 * Math.ceil(MAX_NATIVE_IMAGE_BYTES / 3)) continue;
    const bytes = Buffer.from(item.data, "base64");
    if (bytes.length <= MAX_NATIVE_IMAGE_BYTES && nativeImageMediaType(bytes) !== null) pictures.push({ name: `${tool} ${pictures.length + 1}`, bytes });
    if (pictures.length === MAX_NATIVE_IMAGES) break;
  }
  return pictures;
}
