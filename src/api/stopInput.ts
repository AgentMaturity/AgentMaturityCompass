import { z } from "zod";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { highSeveritySecretTypes } from "../release/releaseSecretScan.js";
import { HIDDEN_APPROVAL_CHARACTERS } from "../utils/terminalEscape.js";

/** Controls, line breaks, broken characters and marks that turn the direction of the text: the message on the page would not read as written. */
const MISLEADING = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u;

export const stopReason: z.ZodType<string> = z.string().max(500).refine(value =>
  value.length <= 500 && value.replace(HIDDEN_APPROVAL_CHARACTERS, "").length > 0 && !MISLEADING.test(value) && highSeveritySecretTypes(value).length === 0 && !secretRegions(value).length);
export const reasonHint = "Give a reason in 1 to 500 characters on one line. Leave out passwords and keys.";
