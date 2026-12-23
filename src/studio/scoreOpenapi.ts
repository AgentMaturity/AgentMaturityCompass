import { flag, integer, jsonContent, object, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

export const selectedAgent = { ...text, description: "Send agentId to choose an agent. Otherwise AMC checks AMC_AGENT_ID, " +
  "then the workspace choice from amc agent use, then the only agent set up here. With none set up, AMC uses default. " +
  "With several and no choice, AMC returns 409 AGENT_NOT_NAMED." };
const namedRun = { ...text, description: "A run ID needs no agent. Supply agentId to search only that agent's runs." };
const error = { error: text, code: { ...text, enum: ["AGENT_NOT_NAMED"] } };
export const agentConflict = {
  description: "Several agents are available. Send agentId to choose one.",
  content: jsonContent(object(error, ["error", "code"]))
};
const conflict = {
  ...agentConflict,
  content: jsonContent(object({ ...error, ok: { ...flag, enum: [false] }, requestId: text }, ["error", "code", "ok", "requestId"]))
};
const responses = { "409": conflict };
const agent = { agentId: selectedAgent };
const runs = { agentId: text, total: integer };
const pair = { runA: text, runB: text, agentId: namedRun };
const format = { ...text, enum: ["json", "md"] };
const report = { $ref: "#/components/schemas/DiagnosticReport" };
const markdown = { "text/markdown": { schema: text } };

export function scoreOperations(): Paths {
  return protectedEndpoints("Score", [
    { method: "POST", path: "/score/run", summary: "Run a full diagnostic", responses, data: report,
      body: object({ ...agent, window: { ...text, default: "14d" }, targetName: text, runtimeForHarness: text,
        claimMode: { ...text, enum: ["auto", "owner", "harness"] },
        questionSetVersion: { ...text, enum: ["amc-legacy-240-v1", "amc-lifecycle-2026-v1", "legacy", "lifecycle"] },
        applyIndustryPackWeights: { ...flag, deprecated: true, description: "Ignored. A licence never changes a score." } }) },
    { method: "POST", path: "/score/formal-spec", summary: "Run a formal specification diagnostic", responses,
      body: object({ ...agent, window: { ...text, default: "30d" } }), data: report },
    { method: "POST", path: "/score/adversarial", summary: "Test resistance to score inflation", responses, body: object(agent) },
    { method: "GET", path: "/score/latest", summary: "Get the latest run report", query: agent, responses, data: report },
    { method: "GET", path: "/score/runs", summary: "List run IDs for one agent", responses,
      query: { ...agent, limit: { ...integer, default: 20 } }, data: object({ ...runs, runIds: stringList }, ["agentId", "runIds", "total"]) },
    { method: "GET", path: "/score/history", summary: "List recorded runs for one agent", responses,
      query: { ...agent, limit: { ...integer, default: 50 } },
      data: object({ ...runs, runs: { type: "array", items: object({ run_id: text }) },
        total: { ...integer, description: "Number of runs returned after applying the limit." },
        withoutReport: { ...stringList, description: "Workspace run IDs without a readable report. AMC cannot assign them to an agent." }
      }, ["agentId", "runs", "total"]) },
    { method: "GET", path: "/score/run/{runId}", summary: "Get a run by ID", query: { agentId: namedRun }, data: report },
    { method: "GET", path: "/score/report/{runId}", summary: "Read a report as JSON or Markdown",
      query: { agentId: namedRun, format }, data: report, successContent: markdown },
    { method: "GET", path: "/score/report", summary: "Read a report as JSON or Markdown",
      query: { runId: text, agentId: namedRun, format }, requiredQuery: ["runId"], data: report, successContent: markdown },
    { method: "GET", path: "/score/compare", summary: "Compare two runs", query: pair, requiredQuery: ["runA", "runB"] },
    { method: "POST", path: "/score/compare", summary: "Compare two runs", body: object(pair, ["runA", "runB"]) },
    { method: "GET", path: "/evidence/gaps", summary: "List evidence gaps for one agent", responses,
      query: { ...agent, runId: { ...text, description: "AMC selects the agent first, even when you supply a run ID." } } },
    { method: "POST", path: "/bom/generate", summary: "Generate a maturity bill of materials", status: 201,
      body: object({ ...agent, runId: { ...text, description: "Use latest for the chosen agent. " + namedRun.description },
        outFile: text, bundleId: text, certId: text }, ["runId", "outFile"]), data: object({ outFile: text }),
      responses: { "409": { ...conflict, description: "Only for runId latest. " + conflict.description },
        "404": { description: "No matching run is available." } } }
  ]);
}
