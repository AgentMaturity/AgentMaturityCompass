import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { sentences } from "../src/evidence/recordWords.js";

test("the number of literal audit names without words can only fall", () => {
  const missing = new Set<string>();
  for (const path of readdirSync("src", { recursive: true, encoding: "utf8" })) {
    if (!path.endsWith(".ts") && !path.endsWith(".js")) continue;
    const source = readFileSync(join("src", path), "utf8");
    for (const match of source.matchAll(/\bauditType\s*:\s*(["'`])([^"'`\n]+)\1/g)) {
      const type = match[2]!;
      if (!type.includes("${") && !Object.hasOwn(sentences, type)) missing.add(type);
    }
  }
  expect(missing.size, [...missing].sort().join(", ")).toBeLessThanOrEqual(0);
});
