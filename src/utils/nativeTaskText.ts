import { z } from "zod";

/** One question of a plan, of a program outside or of a chat that works on alone: each stands in one signed row. */
export const NATIVE_TASK_MAX_TEXT_BYTES = 16_384;
/** One message of a person in a chat, together with the text of its files. */
export const CHAT_MAX_TEXT_BYTES = 262_144;
const controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const lossless = (value: string): boolean => !controls.test(value) && Buffer.from(value, "utf8").toString("utf8") === value;
export const nativeTaskText = z.string().max(NATIVE_TASK_MAX_TEXT_BYTES).refine(value => lossless(value)
  && Buffer.byteLength(value, "utf8") <= NATIVE_TASK_MAX_TEXT_BYTES, "Text must be lossless UTF-8 within the Studio bound.");
/** The same check of the signs. Whoever reads a whole message counts its bytes, so that the refusal can name them. */
export const chatText = z.string().refine(lossless, "Text must be lossless UTF-8.");
