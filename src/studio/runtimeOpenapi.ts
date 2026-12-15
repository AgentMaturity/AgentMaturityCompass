import { flag, integer, object, protectedEndpoints, stringList, text, type Paths } from "./protectedOpenapi.js";

const id = { ...text, pattern: "^[A-Za-z0-9._:-]{1,128}$" };
const agent = { agentId: text };
const limit = { ...integer, default: 25 };
const orgRun = { redacted: { ...flag, default: true } };
const lifecycle = { ...agent, redacted: { ...flag, default: false, description: "Set true to receive a redacted artifact." } };
const notFound = { "404": { description: "No matching record." } };
const reason = { ...text, pattern: "\\S" };

export function runtimeOperations(): Paths {
  return {
    ...protectedEndpoints("Runtime controls", [
      { method: "GET", path: "/runtime/kill-switch", summary: "Check active stops and unverifiable records",
        data: object({ active: flag, kills: { type: "array", items: {} }, unverifiable: integer }, ["active", "kills", "unverifiable"]) },
      { method: "POST", path: "/runtime/kill-switch", summary: "Stop new effects or all work in a chosen scope", status: 201,
        description: "Omitting scope applies the stop to the workspace. Name an incident to bind the stop to that record. stop_new_effects still allows model calls and read-only tools, even in provider scope. Use stop_all to block model calls in scope.",
        data: object({ killId: id, mode: text, reason, incidentId: { anyOf: [id, { type: "null" }] } }, ["killId", "mode", "reason"]),
        body: object({ scope: object({ kind: { enum: ["workspace", "agent", "tool_class", "provider"] }, id }, ["kind", "id"]),
          mode: { enum: ["stop_new_effects", "stop_all"] }, reason, incidentId: id }, ["mode", "reason"]),
        responses: { "400": { description: "Check the scope, mode, reason and incident ID." } } },
      { method: "POST", path: "/runtime/kill-switch/release", summary: "Release an active stop against its incident",
        sessionOnly: true, status: 201, description: "Sign in as an owner. Use the incident linked to the stop if one was recorded. Releasing an agent stop_all does not resume a suspended agent. Check its lifecycle before starting more work.",
        data: object({ killId: id, incidentId: id, release: { const: true } }, ["killId", "incidentId", "release"]),
        body: object({ killId: id, incidentId: id }, ["killId", "incidentId"]),
        responses: { "400": { description: "The stop or incident could not be verified." } } },
      { method: "GET", path: "/runtime/tool-rates", summary: "Measure observed tool use in a time window",
        query: { ...agent, window: { ...text, default: "24h", description: "A positive count of minutes, hours or days, for example 30m." } } },
      { method: "GET", path: "/fleet/inventory", summary: "List agents with cost and status",
        query: { window: { ...text, description: "A positive duration such as 30s, 45m, 12h or 30d." },
          format: { const: "csv", description: "Download a CSV file." }, include: { const: "csv", description: "Include CSV in JSON." } },
        successContent: { "text/csv": { schema: text } } },
      { method: "POST", path: "/fleet/freeze", summary: "Freeze one agent and open an incident", status: 201,
        description: "Keep the returned incident ID. A person reviews and lifts this freeze at the terminal.",
        body: object({ agentId: reason, reason }, ["agentId", "reason"]) },
      { method: "GET", path: "/governor/outcomes", summary: "Inspect action policy outcomes for an agent", query: agent }
    ]),
    ...protectedEndpoints("Run history", [
      { method: "GET", path: "/imports/{importId}", summary: "Inspect an imported evidence manifest", responses: notFound },
      { method: "GET", path: "/lifecycle/surfaces", summary: "List the stages of a lifecycle run" },
      { method: "GET", path: "/lifecycle/runs", summary: "List recent lifecycle runs", query: { ...agent, limit } },
      { method: "GET", path: "/lifecycle/latest", summary: "Read the latest lifecycle run, if any", query: lifecycle },
      { method: "GET", path: "/lifecycle/runs/{selector}", summary: "Read a selected lifecycle run", query: lifecycle, responses: notFound },
      { method: "GET", path: "/org/roles", summary: "List roles available for an organization run" },
      { method: "GET", path: "/org/runs", summary: "List recent organization runs", query: { ...orgRun, limit } },
      { method: "GET", path: "/org/runs/{selector}", summary: "Read an organization run and its summary", query: orgRun, responses: notFound },
      { method: "POST", path: "/org/runs", summary: "Run the organization workflow for selected roles", status: 201,
        body: object({ roles: { oneOf: [text, stringList] }, goal: text, orgRunId: text,
          heartbeatPolicy: object({ intervalMinutes: integer, maxStaleMinutes: integer, plateauAfterHeartbeats: integer }) }) }
    ])
  };
}
