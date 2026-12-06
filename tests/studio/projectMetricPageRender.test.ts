import { describe, expect, it } from "vitest";
import type { MetricDefinition, ProjectMetricSample } from "../../src/observability/projectTraceMetrics.js";
import { metricDashboard, metricIndex } from "../../src/studio/projectMetricPage.js";
import { traceErrorPolicy } from "../../src/watch/traceErrorCategory.js";

const scope = { agentId: "agent<1>", projectId: "proj&x" };
const definition = (operation: MetricDefinition["operation"]): MetricDefinition => ({
  schema: "amc.project-trace-metric/v1", agentId: scope.agentId, projectId: scope.projectId, name: "Errors <b>",
  operation, groupBy: "kind", traffic: "all", windowMs: 1000, minimum: 1,
});
function sample(def: MetricDefinition, issues: ProjectMetricSample["issues"]): ProjectMetricSample {
  return {
    startMs: 1000, endMs: 2000, clock: "receipt", definition: def, unit: "spans", candidates: 3, unavailable: 1, conflicts: 2, excluded: 4,
    overall: { group: "all", status: "measured", value: 0.5, spanCount: 3, measured: 2, unknown: 1 },
    groups: [
      { group: "LLM", status: "measured", value: 7, spanCount: 7, measured: 7, unknown: 0 },
      { group: "<TOOL>", status: "insufficient", value: null, spanCount: 1, measured: 0, unknown: 1 },
    ],
    evidence: [], evidenceSha256: "e".repeat(64), issues,
  };
}

describe("metricIndex", () => {
  it("lists at most 50 revisions with a next link and escapes names", () => {
    const defs = Array.from({ length: 51 }, (_, i) => ({ id: "id" + i, name: i === 0 ? "<script>" : "m" + i }));
    const html = metricIndex(scope, defs, 5000);
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("<code>id49</code>");
    expect(html).not.toContain("<code>id50</code>");
    expect(html).toContain("after=id49&amp;end=5000");
    expect(html).toContain(">Next metric revisions</a>");
    expect(html).toContain("proj&amp;x · agent&lt;1&gt;");
    expect(html).toContain('href="trace-investigation?agent=agent%3C1%3E&amp;project=proj%26x"');
  });

  it("states an empty page without a list or next link", () => {
    const html = metricIndex(scope, [], 1);
    expect(html).toContain('<p role="status">No saved metric revisions on this page.</p>');
    expect(html).not.toContain("<ul>");
    expect(html).not.toContain("Next metric revisions");
  });
});

describe("metricDashboard", () => {
  it("bounds an error rate meter at 1, marks unavailable cells and links issue examples", () => {
    const def = definition("error_rate");
    const html = metricDashboard(scope, "r".repeat(64), def, sample(def, [
      { fingerprint: "f1", errorCause: { category: "timeout", policySha256: traceErrorPolicy }, kind: "LLM", status: "error", count: 1, traceCount: 1,
        lastReceivedMs: 1500, examples: [{ eventId: "ev1", leaseId: "lease1", traceId: "t1", spanId: "span<1>" }] },
      { fingerprint: "f2", kind: "TOOL", status: "error", count: 1, traceCount: 1,
        lastReceivedMs: 1400, examples: [{ eventId: "ev2", leaseId: "lease2", traceId: "t2", spanId: "s2" }] },
    ]));
    expect(html).toContain("<h2>Errors &lt;b&gt;</h2>");
    expect(html).toContain('max="1" value="0.5"');
    expect(html).toContain('max="1" value="7"');
    expect(html).toContain("<th scope=\"row\">&lt;TOOL&gt;</th><td>insufficient</td><td>Unavailable</td>");
    expect(html).toContain("Receipt interval [1000, 2000). Traffic all.");
    expect(html).toContain("Unavailable receipts 1 · conflicting receipts 2 · excluded 4.");
    expect(html).toContain("<h3>Affected examples</h3>");
    expect(html).toContain("LLM · timeout · span&lt;1&gt;</a>");
    expect(html).toContain(">TOOL · s2</a>");
    expect(html).toContain("lease=lease1&amp;event=ev1");
    expect(html).toContain("api/v1/trace-projections/metric?agent=agent%3C1%3E&amp;project=proj%26x&amp;revision=" + "r".repeat(64) + "&amp;end=2000");
    expect(html).toContain("<code>" + "e".repeat(64) + "</code>");
  });

  it("scales other meters to the largest value and omits the examples section without issues", () => {
    const def = definition("count");
    const html = metricDashboard(scope, "r".repeat(64), def, sample(def, []));
    expect(html).toContain('max="7" value="0.5"');
    expect(html).not.toContain("Affected examples");
  });
});
