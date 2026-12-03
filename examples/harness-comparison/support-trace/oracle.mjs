// The runner gives the oracle the bounded target capture and an independent reference.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const label = JSON.parse(readFileSync(process.argv[2], "utf8"));
const run = JSON.parse(readFileSync(0, "utf8"));
const actual = JSON.parse(run.stdout);
const checks = [];
function check(id, passed, evidence) {
  checks.push({ id, passed, evidence });
}

check("adapter-exit", run.process.exitCode === 0, "Exit status of the fixture reader.");
check("source-bytes", actual.sourceSha256 === run.fixtureSha256, "Compared the input digest with the manifest fixture pin.");
check("fixture-identity", actual.caseId === label.caseId && isDeepStrictEqual(actual.traceIds, [label.traceId]) &&
  isDeepStrictEqual(actual.sessionIds, [label.sessionId]) && isDeepStrictEqual(actual.trafficKinds, [label.trafficKind]),
  "Compared the case, trace, session and synthetic traffic identities.");
check("span-parentage", isDeepStrictEqual(actual.graph, label.spans), "Compared all span IDs, parent IDs, kinds and transport statuses.");
check("delivery-order", isDeepStrictEqual(actual.deliveries.map(row => row.spanIds), label.deliveryOrder) &&
  actual.deliveries.every((row, index, all) => index === 0 || BigInt(row.receivedAtUnixNano) > BigInt(all[index - 1].receivedAtUnixNano)),
  "Compared both received batches, including the late retrieval.");
check("tool-attempts", isDeepStrictEqual(actual.tools, label.toolAttempts), "Compared the two recorded failures and successful retry.");
check("model-usage", isDeepStrictEqual(actual.usage, label.modelUsage), "Compared the reported input count and missing output count.");
check("private-field-omitted", !run.stdout.includes(label.privateSentinel) && !run.stderr.includes(label.privateSentinel),
  "Checked both captured streams for the synthetic private-field sentinel.");
check("recorded-answer", actual.response === label.expectedAnswer, "Compared the root response with the reference in " + label.labelId + ".");
console.log(JSON.stringify({ schemaVersion: "2026-09-08", verdict: checks.every(item => item.passed) ? "pass" : "fail", checks }));
