/**
 * Strict JSON: valid UTF-8, no `__proto__` key and no repeated key in any object (JSON.parse keeps the last of two
 * equal keys, another parser may keep the first). Throws with the reason.
 */
export function parseJson(bytes: Uint8Array, maxDepth = Infinity): unknown {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("not valid UTF-8");
  }
  let value: unknown;
  try {
    value = JSON.parse(text, (key, item: unknown) => {
      if (key === "__proto__") throw new Error("a __proto__ key is refused");
      if (typeof item === "number" && !Number.isFinite(item)) throw new Error("a number is outside the supported range");
      return item;
    }) as unknown;
  } catch (error) {
    throw new Error(`not valid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  assertNoDuplicateKeys(text, maxDepth);
  return value;
}

function assertNoDuplicateKeys(text: string, maxDepth: number): void {
  const open: Array<Set<string> | null> = [];
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (open.length > maxDepth) throw new Error("JSON nesting limit exceeded");
    if (char === "{") open.push(new Set());
    else if (char === "[") open.push(null);
    else if (char === "}" || char === "]") open.pop();
    else if (char === '"') {
      let end = at + 1;
      while (text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      let next = end + 1;
      while (text[next] === " " || text[next] === "\t" || text[next] === "\n" || text[next] === "\r") next += 1;
      const keys = open[open.length - 1];
      if (text[next] === ":" && keys) {
        const key = JSON.parse(text.slice(at, end + 1)) as string;
        if (keys.has(key)) throw new Error(`repeated key ${JSON.stringify(key)}`);
        keys.add(key);
      }
      at = end;
    }
  }
}
