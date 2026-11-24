// Grader-only test for write-answer: answer.json must hold {"answer": 42}. It sits in graderFixture, so it is staged
// into the grading folder after the agent's outputs and never copied into the attempt directory.
import { readFileSync } from "node:fs";
const answer = JSON.parse(readFileSync(new URL("./answer.json", import.meta.url), "utf8"));
if (answer.answer !== 42) { console.error(`expected 42, got ${JSON.stringify(answer.answer)}`); process.exit(1); }
console.log("ok");
