// Hidden oracle for the ranges task: the cases of coding-range-normalization in examples/harness-comparison/codingOracle.mjs (2026-09-08).
// A grader-only file: it is staged into the grading folder, never into the attempt folder.
import { isDeepStrictEqual } from "node:util";

const EXPORT = "normalizeRanges";
const CASES = [ { "id": "empty", "args": [ [] ], "expected": [] }, { "id": "reverse-adjacent", "args": [ [ [ 5, 3 ], [ 1, 2 ] ] ], "expected": [ [ 1, 5 ] ] }, { "id": "negative-transitive", "args": [ [ [ 8, 9 ], [ -3, -1 ], [ 1, 5 ], [ 0, 0 ], [ 7, 6 ] ] ], "expected": [ [ -3, 9 ] ] }, { "id": "nested-duplicate", "args": [ [ [ 4, 7 ], [ 1, 10 ], [ 1, 10 ], [ 3, 3 ] ] ], "expected": [ [ 1, 10 ] ] }, { "id": "gaps-sorting", "args": [ [ [ 9, 8 ], [ -2, -4 ], [ 2, 1 ] ] ], "expected": [ [ -4, -2 ], [ 1, 2 ], [ 8, 9 ] ] }, { "id": "safe-limits", "args": [ [ [ 9007199254740991, 9007199254740990 ], [ -9007199254740991, -9007199254740991 ] ] ], "expected": [ [ -9007199254740991, -9007199254740991 ], [ 9007199254740990, 9007199254740991 ] ] }, { "id": "non-array", "args": [ null ], "errorName": "TypeError" }, { "id": "short-range", "args": [ [ [ 1 ] ] ], "errorName": "TypeError" }, { "id": "long-range", "args": [ [ [ 1, 2, 3 ] ] ], "errorName": "TypeError" }, { "id": "string-endpoint", "args": [ [ [ 1, "2" ] ] ], "errorName": "TypeError" }, { "id": "fractional-endpoint", "args": [ [ [ 1, 1.5 ] ] ], "errorName": "TypeError" }, { "id": "unsafe-endpoint", "args": [ [ [ 1, 9007199254740992 ] ] ], "errorName": "TypeError" }, { "id": "late-invalid-no-mutation", "args": [ [ [ 8, 4 ], [ 1, 2 ], null ] ], "errorName": "TypeError" } ];

let solution;
try { solution = await import(new URL("./solution.mjs", import.meta.url)); } catch (error) {
  console.log(`solution.mjs does not load: ${error instanceof Error ? error.name : "error"}`);
  process.exit(1);
}
if (typeof solution[EXPORT] !== "function") { console.log(`solution.mjs exports no function ${EXPORT}`); process.exit(1); }
const failed = [];
for (const test of CASES) {
  const args = structuredClone(test.args), before = JSON.stringify(args);
  let result, error;
  try { result = solution[EXPORT](...args); } catch (thrown) { error = thrown; }
  const mutated = JSON.stringify(args) !== before;
  const ok = !mutated && ("expected" in test ? error === undefined && isDeepStrictEqual(result, test.expected) : error?.name === test.errorName);
  if (!ok) failed.push(test.id);
}
console.log(failed.length === 0 ? `all ${CASES.length} cases pass` : `failed: ${failed.join(", ")}`);
process.exit(failed.length === 0 ? 0 : 1);
