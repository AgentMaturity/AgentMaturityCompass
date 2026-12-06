// Hidden oracle for the dependency-order task: the cases of coding-stable-dependencies in examples/harness-comparison/codingOracle.mjs (2026-09-08).
// A grader-only file: it is staged into the grading folder, never into the attempt folder.
import { isDeepStrictEqual } from "node:util";

const EXPORT = "orderDependencies";
const CASES = [ { "id": "empty", "args": [ [] ], "expected": [] }, { "id": "input-order", "args": [ [ { "id": "z", "dependsOn": [] }, { "id": "a", "dependsOn": [] } ] ], "expected": [ "z", "a" ] }, { "id": "newly-ready-precedes-queued", "args": [ [ { "id": "first", "dependsOn": [ "unlock" ] }, { "id": "unlock", "dependsOn": [] }, { "id": "waiting", "dependsOn": [] } ] ], "expected": [ "unlock", "first", "waiting" ] }, { "id": "diamond", "args": [ [ { "id": "end", "dependsOn": [ "left", "right" ] }, { "id": "right", "dependsOn": [ "root" ] }, { "id": "left", "dependsOn": [ "root" ] }, { "id": "root", "dependsOn": [] } ] ], "expected": [ "root", "right", "left", "end" ] }, { "id": "duplicate-dependency", "args": [ [ { "id": "b", "dependsOn": [ "a", "a" ] }, { "id": "a", "dependsOn": [], "note": "ignored" } ] ], "expected": [ "a", "b" ] }, { "id": "map-key-names", "args": [ [ { "id": "__proto__", "dependsOn": [ "constructor" ] }, { "id": "constructor", "dependsOn": [] } ] ], "expected": [ "constructor", "__proto__" ] }, { "id": "cycle", "args": [ [ { "id": "a", "dependsOn": [ "b" ] }, { "id": "b", "dependsOn": [ "a" ] } ] ], "errorName": "RangeError" }, { "id": "self-cycle", "args": [ [ { "id": "a", "dependsOn": [ "a" ] } ] ], "errorName": "RangeError" }, { "id": "non-array", "args": [ {} ], "errorName": "TypeError" }, { "id": "null-record", "args": [ [ null ] ], "errorName": "TypeError" }, { "id": "duplicate-id", "args": [ [ { "id": "a", "dependsOn": [] }, { "id": "a", "dependsOn": [] } ] ], "errorName": "TypeError" }, { "id": "unknown-dependency", "args": [ [ { "id": "a", "dependsOn": [ "missing" ] } ] ], "errorName": "TypeError" }, { "id": "empty-id", "args": [ [ { "id": "", "dependsOn": [] } ] ], "errorName": "TypeError" }, { "id": "invalid-dependency", "args": [ [ { "id": "a", "dependsOn": [ 1 ] } ] ], "errorName": "TypeError" }, { "id": "missing-dependencies", "args": [ [ { "id": "a" } ] ], "errorName": "TypeError" }, { "id": "late-invalid-no-mutation", "args": [ [ { "id": "z", "dependsOn": [ "a" ] }, { "id": "a", "dependsOn": [] }, { "id": "bad", "dependsOn": null } ] ], "errorName": "TypeError" } ];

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
