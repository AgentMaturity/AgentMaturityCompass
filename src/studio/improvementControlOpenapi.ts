import { controlPaths, operators, owners, readers, type Control } from "./controlOpenapi.js";
import { choice, digest, docs, document, id, invalid, maybe, paths, rows, signature } from "./controlSchemas.js";
import { flag, integer, object, stringList, text } from "./protectedOpenapi.js";

const agent = { agentId: text };
const run = object({ optimizerRunId: text, agentId: text, status: text });
const experiments: Control[] = [
  { method: "GET", path: "/experiments/list", access: readers, summary: "List experiments for an agent",
    query: agent, data: rows(object({ experimentId: text, name: text, casebookId: text, hasCandidate: flag })) },
  { method: "GET", path: "/experiments/history", access: readers, summary: "Read an agent's experiment history",
    query: agent, data: object({ ...agent, rows: docs }) },
  { method: "GET", path: "/experiments/optimizers", access: readers, summary: "List recent optimization runs and any problems",
    query: { ...agent, limit: { ...integer, minimum: 1, default: 10 } }, data: object({ ...agent, rows: rows(run), problems: docs }) },
  { method: "GET", path: "/experiments/optimizers/{selector}", access: readers, summary: "Read a redacted optimization run",
    query: agent, data: run },
  { method: "POST", path: "/experiments/optimize", access: operators, summary: "Prepare an optimization run from a root cause analysis",
    body: object({ ...agent, rcaSelector: { ...text, default: "latest" }, rca: { ...text, description: "Fallback for rcaSelector" } }),
    bodyOptional: true, data: object({ run, path: text, signaturePath: maybe(text) }) },
  { method: "POST", path: "/experiments/create", access: operators, summary: "Create an experiment from a casebook",
    body: object({ ...agent, name: id, casebookId: id }, ["name", "casebookId"]), data: object({ experimentId: text, path: text }), responses: invalid },
  { method: "POST", path: "/experiments/{experimentId}/baseline", access: operators, summary: "Set the baseline configuration",
    bodyOptional: true, body: object({ ...agent, config: { ...text, default: "current", description: "Use current or a configuration file path." } }),
    data: object({ path: text }) },
  { method: "POST", path: "/experiments/{experimentId}/candidate", access: operators, summary: "Select and hash a candidate configuration",
    body: object({ ...agent, candidateFile: id }, ["candidateFile"]), data: object({ path: text, digestSha256: digest }), responses: invalid },
  { method: "GET", path: "/experiments/{experimentId}/analyze", access: readers, summary: "Compare experiment results",
    query: agent, data: object({ report: document, reports: docs, outFile: maybe(text) }) },
  { method: "POST", path: "/experiments/{experimentId}/gate", access: operators, summary: "Evaluate a candidate against a promotion policy",
    body: object({ ...agent, policyPath: id }, ["policyPath"]), responses: invalid,
    data: object({ pass: flag, status: choice("pass", "fail", "inconclusive"), decision: choice("promote-candidate", "keep-baseline", "abstain"),
      reasons: stringList, report: document }) }
];

const scope = { scopeType: choice("WORKSPACE", "NODE", "AGENT"), scopeId: text };
const vault = { "423": { description: "Unlock the vault to sign this change." } };
const signedChange = { ...invalid, ...vault };
const saved = { ...paths, actor: text, transparencyHash: text };
const planId = object({ planId: id }, ["planId"]);
const plan = { plan: document, transparencyHash: text };
const mechanic: Control[] = [
  { method: "GET", path: "/mechanic/targets", access: readers, summary: "Inspect improvement targets",
    data: object({ targets: document, signature }) },
  { method: "POST", path: "/mechanic/targets/apply", access: owners, summary: "Apply signed improvement targets",
    body: object({ targets: document, reason: text }, ["targets"]), data: object(saved), responses: signedChange },
  { method: "GET", path: "/mechanic/profiles", access: readers, summary: "List available improvement profiles",
    data: object({ profiles: docs, signature }) },
  { method: "POST", path: "/mechanic/profiles/apply", access: owners, summary: "Apply an improvement profile to a scope",
    body: object({ profileId: id, mode: { ...choice("DESIRED", "EXCELLENCE"), default: "DESIRED" }, ...scope, reason: text }, ["profileId"]),
    data: object({ ...saved, profile: document, targets: document }), responses: signedChange },
  { method: "GET", path: "/mechanic/tuning", access: readers, summary: "Read improvement settings",
    data: object({ tuning: document, signature }) },
  { method: "POST", path: "/mechanic/tuning/apply", access: owners, summary: "Apply signed improvement settings",
    body: object({ tuning: document, reason: text }, ["tuning"]), data: object(saved), responses: signedChange },
  { method: "GET", path: "/mechanic/gap", access: readers, summary: "Compare the latest measurement with the targets",
    query: { scope: choice("workspace", "agent", "node"), targetId: text, empty: { const: "ok" } },
    data: { oneOf: [object({ gap: document, measured: document }, ["gap", "measured"]),
      object({ empty: { const: true }, code: { const: "NO_RUN_YET" } }, ["empty"])] },
    responses: { ...invalid, "404": { description: "Run a score first or request empty=ok." } } },
  { method: "GET", path: "/mechanic/plan/latest", access: readers, summary: "Read the latest proposed changes and signature checks",
    data: object({ plan: maybe(document), signatures: object({ latest: signature, snapshots: docs }) }) },
  { method: "POST", path: "/mechanic/plan/create", access: operators, summary: "Prepare an improvement plan from current evidence",
    bodyOptional: true, body: object(scope), responses: vault,
    data: object({ ...plan, measured: document, gap: document, latestPath: text, latestSigPath: text, snapshotPath: text, snapshotSigPath: text }) },
  { method: "POST", path: "/mechanic/plan/diff", access: readers, summary: "Inspect the changes proposed in a plan",
    body: planId, data: object({ planId: text, diffs: docs }), responses: invalid },
  { method: "POST", path: "/mechanic/plan/request-approval", access: owners, summary: "Ask reviewers to approve a plan",
    body: object({ planId: id, reason: text }, ["planId"]), data: object({ ...plan, approvalRequests: docs }), responses: invalid },
  { method: "POST", path: "/mechanic/plan/execute", access: owners, summary: "Apply an approved plan",
    body: planId, data: object({ ...plan, executed: docs }), responses: signedChange },
  { method: "POST", path: "/mechanic/simulate", access: operators, summary: "Simulate a selected plan or the latest plan",
    bodyOptional: true, body: object({ planId: text }), responses: invalid,
    data: object({ ...paths, simulation: document, transparencyHash: text }) },
  { method: "GET", path: "/mechanic/simulations/latest", access: readers, summary: "Read the latest simulated result and signature check",
    data: object({ simulation: maybe(document), signature }) }
];

export function improvementControlOperations() {
  return { ...controlPaths("Experiments", experiments), ...controlPaths("Improvement settings", mechanic) };
}
