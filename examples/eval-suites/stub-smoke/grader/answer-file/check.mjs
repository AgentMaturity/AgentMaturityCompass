// The task's own test: the agent must have written answer.txt containing 42. It runs in a fresh grading folder holding
// the declared outputs and then this grader-only folder, under AMC's OS sandbox (or is refused when none is available).
// It is never copied into the attempt directory, so the agent cannot read it.
import { readFileSync } from "node:fs";
const answer = readFileSync(new URL("./answer.txt", import.meta.url), "utf8").trim();
if (answer !== "42") { console.error(`expected 42, got ${JSON.stringify(answer)}`); process.exit(1); }
console.log("ok");
