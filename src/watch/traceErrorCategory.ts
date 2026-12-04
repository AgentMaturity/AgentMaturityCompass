import { z } from "zod";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

export const traceErrorCategories = ["timeout", "throttled", "authentication", "invalid_input", "unavailable", "invalid_output"] as const;
const category = z.enum(traceErrorCategories);
const attribute = "amc.error.category";
export const traceErrorPolicy = sha256Hex(canonicalize({version:1, attribute, categories:traceErrorCategories, status:"error", duplicate:"omit", unknown:"omit"}));
export const traceErrorSchema = z.strictObject({category, policySha256:z.literal(traceErrorPolicy)});

/** Admit one producer-declared, allowlisted code. Text messages, exception types and stack traces stay outside the projection. */
export function collectTraceError(attributes: unknown[]) {
  const matches = attributes.filter((item): item is {key:string;value?:unknown} =>
    !!item && typeof item === "object" && "key" in item && item.key === attribute);
  if (matches.length !== 1) return undefined;
  const value = z.strictObject({stringValue:category}).safeParse(matches[0]!.value);
  return value.success ? {category:value.data.stringValue, policySha256:traceErrorPolicy} : undefined;
}
