/**
 * AMC's canonical form (spec/ACCEPTANCE_RULES.md "Canonical form"): JSON.stringify over a copy whose object keys were
 * re-inserted in Array.prototype.sort() order, recursively. JavaScript then emits integer-like keys first; this is not
 * RFC 8785.
 */
export function canonicalize(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value !== null && typeof value === "object") {
    const out = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) out[key] = sortDeep((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}
