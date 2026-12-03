// Print only the fields required to review this recorded interaction.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const bytes = readFileSync(process.argv[2]);
const fixture = JSON.parse(bytes);
const spans = [];
const deliveries = [];
const sessionIds = new Set();
const trafficKinds = new Set();
const traceIds = new Set();
for (const { receivedAtUnixNano, request } of fixture.deliveries) {
  const received = [];
  for (const row of request.resourceSpans) {
    const resource = attributes(row.resource);
    sessionIds.add(resource["session.id"]);
    trafficKinds.add(resource["amc.traffic.kind"]);
    for (const scope of row.scopeSpans) {
      for (const span of scope.spans) {
        traceIds.add(span.traceId);
        received.push(span.spanId);
        spans.push(span);
      }
    }
  }
  deliveries.push({ receivedAtUnixNano, spanIds: received });
}

function attributes(owner) {
  return Object.fromEntries(owner.attributes.map(({ key, value }) => [key, value.stringValue ?? Number(value.intValue)]));
}

const root = spans.find(span => !span.parentSpanId);
const rows = [...spans].sort((left, right) => left.spanId.localeCompare(right.spanId));
const tools = [];
const usage = [];
const graph = rows.map(span => {
  const attrs = attributes(span);
  const kind = attrs["openinference.span.kind"];
  if (kind === "TOOL") tools.push([span.spanId, attrs["amc.synthetic.attempt"], span.status.code]);
  if (kind === "LLM") {
    usage.push({ spanId: span.spanId, input: attrs["llm.token_count.prompt"] ?? null, output: attrs["llm.token_count.completion"] ?? null });
  }
  return [span.spanId, span.parentSpanId ?? null, kind, span.status.code];
});

console.log(JSON.stringify({
  caseId: fixture.fixtureId,
  sourceSha256: createHash("sha256").update(bytes).digest("hex"),
  traceIds: [...traceIds], sessionIds: [...sessionIds], trafficKinds: [...trafficKinds],
  graph, deliveries, tools, usage, response: attributes(root)["output.value"]
}));
