import { test, expect } from "vitest";
import { deterministicSeed } from "../../src/experiments/stats.js";
import { canonicalize, parseCanonicalJson } from "../../src/utils/json.js";

test("deep key permutations encode identically, array permutations and noncanonical bytes do not", () => {
  for (let i = 0; i < 100; i++) {
    const n = deterministicSeed(["json", i]);
    const left = { z: [{ b: n, a: "α" }, null], a: [0, n, -1] };
    const right = { a: [0, n, -1], z: [{ a: "α", b: n }, null] };
    expect(canonicalize(left)).toBe(canonicalize(right));
    expect(parseCanonicalJson(Buffer.from(canonicalize(left)))).toEqual(right);
    expect(() => parseCanonicalJson(Buffer.from(" " + canonicalize(left)))).toThrow();
    expect(canonicalize({ ...right, a: right.a.reverse() })).not.toBe(canonicalize(left));
  }
});
