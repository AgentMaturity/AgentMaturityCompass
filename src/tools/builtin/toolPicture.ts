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
export const picturesIn = (tool: string, content: unknown): readonly ToolPicture[] => (Array.isArray(content) ? content as { type?: unknown; data?: unknown }[] : [])
  .flatMap(({ type, data }) => type === "image" && typeof data === "string" ? [Buffer.from(data, "base64")] : [])
  .filter(bytes => bytes.length <= MAX_NATIVE_IMAGE_BYTES).slice(0, MAX_NATIVE_IMAGES).map((bytes, at) => ({ name: `${tool} ${at + 1}`, bytes }));
