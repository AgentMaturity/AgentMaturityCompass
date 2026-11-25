/** Reading untyped provider JSON: the shared narrowing the native streaming adapters use on every wire frame. */

export function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function integer(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}
