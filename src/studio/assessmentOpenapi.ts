import { agentConflict, selectedAgent } from "./scoreOpenapi.js";
import { controlPaths, operators, owners, readers } from "./controlOpenapi.js";
import { flag, integer, number, object, stringList, text, type Paths } from "./protectedOpenapi.js";

const list = { type: "array", items: object({}) };
const agent = { agentId: text };
const outputDir = object({ outDir: text });
const levels = { type: "object", additionalProperties: { ...integer, minimum: 0, maximum: 5 },
  description: "Question IDs and their target levels." };
const signature = object({ valid: flag });
const bank = object({ diagnosticBank: object({
  version: { const: 1 }, dimensions: { ...list, minItems: 5, maxItems: 5 },
  questions: { ...list, description: "Keep the full set of question IDs from the current bank." }
}, ["version", "dimensions", "questions"]) }, ["diagnosticBank"]);
const answers = {
  ...agent, runId: text, measuredScores: { type: "object", additionalProperties: number },
  evidenceCoverage: { type: "object", additionalProperties: number }, unknownReasons: list,
  recommendedUpgradeActions: stringList, integrityIndex: number, trustLabel: text, reportStatus: text,
  transformPlan: object({ created: flag, planId: { type: ["string", "null"] }, next3Tasks: stringList })
};

export function assessmentControls(): Paths {
  return controlPaths("Assessment", [
    { method: "GET", path: "/status", summary: "Read Studio availability and trust checks", access: readers,
      data: object({ vaultLocked: flag, usersSignatureValid: flag, approvalPolicySignatureValid: flag, plugins: object({ ok: flag }) }) },
    { method: "GET", path: "/runs/{runId}/report.md", summary: "Download a run in Markdown", access: "anyPrincipal",
      description: "An agent can only read its own report. A regulated profile requires a lease and rejects static agent tokens, including when sent with a lease.", download: { "text/markdown": { schema: text } } },
    { method: "GET", path: "/agents/{agentId}/targets", summary: "Compare measured, target and effective levels", access: readers,
      data: object({ ...agent, targetId: { type: ["string", "null"] },
        questions: { type: "array", items: object({ questionId: text, title: text, current: integer, target: integer, effective: integer, levels: list }) } }) },
    { method: "POST", path: "/agents/{agentId}/targets/whatif", summary: "Preview the effect of different targets", access: readers,
      body: object({ mapping: levels }), bodyOptional: true,
      data: object({ ...agent, summary: object({ actionUnlocks: integer, actionLocks: integer, autonomyAllowanceIndex: number }) }) },
    { method: "POST", path: "/agents/{agentId}/targets/apply", summary: "Sign and save a target profile", access: owners,
      body: object({ name: text, mapping: levels }), bodyOptional: true,
      data: object({ ...agent, targetPath: text, profileId: text, auditEventIds: stringList }) },
    { method: "POST", path: "/agents/{agentId}/run", summary: "Assess the last 14 days", access: operators,
      data: object({ runId: text, status: text }) },
    { method: "POST", path: "/agents/{agentId}/assurance", summary: "Run a sandbox assurance check over 14 days", access: operators,
      data: object({ assuranceRunId: text }) },
    { method: "POST", path: "/agents/{agentId}/drift/check", summary: "Compare with the previous run", access: operators,
      bodyOptional: true, body: object({ against: { const: "previous" } }),
      data: object({ ...agent, triggered: flag, incidentId: { type: ["string", "null"] }, reasons: stringList }) },
    { method: "POST", path: "/agents/{agentId}/dashboard/build", summary: "Build a local dashboard report", access: operators,
      data: outputDir },
    { method: "POST", path: "/agents/{agentId}/export/bundle", summary: "Write a run's evidence bundle on the server",
      access: ["OPERATOR", "OWNER", "AUDITOR"], bodyOptional: true,
      body: object({ runId: { ...text, description: "Defaults to the latest run if available." } }), data: object({ outFile: text }),
      responses: { "400": { description: "Specify a run ID when no latest run is available." } } },
    { method: "POST", path: "/agents/{agentId}/export/policy", summary: "Export the agent's policy on the server",
      access: operators, data: outputDir },
    { method: "GET", path: "/diagnostic/bank", summary: "Get the complete question bank with its signature check", access: readers,
      description: "The first call can initialize the bank.", data: object({ bank, signature }) },
    { method: "GET", path: "/diagnostic/bank/verify", summary: "Verify the question bank signature", access: readers, data: signature },
    { method: "POST", path: "/diagnostic/bank/apply", summary: "Replace the workspace question bank", access: owners,
      description: "Start with bank from GET /diagnostic/bank. The server checks each question and its dimension.",
      body: object({ bank }, ["bank"]), data: object({ path: text, sigPath: text }) },
    { method: "GET", path: "/diagnostic/render", summary: "Read questions and examples adapted to the agent", access: readers,
      query: agent, data: object({ ...agent, dimensions: list, questions: list }) },
    { method: "POST", path: "/diagnostic/self-run", summary: "Score the calling agent from its evidence and create a plan",
      description: "Requires a lease with diagnostic:self-run for this agent. Caller-supplied answers are ignored.",
      access: "lease", data: object({ ...answers, transparencyHash: text }) },
    { method: "GET", path: "/policy-packs/list", summary: "List policy packs", access: readers, data: object({ packs: list }) },
    { method: "GET", path: "/policy-packs/{packId}", summary: "Read one policy pack", access: readers, data: object({ pack: object({}) }) },
    { method: "POST", path: "/policy-packs/{packId}/diff", summary: "Preview the policy changes for an agent", access: readers,
      query: agent, body: object(agent), bodyOptional: true, description: "An agent ID in the body takes precedence over the query.",
      data: object({ packId: text, diff: {} }) },
    { method: "POST", path: "/policy-packs/{packId}/apply", summary: "Apply a policy pack and refresh the console", access: owners,
      bodyOptional: true, body: object(agent), data: object({ applied: {} }) }
  ]);
}

export function diagnosticOperations(): Paths {
  return controlPaths("Diagnostic", [
    { method: "POST", path: "/diagnostic/run", summary: "Run a diagnostic and create a plan for one agent", access: operators,
      query: { agentId: selectedAgent }, data: object(answers, ["agentId", "runId", "integrityIndex", "trustLabel"]),
      responses: { "400": { description: "Invalid request" }, "409": agentConflict } },
    { method: "GET", path: "/diagnostic/auto-answer", summary: "Read measurements from the latest run", access: readers,
      query: { agentId: selectedAgent, empty: { const: "ok", description: "Return an empty result with HTTP 200 when no run exists." } },
      data: { anyOf: [object(answers, ["runId"]), object({ empty: { const: true }, code: { const: "NO_RUN_YET" } }, ["empty"])] },
      responses: { "409": agentConflict, "404": { description: "No score is available yet." } } },
  ]);
}
