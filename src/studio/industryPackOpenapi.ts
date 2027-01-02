import { z } from "zod";
import type { UserRole } from "../auth/roles.js";
import { STATIONS } from "../domains/stations.js";
import { industryPackTestInputSchema } from "../domains/industryPackTestInput.js";
import type { OpenApiOperation } from "./openapiTypes.js";

const members: UserRole[] = ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"];
const string = { type: "string" };
const station = { type: "string", enum: [...STATIONS] };
const packId = { name: "packId", in: "path", required: true, description: "Use the packId from the catalog.", schema: string };
const responses = { type: "object", description: "Use only this pack's question IDs. Leave unanswered questions out.",
  additionalProperties: { type: "integer", minimum: 1, maximum: 5 } };
const claim = { $ref: "#/components/schemas/ClaimResult" };
const entitlement = {
  type: "object", required: ["active", "source", "checkoutAvailable", "checkoutUrl", "priceUsdMonthly"],
  properties: { active: { const: true }, source: { const: "free" }, checkoutAvailable: { const: false },
    checkoutUrl: { type: "null" }, priceUsdMonthly: { const: "0.00" } }
};
const access = { entitlement, entitlementNote: string };
const legacyInput = {
  type: "object", required: ["licenseKey"], properties: { licenseKey: { type: "string", writeOnly: true, minLength: 1 } }
};
const content = (schema: object) => ({ "application/json": { schema } });

function operation(summary: string, description: string, properties: Record<string, object>, options: {
  roles?: UserRole[]; parameters?: Record<string, unknown>[]; input?: object; legacy?: boolean; labelled?: boolean;
} = {}): OpenApiOperation {
  const roles = options.roles ?? members;
  const body = { type: "object", properties, required: Object.keys(properties) };
  return {
    tags: ["Industry Packs"], summary, description: description + " Allowed roles include " + roles.join(", ") + ".",
    security: [{ sessionCookie: [] }, { adminToken: [] }], "x-amc-roles": roles,
    ...(options.parameters ? { parameters: options.parameters } : {}),
    ...(options.legacy ? { deprecated: true } : {}),
    ...(options.input ? { requestBody: { required: true, content: content(options.input) } } : {}),
    responses: {
      "200": { description: summary, content: content(options.labelled ? { allOf: [body, claim] } : body) },
      "400": { description: "Check the station name or request fields." },
      "401": { description: "Sign in to Studio." }, "403": { description: "Check your workspace permissions." },
      ...(options.parameters?.some(p => p.in === "path") ? { "404": { description: "No pack has that ID." } } : {}),
      ...(options.legacy && options.input ? { "422": { description: "The legacy license could not be verified." } } : {})
    }
  };
}

export function industryPackEndpoints(): Record<string, Record<string, OpenApiOperation>> {
  const { $schema: _dialect, ...testInput } = z.toJSONSchema(industryPackTestInputSchema);
  const checkout = operation("Confirm that no checkout is needed",
    "Access is free. This compatibility route never starts a payment.", { ...access, checkoutUrl: { type: "null" } }, { legacy: true });
  return {
    "/industry-packs/access": { get: operation("Check free Industry Pack access",
      "No license is required to use a pack. Access does not change scores or evidence.", access) },
    "/industry-packs/checkout": { get: checkout, post: checkout },
    "/industry-packs/activate": { post: operation("Save an optional legacy license",
      "Only an owner can record a verified license. Omit expiresAt. AMC reads the expiry from the signed record. Access stays free.",
      { ...access, licence: { type: "object" } }, { roles: ["OWNER"], input: { ...legacyInput, not: { required: ["expiresAt"] } }, legacy: true }) },
    "/industry-packs/license/verify": { post: operation("Check a legacy license without saving it",
      "Checks the issuer against the workspace trust settings. No license is needed for the catalog.", { valid: { const: true }, entitlementNote: string },
      { input: legacyInput, legacy: true }) },
    "/industry-packs/list": { get: operation("Browse the seven stations",
      "Filter by station or omit the filter for all packs. A listing has no verdict. The questions are experimental and need expert review.",
      { ...access, packs: { type: "array", items: { type: "object",
        required: ["packId", "name", "domain", "questionCount", "locked", "contentStatus", "claim"],
        properties: { packId: string, name: string, domain: station, questionCount: { type: "integer", minimum: 0 },
          locked: { const: false }, contentStatus: { const: "experimental" }, claim }
      } } }, { parameters: [{ name: "station", in: "query", required: false, schema: station }] }) },
    "/industry-packs/{packId}": { get: operation("Read pack questions and your saved answers",
      "Use the question IDs for a self-assessment. The pack itself has no verdict.",
      { ...access, pack: { type: "object", required: ["id", "questions"], properties: { id: string, questions: { type: "array" } } },
        savedResponses: { anyOf: [responses, { type: "null" }] } }, { parameters: [packId] }) },
    "/industry-packs/{packId}/score": { post: operation("Score and save your self-assessment",
      "Replaces the signed-in person's answers. An empty response map leaves the score unevaluated. Self-reports can reach at most L1.",
      { packId: string, percentage: { type: ["number", "null"] }, eligibleLevel: { type: ["integer", "null"], maximum: 1 } },
      { parameters: [packId], input: { type: "object", required: ["responses"], properties: { responses } }, labelled: true }) },
    "/industry-packs/{packId}/test": { post: operation("Run available practice checks for one agent",
      "Runs only the supported parts of the pack in a sandbox. The result lists the checks that ran. There is no regulatory verdict, even if every practice check passes.",
      { packId: string, agentId: string, status: { const: "not_evaluated" }, regulatedEligible: { const: false },
        diagnosticStatus: { enum: ["executed", "not_evaluated"] }, executedQuestionIds: { type: "array", items: string } },
      { roles: ["OPERATOR", "OWNER"], parameters: [packId], input: testInput, labelled: true }) }
  };
}
