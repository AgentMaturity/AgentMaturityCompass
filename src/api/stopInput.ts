import { z } from "zod";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { highSeveritySecretTypes } from "../release/releaseSecretScan.js";

export const stopReason: z.ZodType<string> = z.string().max(500).refine(value =>
  value.length <= 500 && value.trim().length > 0 && !/\p{Cc}/u.test(value) && highSeveritySecretTypes(value).length === 0 && !secretRegions(value).length);
export const reasonHint = "Give a reason in 1 to 500 characters on one line. Leave out passwords and keys.";
