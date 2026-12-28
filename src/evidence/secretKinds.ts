import { secretRegions } from "../shield/redaction/redactSecrets.js";

/**
 * The kinds of secret the BROAD shared detectors find anywhere in the call: the raw argument text and every string value
 * of the parsed arguments (JSON-unescaped). Every argument counts: a file's content is what the approver approves.
 */
export function secretKinds(raw: string, toolName: string): string[] {
  const kinds = new Set<string>();
  const scan = (text: string) => { for (const region of secretRegions(text)) kinds.add(region.type.replaceAll("_", " ")); };
  scan(raw);
  scan(toolName);
  const walk = (value: unknown): void => {
    if (typeof value === "string") scan(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value !== null && typeof value === "object") for (const [key, item] of Object.entries(value)) { scan(key); walk(item); }
  };
  try { walk(JSON.parse(raw === "" ? "{}" : raw)); } catch { /* the raw text was scanned */ }
  return [...kinds].sort();
}
