/**
 * HL-52 (c): `amc eval suite run --html <path>`, one self-contained HTML page of a results file. A CSP that allows only
 * the inline style, no script, no external reference, no link or image; every string from the results is escaped and
 * placed only in text, never in an attribute. Not an evaluator module: it decides no grade (src/eval/evaluatorIdentity.ts).
 */
import { escapeReportHtml as esc } from "../cli/reportRenderers.js";
import type { EvalResults } from "./suiteRunner.js";

const STYLE = "body{font:14px/1.45 system-ui,sans-serif;margin:24px;color:#1b1b1b}table{border-collapse:collapse;margin:8px 0 20px}"
  + "th,td{border:1px solid #ccc;padding:4px 8px;text-align:left;vertical-align:top}.claim{color:#555}.fail,.error{color:#a40000}.pass{color:#0a6b2d}";

const row = (cells: readonly unknown[], tag = "td"): string => `<tr>${cells.map((cell) => `<${tag}>${esc(String(cell))}</${tag}>`).join("")}</tr>`;

/** The page for `results`, with the claim line the command prints. */
export function renderResultsHtml(results: EvalResults, claimLine: string): string {
  const model = results.provider.model === null ? results.provider.providerId : `${results.provider.providerId}/${results.provider.model}`;
  const s = results.summary;
  const tasks = results.tasks.map((task) => {
    const checks = task.attempts.flatMap((attempt) => attempt.criteria.flatMap((criterion) =>
      criterion.checks.map((check) => row([attempt.attempt, attempt.verdict, criterion.id, check.type, check.status, check.reason, check.detail]))));
    return `<h2>${esc(task.taskId)}</h2>\n<p>${esc(`${task.score.passes} of ${task.score.attempts - task.score.errors} graded attempt(s) passed; ${task.score.errors} error(s)`)}</p>\n`
      + `<table><thead>${row(["Attempt", "Verdict", "Criterion", "Check", "Status", "Reason", "Detail"], "th")}</thead><tbody>${checks.join("")}</tbody></table>`;
  });
  return [
    "<!doctype html>",
    `<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
    `<title>${esc(`Eval suite ${results.suiteId} run ${results.runId}`)}</title><style>${STYLE}</style></head><body>`,
    `<h1>${esc(`Eval suite ${results.suiteId}`)}</h1>`,
    `<p class="claim">${esc(claimLine)}</p>`,
    `<table><tbody>${row(["Run", results.runId])}${row(["Provider", model])}${row(["Attempts per task", results.attemptsPerTask])}`
      + `${row(["Attempts", s.attempts])}${row(["Passes", s.passes])}${row(["Errors (neither pass nor fail)", s.errors])}</tbody></table>`,
    ...tasks,
    "</body></html>",
    ""
  ].join("\n");
}
