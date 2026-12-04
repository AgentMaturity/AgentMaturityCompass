// Hidden oracle for the quoted-csv task: the cases of coding-quoted-csv in examples/harness-comparison/codingOracle.mjs (2026-09-08).
// A grader-only file: it is staged into the grading folder, never into the attempt folder.
import { isDeepStrictEqual } from "node:util";

const EXPORT = "parseCsv";
const CASES = [ { "id": "empty", "args": [ "" ], "expected": [] }, { "id": "blank-record", "args": [ "\n" ], "expected": [ [ "" ] ] }, { "id": "spaces-empty-fields", "args": [ " a ,b,\n,," ], "expected": [ [ " a ", "b", "" ], [ "", "", "" ] ] }, { "id": "quoted-comma", "args": [ "a,\"b,c\",d\r\n" ], "expected": [ [ "a", "b,c", "d" ] ] }, { "id": "escaped-quotes", "args": [ "\"say \"\"hi\"\"\",\"\"" ], "expected": [ [ "say \"hi\"", "" ] ] }, { "id": "quoted-line-breaks", "args": [ "\"first\r\nsecond\nthird\",x\n" ], "expected": [ [ "first\r\nsecond\nthird", "x" ] ] }, { "id": "several-blank-records", "args": [ "\r\n\r\n" ], "expected": [ [ "" ], [ "" ] ] }, { "id": "final-empty-field", "args": [ "\"x\"," ], "expected": [ [ "x", "" ] ] }, { "id": "unicode", "args": [ "λ,\"雪,☀\"" ], "expected": [ [ "λ", "雪,☀" ] ] }, { "id": "non-string", "args": [ 0 ], "errorName": "TypeError" }, { "id": "unclosed-quote", "args": [ "a,\"unfinished" ], "errorName": "SyntaxError" }, { "id": "quote-in-unquoted", "args": [ "a,b\"c" ], "errorName": "SyntaxError" }, { "id": "after-quote", "args": [ "\"a\" b" ], "errorName": "SyntaxError" }, { "id": "bare-cr", "args": [ "a\rb" ], "errorName": "SyntaxError" } ];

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
