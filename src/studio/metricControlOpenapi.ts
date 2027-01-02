import { controlPaths, operators, owners, readers, type Control } from "./controlOpenapi.js";
import { choice, digest, docs, document, id, invalid, maybe, paths, reportReaders, signature } from "./controlSchemas.js";
import { flag, integer, number, object, stringList, text } from "./protectedOpenapi.js";

const kind = choice("workspace", "agent", "node");
const subject = { scope: kind, id: text };
const target = { scopeType: choice("WORKSPACE", "AGENT", "NODE"), scopeId: text };
const windowDays = { ...integer, minimum: 1 };
const policy = object({ policy: document, signature });
const apply = object({ policy: document }, ["policy"]);
const auditEventId = text;
const selfReported = { const: "SELF_REPORTED" };
const vault = { "423": { description: "Unlock the vault to sign this result." } };
const optional = { empty: { const: "ok" } };
const empty = object({ empty: { const: true }, code: text }, ["empty", "code"]);
const missing = { ...invalid, "404": { description: "Set up the policy or contract, or generate the first snapshot." } };
const report = object({ report: document, saved: document, snapshot: document, transparencyHash: text });
const snapshot = object({ v: { const: 1 }, generatedTs: integer, scope: document, status: choice("OK", "INSUFFICIENT_EVIDENCE"),
  reasons: stringList, gates: document, baselines: document, kpis: docs, valueDimensions: document, economicSignificance: document,
  attributionSummary: document, notes: stringList, inputs: document });

function ingest(path: string, summary: string, body: object): Control {
  return { method: "POST", path, access: "eventIngest", summary, body,
    description: "Use an owner or operator session, an admin token, or a webhook signature. The result is self-reported even when the sender is authenticated.",
    data: object({ outcomeEventId: text, eventHash: text, receiptId: text, payloadSha256: text,
      trustTier: selfReported, auth: choice("session", "webhook") }) };
}

const outcomes: Control[] = [
  ingest("/feedback/ingest", "Record a rating from one to five", object({ agentId: id, workOrderId: id, userIdHash: id,
    rating: { ...integer, minimum: 1, maximum: 5 }, tags: { type: "array", items: id }, comment: id }, ["agentId", "rating"])),
  ingest("/outcomes/ingest", "Record a reported outcome for an agent", object({ agentId: id, signalId: id,
    category: choice("Emotional", "Functional", "Economic", "Brand", "Lifetime"), value: { oneOf: [number, text, flag] },
    unit: id, ts: integer, workOrderId: id, meta: document }, ["agentId", "signalId", "category", "value"])),
  { method: "GET", path: "/outcomes/verify", access: readers, summary: "Check an outcome contract signature",
    query: { agentId: text }, data: signature },
  { method: "GET", path: "/outcomes/history", access: readers, summary: "List an agent's recent outcomes",
    query: { agentId: text, limit: { ...integer, minimum: 1, default: 20 } }, data: object({ agentId: text, rows: docs }) },
  { method: "GET", path: "/outcomes/report", access: readers, summary: "Generate and save an outcome report",
    query: { agentId: text, window: { ...text, default: "14d" } },
    data: { anyOf: [object({ report: document, jsonPath: text, mdPath: text, valueScore: number, economicSignificanceIndex: number,
      trustLabel: text, reportId: text, workLabels: stringList }, ["report"]),
      object({ agentId: text, status: { const: "OUTCOME_CONTRACT_MISSING" }, report: { type: "null" } }, ["status", "report"])] } },
  { method: "GET", path: "/outcomes/fleet", access: readers, summary: "Summarize outcomes across the fleet",
    query: { window: { ...text, default: "30d" } }, data: object({ outFile: maybe(text), agentCount: integer }) }
];

const forecast: Control[] = [
  { method: "GET", path: "/forecast/policy", access: readers, summary: "Inspect forecasting rules and signature", data: policy },
  { method: "POST", path: "/forecast/policy/apply", access: owners, summary: "Sign and apply forecasting rules",
    body: apply, data: object({ ...paths, auditEventId }), responses: { ...invalid, ...vault } },
  { method: "POST", path: "/forecast/refresh", access: operators, summary: "Refresh a forecast and its advisories",
    description: "Body fields take precedence over query parameters. The default scope is the workspace.",
    bodyOptional: true, query: { scope: kind, targetId: text }, body: object({ scope: kind, targetId: text }),
    data: object({ forecast: document, advisories: docs, latestPath: maybe(text),
      snapshotPath: maybe(text), snapshotSha256: maybe(text), auditEventId }), responses: { ...invalid, ...vault } },
  { method: "GET", path: "/forecast/scheduler/status", access: readers, summary: "Check the forecast schedule",
    data: object({ state: document, policy: document, signatureValid: flag }) },
  { method: "POST", path: "/forecast/scheduler/run-now", access: operators, summary: "Run scheduled forecasts now",
    data: object({ generated: docs, state: document }), responses: vault }
];

const value: Control[] = [
  { method: "GET", path: "/value/policy", access: reportReaders, summary: "Read business value rules and signature", data: policy },
  { method: "POST", path: "/value/policy/apply", access: owners, summary: "Sign and apply business value rules",
    body: apply, data: object({ ...paths, transparencyHash: text }), responses: invalid },
  { method: "GET", path: "/value/contracts", access: operators, summary: "Read a business value contract",
    query: { ...subject, ...optional }, data: { anyOf: [object({ contract: document, signature }, ["contract"]), empty] }, responses: missing },
  { method: "POST", path: "/value/contracts/apply", access: operators, summary: "Apply a value contract or start from a template",
    body: { ...object({ ...target, contract: document, type: choice("code-agent", "support-agent", "ops-agent", "research-agent", "sales-agent", "other"),
      deployment: choice("single", "host", "k8s", "compose") }), anyOf: [{ required: ["contract"] }, { required: ["type"] }] },
    data: object({ ...paths, transparencyHash: text, contract: document }), responses: invalid },
  { method: "POST", path: "/value/import/csv", access: operators, summary: "Import self-reported measurements from CSV text",
    description: "Imported rows remain self-reported. The attest parameter is no longer accepted.",
    body: { ...object({ ...target, csv: text, kpiId: text }, ["csv", "kpiId"]), not: { required: ["attest"] } },
    data: object({ ingested: integer, file: text, sha256: digest, transparencyHash: text, trustKind: selfReported }), responses: invalid },
  { method: "GET", path: "/value/snapshot/latest", access: reportReaders, summary: "Read the last stored value snapshot",
    query: { ...subject, ...optional }, data: { anyOf: [snapshot, empty] }, responses: missing },
  { method: "GET", path: "/value/report", access: reportReaders, summary: "Generate and save a business value report",
    query: { ...subject, windowDays }, data: report, responses: missing },
  { method: "GET", path: "/value/scheduler/status", access: reportReaders, summary: "Check the value report schedule",
    data: object({ state: document, signature }) },
  { method: "POST", path: "/value/scheduler/run-now", access: operators, summary: "Run the value report schedule now",
    body: object({ ...target, windowDays }), bodyOptional: true, data: object({ report: document, scheduler: document }) }
];

function switches(section: "forecast" | "value"): Control[] {
  return ["enable", "disable"].map(action => ({
    method: "POST", path: "/" + section + "/scheduler/" + action, access: operators,
    summary: (action === "enable" ? "Start" : "Stop") + " the " + section + " schedule",
    data: object({ state: document, ...(section === "value" ? paths : { sigPath: text }) })
  }));
}

export function metricControlOperations() {
  return { ...controlPaths("Outcomes and feedback", outcomes), ...controlPaths("Forecasts", [...forecast, ...switches("forecast")]),
    ...controlPaths("Business value", [...value, ...switches("value")]) };
}
