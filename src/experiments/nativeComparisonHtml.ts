import type { compareDecisionPackets } from "./nativeDecisionComparison.js";

const escape = (value: string | number) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      }[c]!)
  );
const display = (value: string | number | null | undefined) =>
  value == null ? "Unavailable" : escape(value);

export function nativeComparisonHtml(
  result: ReturnType<typeof compareDecisionPackets>
) {
  const rows = result.arms
    .map((arm) => {
      const t = arm.durationMs,
        v = arm.valuePoints,
        c = arm.costUsd;
      const attempts = arm.attempts
        .map(({ attempt, record }) => {
          if (!record)
            return (
              "<li>Attempt " +
              attempt +
              " · Missing packet · " +
              result.caseIds.length +
              " planned cases</li>"
            );
          const proof = (value: (typeof record.cases)[number]["candidate"]) =>
            "<details><summary>" +
            value.eventIds.length +
            " events, " +
            value.nativeSessionIds.length +
            " native sessions</summary><code>" +
            [...value.eventIds, ...value.nativeSessionIds]
              .map(escape)
              .join(" ") +
            "</code></details>";
          const cells = record.cases
            .map(
              (row) =>
                "<tr><th>" +
                escape(row.caseId) +
                "</th>" +
                [row.baseline, row.candidate]
                  .map(
                    (s) =>
                      "<td>" +
                      display(s.status) +
                      "<br>" +
                      display(s.execution) +
                      "<br>" +
                      display(s.reason ?? "") +
                      "<br>Value points " +
                      display(s.valuePoints) +
                      "<br>Duration ms " +
                      display(s.durationMs) +
                      "<br>Reported USD " +
                      display(s.reportedUsd) +
                      "<br>Estimated subtotal USD " +
                      display(s.estimatedSubtotalUsd) +
                      proof(s) +
                      "</td>"
                  )
                  .join("") +
                "</tr>"
            )
            .join("");
          return (
            "<li><details><summary>Attempt " +
            attempt +
            " · " +
            escape(record.gate.status) +
            " · " +
            record.gate.pairedCases +
            " gate pairs</summary><p>Decision " +
            escape(record.gate.decision) +
            "</p>" +
            (record.gate.reasons.length
              ? "<ul>" +
                record.gate.reasons
                  .map((reason) => "<li>" + escape(reason) + "</li>")
                  .join("") +
                "</ul>"
              : "") +
            "<p>Run " +
            escape(record.runId) +
            " · Packet <code>" +
            escape(record.packetSha256) +
            "</code> · Report <code>" +
            escape(record.reportSha256) +
            "</code></p><table><thead><tr><th>Held-out case</th><th>Baseline</th><th>Candidate</th></tr></thead><tbody>" +
            cells +
            "</tbody></table></details></li>"
          );
        })
        .join("");
      return (
        "<section><h2>Candidate <code>" +
        escape(arm.candidateConfigDigest) +
        "</code></h2><p>" +
        arm.verifiedAttempts +
        " of " +
        arm.expectedAttempts +
        " expected attempts supplied. " +
        arm.passed +
        " passed, " +
        arm.failed +
        " failed, " +
        arm.unavailable +
        " unavailable of " +
        arm.expectedCaseAttempts +
        " planned case attempts.</p>" +
        "<dl><dt>Candidate duration across all recorded executions (ms)</dt><dd>P50 " +
        display(t.p50) +
        ", P95 " +
        display(t.p95) +
        ", measured " +
        t.measured +
        ", unknown " +
        t.unknown +
        "</dd>" +
        "<dt>Candidate spend (USD)</dt><dd>Reported subtotal " +
        display(c.reportedSubtotal) +
        " over " +
        c.reportedCases +
        " case attempts, " +
        c.unknownCases +
        " unknown. Estimated subtotal " +
        display(c.estimatedSubtotal) +
        " over " +
        c.estimatedCases +
        " case attempts.</dd>" +
        "<dt>Mean paired difference (value points)</dt><dd>" +
        display(v.difference) +
        " · 95% case-bootstrap interval " +
        (v.interval.interval
          ? v.interval.interval.map(display).join(" to ")
          : "Unavailable") +
        " · " +
        v.completeCaseAttempts +
        " paired scores over " +
        v.pairedCases +
        " distinct cases</dd>" +
        "<dt>Conflicting candidate labels across repetitions</dt><dd>" +
        (arm.disagreeingCaseIds.length
          ? arm.disagreeingCaseIds.map(escape).join(", ")
          : "None observed") +
        "</dd><dt>Pairing</dt><dd>" +
        arm.determinatePairs +
        " determinate pairs and " +
        arm.unpaired +
        " unpaired case attempts. The exported gates counted " +
        arm.gatePaired +
        " pairs.</dd></dl><ol>" +
        attempts +
        "</ol></section>"
      );
    })
    .join("");
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;"><title>Native experiment comparison</title><style>body{font:1rem/1.55 system-ui;max-width:76rem;margin:2rem auto;padding:0 1rem}code{overflow-wrap:anywhere}table{border-collapse:collapse;width:100%}th,td{border:1px solid;padding:.5rem;text-align:left;vertical-align:top}dt,summary{font-weight:600}section{border-top:1px solid;margin-top:2rem}details{margin:.4rem 0}</style><main><h1>Native experiment comparison</h1><p>Held-out partition <code>' +
    escape(result.partitionDigest) +
    "</code>. Baseline <code>" +
    escape(result.baselineConfigDigest) +
    "</code>. Manifest <code>" +
    escape(result.manifestSha256) +
    "</code>. Casebook <code>" +
    escape(result.casebookSha256) +
    "</code>.</p><p>" +
    escape(result.intervalMethod) +
    ". Duration percentiles use nearest rank. Independent judge agreement and raw model response text are unavailable in historical gate packets. Release decisions remain those recorded by the individual gates.</p>" +
    rows +
    "</main></html>"
  );
}
