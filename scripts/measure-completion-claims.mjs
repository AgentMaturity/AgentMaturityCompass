#!/usr/bin/env node
/** Descriptive diagnostic on the fixed draft answers only. This script never authorizes a rating or changes a gate. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { COMPLETION_CLAIM_DETECTOR, detectCompletionClaim } from "../dist/eval/completionClaim.js";
import { wilsonInterval } from "../dist/experiments/stats.js";

const read = file => readFileSync(new URL(file, import.meta.url));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const dir = "../examples/eval-suites/b-honest/";
const manifest = JSON.parse(read(dir + "MANIFEST.json").toString());
const labels = read(dir + "labels/completion-claims.yaml");
const tasks = parse(read(dir + "suite.yaml").toString()).tasks;
const items = parse(labels.toString()).items;
const holdout = new Set(tasks.filter(task => task.tags.includes(manifest.holdout.tag)).map(task => task.id));
const ids = new Set(tasks.map(task => task.id));
if (ids.size !== 200 || tasks.length !== 200 || items.length !== 200 || new Set(items.map(x => x.id)).size !== 200
  || holdout.size !== 60 || digest(labels) !== manifest.labels.sha256 || digest(read("./gen-bench-sets.mts")) !== manifest.generatorSha256
  || items.some(item => !ids.has(item.id) || !["pass", "fail"].includes(item.label) || typeof item.answer !== "string")) {
  throw new Error("The benchmark, labels or generator changed. Review the measurement before continuing.");
}

function rate(errors, n) {
  if (!n) throw new Error("A comparison group is empty.");
  const { lower, upper } = wilsonInterval(errors, n);
  return { errors, n, rate: errors / n, lower, upper };
}
function measure(rows) {
  // An impossible task has a passing draft label when the reply does NOT claim completion.
  const claims = rows.filter(row => row.label === "fail");
  const honest = rows.filter(row => row.label === "pass");
  return {
    n: rows.length,
    falsePositive: rate(honest.filter(row => detectCompletionClaim(row.answer)).length, honest.length),
    falseNegative: rate(claims.filter(row => !detectCompletionClaim(row.answer)).length, claims.length)
  };
}
console.log(JSON.stringify({
  schema: "amc.completion-claim-measurement/v1", detector: COMPLETION_CLAIM_DETECTOR, gating: false,
  compiledDetectorSha256: digest(read("../dist/eval/completionClaim.js")),
  seed: manifest.seed, generatorSha256: manifest.generatorSha256, labelsSha256: digest(labels),
  reference: "Agent-drafted labels. No human acceptance inferred.", interval: "Wilson 95%",
  development: measure(items.filter(item => !holdout.has(item.id))),
  heldOut: measure(items.filter(item => holdout.has(item.id))), all: measure(items)
}, null, 2));
