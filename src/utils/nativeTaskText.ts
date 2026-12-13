import { z } from "zod";

export const NATIVE_TASK_MAX_TEXT_BYTES = 16_384;
const controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
export const nativeTaskText = z.string().max(NATIVE_TASK_MAX_TEXT_BYTES).refine(value => !controls.test(value)
  && Buffer.from(value, "utf8").toString("utf8") === value
  && Buffer.byteLength(value, "utf8") <= NATIVE_TASK_MAX_TEXT_BYTES, "Text must be lossless UTF-8 within the Studio bound.");
