import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const fixture = new URL("../harness-comparison/support-trace/", import.meta.url);
const tasks = ["connect", "diagnose", "review", "compare", "reverify", "accessible"];
const dispositions = ["completed", "blocked", "withdrawn", "unavailable"];
const digest = /^[0-9a-f]{64}$/;
const shortText = value => typeof value === "string" && value.trim().length > 0 && value.length <= 160;

export function makeAssignments(seed, buildA, buildB) {
  if (![seed, buildA, buildB].every(shortText) || buildA.trim() === buildB.trim()) {
    throw new Error("Supply a recorded seed and two distinct build or deployment identifiers.");
  }
  const slots = Array.from({ length: 6 }, (_, i) => "P0" + (i + 1));
  slots.sort((a, b) => hash(JSON.stringify([seed, a])).localeCompare(hash(JSON.stringify([seed, b]))));
  const trials = [];
  for (const [i, participant] of slots.entries()) {
    for (const [j, task] of tasks.entries()) {
      const order = (i + j) % 2 === 0 ? ["A", "B"] : ["B", "A"];
      for (const [n, condition] of order.entries()) {
        trials.push({ participant, task, condition, sequence: j * 2 + n + 1 });
      }
    }
  }
  return { schema: "amc.operator-pilot/v1", seed, builds: { A: buildA, B: buildB }, fixtureSha256: hash(readFileSync(new URL("trace.json", fixture))),
    answerKeySha256: hash(readFileSync(new URL("expected.json", fixture))), trials };
}

function readBounded(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.size > limit) throw new Error("Invalid or oversized pilot input file.");
    const bytes = Buffer.alloc(file.size);
    let offset = 0;
    while (offset < bytes.length) {
      const size = readSync(fd, bytes, offset, bytes.length - offset);
      if (size === 0) throw new Error("Pilot file changed while reading.");
      offset += size;
    }
    if (readSync(fd, Buffer.alloc(1)) !== 0) throw new Error("Pilot file changed while reading.");
    return bytes;
  } finally { closeSync(fd); }
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return values.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function summarizeAssignments(plan, observations, evidenceDirectory) {
  const original = makeAssignments(plan.seed, plan.builds?.A, plan.builds?.B);
  if (JSON.stringify(plan) !== JSON.stringify(original)) throw new Error("Assignment sheet or fixture changed.");
  if (!Array.isArray(observations) || observations.length > plan.trials.length) throw new Error("Invalid observation count.");
  const key = row => JSON.stringify([row.participant, row.task, row.condition]);
  const assignments = new Set(plan.trials.map(key));
  const rows = new Map();
  for (const row of observations) {
    if (!row || !assignments.has(key(row)) || rows.has(key(row)) || !dispositions.includes(row.status)) {
      throw new Error("Unknown, duplicate or invalid observation.");
    }
    if (!Number.isSafeInteger(row.interventions) || row.interventions < 0
        || (row.elapsedMs !== null && (!Number.isSafeInteger(row.elapsedMs) || row.elapsedMs < 0))
        || (row.status === "completed" ? typeof row.correct !== "boolean" || row.elapsedMs === null : row.correct !== null)
        || typeof row.evidenceSha256 !== "string" || !digest.test(row.evidenceSha256)) {
      throw new Error("Invalid observation fields.");
    }
    if (hash(readBounded(join(evidenceDirectory, row.evidenceSha256), 1024 * 1024)) !== row.evidenceSha256) {
      throw new Error("Observer evidence has changed.");
    }
    rows.set(key(row), row);
  }
  return {
    schema: "amc.operator-pilot-summary/v1", builds: plan.builds, fixtureSha256: plan.fixtureSha256,
    assignmentSha256: hash(JSON.stringify(plan)), observationsSha256: hash(JSON.stringify(plan.trials.map(t => rows.get(key(t)) ?? null))),
    assigned: plan.trials.length, observed: rows.size, unobserved: plan.trials.length - rows.size,
    tasks: tasks.map(task => {
      const conditions = ["A", "B"].map(condition => {
        const cohort = [...rows.values()].filter(r => r.task === task && r.condition === condition);
        const outcomes = Object.fromEntries(dispositions.map(status => [status, cohort.filter(r => r.status === status).length]));
        return { condition, assigned: 6, observed: cohort.length, unobserved: 6 - cohort.length, ...outcomes,
          correct: cohort.filter(r => r.correct === true).length, incorrect: cohort.filter(r => r.correct === false).length,
          interventions: cohort.reduce((n, r) => n + r.interventions, 0) };
      });
      const pairedDifferences = [];
      for (const a of rows.values()) {
        if (a.task !== task || a.condition !== "A" || a.correct !== true) continue;
        const b = rows.get(key({ ...a, condition: "B" }));
        if (b?.correct === true) pairedDifferences.push(b.elapsedMs - a.elapsedMs);
      }
      return { task, conditions, correctPairs: pairedDifferences.length, medianBMinusAMs: median(pairedDifferences) };
    }),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, a, b, c, trustedSheetHash, trustedObservationsHash, ...rest] = process.argv.slice(2);
  try {
    if (!a || !b || !c || rest.length || !["assign", "report"].includes(command)
        || (command === "assign" ? trustedSheetHash !== undefined : ![trustedSheetHash, trustedObservationsHash].every(v => digest.test(v ?? "")))) {
      throw new Error("Usage: pilot.mjs assign SEED BUILD_A BUILD_B | report ASSIGNMENTS.json OBSERVATIONS.json EVIDENCE_DIR SHEET_SHA256 OBSERVATIONS_SHA256");
    }
    let result;
    if (command === "assign") result = makeAssignments(a, b, c);
    else {
      const sheet = readBounded(a, 65536);
      if (hash(sheet) !== trustedSheetHash) throw new Error("Assignment sheet differs from the facilitator’s recorded digest.");
      const observations = readBounded(b, 262144);
      if (hash(observations) !== trustedObservationsHash) throw new Error("Observations differ from the observer’s recorded digest.");
      result = { ...summarizeAssignments(JSON.parse(sheet), JSON.parse(observations), c), sheetSha256: trustedSheetHash, captureSha256: trustedObservationsHash };
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
