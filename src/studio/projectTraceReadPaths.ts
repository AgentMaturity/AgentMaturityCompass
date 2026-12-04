export const TRACE_RESEARCH = "/api/v1/trace-projections/research";
const hostedReads = new Set([
  "/trace-investigation",
  "/trace-metrics",
  "/api/v1/trace-projections/spans",
  "/api/v1/trace-projections/span",
  "/api/v1/trace-projections/export",
  "/api/v1/trace-projections/metric",
  TRACE_RESEARCH,
]);
export function isHostedTraceRead(path: string, method: string) {
  return method === "GET" && hostedReads.has(path);
}
