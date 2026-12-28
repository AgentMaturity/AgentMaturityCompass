/**
 * OpenAPI 3.1 Spec Generator for the full AMC Studio + Bridge + Gateway API.
 * Extends the Bridge-only spec from integrationScaffold with Studio API
 * endpoints, Gateway routes, and authentication documentation.
 *
 * Usage:
 *   CLI:   amc openapi-generate --out openapi.yaml
 *   HTTP:  GET /openapi.yaml from Studio server
 */
import { industryPackEndpoints } from "./industryPackOpenapi.js";
import { addWorkspaceAliases, studioLeaseEndpoints } from "./studioWorkspaceOpenapi.js";
import { experimentRunEndpoints } from "./trialCoordinationOpenapi.js";
import { studioExtensionPaths, studioExtensionSchemas } from "./openapiExtensions.js";
import { generateBridgeOpenApiSpec, type OpenApiSpec } from "../setup/integrationScaffold.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import YAML from "yaml";
import type { OpenApiOperation } from "./openapiTypes.js";
import { runtimeOperations } from "./runtimeOpenapi.js";
import { evidenceOperations, assuranceOperations } from "./evidenceOpenapi.js";
import { sourceOperations } from "./sourceOpenapi.js";
import { assuranceRequest, assuranceRunOperations, adapterOperations, firstApprovalOperations, incidentRecordOperations, benchmarkOperations } from "./workflowOpenapi.js";
import { trustClaimOperations, privacyDemoOperations } from "./trustOpenapi.js";
import { consoleReportOperations } from "./consoleReportsOpenapi.js";
import { resourceOperations } from "./resourceOpenapi.js";
import { profileOperations } from "./profileOpenapi.js";
import { pluginOperations } from "./pluginOpenapi.js";
import { reviewOperations } from "./shieldOpenapi.js";
import { driftOperations } from "./driftOpenapi.js";
import { signInOperations } from "./signInOpenapi.js";
import { hostOperations } from "./hostOpenapi.js";
import { localControlOperations } from "./localControlOpenapi.js";
import { accountAndApprovalOperations, approvalOutcomeProperties, chatYesProperties } from "./accountAndApprovalOpenapi.js";
import { rulesOperations } from "./rulesOpenapi.js";
import { scoreOperations } from "./scoreOpenapi.js";
import { assessmentControls, diagnosticOperations } from "./assessmentOpenapi.js";
import { toolControls } from "./toolControlOpenapi.js";
import { traceControls } from "./traceControlOpenapi.js";
import { complianceReadOperations } from "./complianceReadOpenapi.js";
import { auditOperations } from "./auditOpenapi.js";
import { promptAndProofOperations } from "./promptAndProofOpenapi.js";
import { reportControlOperations } from "./reportControlOpenapi.js";
import { fleetControlOperations } from "./fleetControlOpenapi.js";
import { metricControlOperations } from "./metricControlOpenapi.js";
import { orgControlOperations } from "./orgControlOpenapi.js";
import { improvementControlOperations } from "./improvementControlOpenapi.js";
import { studioEntryOperations } from "./studioEntryOpenapi.js";
import { governanceOperations, marketplaceOperations } from "./governanceOpenapi.js";
import { readers } from "./controlOpenapi.js";
import { mutationHeaders } from "./nativeTaskOpenapi.js";
import { onboardingActivationEvidenceRefSchema } from "./onboardingActivationOpenapi.js";
import { API_RESULT_ROUTES, claimOpenApiSchemas, withClaimResponses } from "../api/resultRouteRegistry.js";
import { STUDIO_RESULT_ROUTES } from "./studioClaimOutput.js";
export { validateOpenApiContractConsistency, type OpenApiContractIssue } from "./openapiConsistency.js";

function jsonResponse(description: string, schemaRef: string, example?: Record<string, unknown>): Record<string, unknown> {
  const media = { schema: { $ref: schemaRef }, ...(example ? { example } : {}) };
  return { description, content: { "application/json": media } };
}

/** GET one approval request: the observing read and its `/view` twin, which writes nothing, answer alike. */
function approvalDetailGet(summary: string): Record<string, OpenApiOperation> {
  return { get: { summary, "x-amc-roles": [...readers], tags: ["Studio", "Approvals", "Enforce"], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    security: [{ adminToken: [] }, { sessionCookie: [] }], responses: { "200": jsonResponse("Canonical approval request", "#/components/schemas/ApprovalDetailResponse"),
      "401": errJson("Unauthorized"), "404": errJson("Approval request not found") } } };
}

function errJson(description = "Request failed"): Record<string, unknown> {
  return jsonResponse(description, "#/components/schemas/ErrorResponse", { error: "forbidden", message: "Missing or invalid credentials" });
}

// ---------------------------------------------------------------------------
// Studio API endpoint definitions
// ---------------------------------------------------------------------------

function studioEndpoints(): Record<string, Record<string, OpenApiOperation>> {
  return {
    "/readyz": {
      get: {
        summary: "Readiness probe",
        tags: ["Studio"],
        responses: {
          "200": jsonResponse("Workspace ready", "#/components/schemas/ReadinessResponse"),
          "503": jsonResponse("Workspace is not ready", "#/components/schemas/ReadinessResponse"),
        },
      },
    },
    "/onboarding/status": {
      get: {
        summary: "Read setup detail and verified first-run activation outcomes",
        tags: ["Studio", "Watch", "Enforce"],
        security: [{ adminToken: [] }, { sessionCookie: [] }, { agentToken: [] }],
        parameters: [
          { name: "agentId", in: "query", required: false, schema: { type: "string" } },
        ],
        responses: {
          "200": jsonResponse("Workspace setup state and read-only activation projection", "#/components/schemas/OnboardingStatusResponse"),
          "400": errJson("Invalid agent ID"),
          "401": errJson("Unauthorized"),
          "403": errJson("Agent scope denied"),
        },
      },
    },
    "/agents": {
      get: {
        summary: "List registered agents",
        "x-amc-roles": [...readers],
        tags: ["Studio", "Fleet"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        responses: {
          "200": jsonResponse("Agent list", "#/components/schemas/StudioAgentList"),
          "401": errJson("Unauthorized"),
        },
      },
    },
    "/agents/{agentId}/status": {
      get: {
        summary: "Get agent latest status",
        tags: ["Studio", "Fleet"],
        parameters: [
          { name: "agentId", in: "path", required: true, schema: { type: "string" } },
          { name: "view", in: "query", required: false, schema: { type: "string", enum: ["assessment"] },
            description: "For a workspace reader with the exact agent ID, return the trusted assessment and comparison in place of latestRun. Agent tokens cannot request this view." },
        ],
        security: [{ adminToken: [] }, { sessionCookie: [] }, { agentToken: [] }],
        responses: {
          "200": jsonResponse("Agent status with latest run", "#/components/schemas/AgentSummary"),
          "400": errJson("Invalid assessment agent ID"),
          "401": errJson("Unauthorized"),
          "403": errJson("Insufficient scope"),
          "404": errJson("Agent not found"),
        },
      },
    },
    ...diagnosticOperations(),
    "/runs/{runId}/report": {
      get: {
        summary: "Load a diagnostic report with derived evidence readiness",
        tags: ["Studio", "Diagnostic", "Score", "Vault"],
        parameters: [{ name: "runId", in: "path", required: true, schema: { type: "string" } }],
        security: [{ adminToken: [] }, { sessionCookie: [] }, { agentToken: [] }],
        responses: {
          "200": jsonResponse("Diagnostic report", "#/components/schemas/DiagnosticReport"),
          "403": errJson("Agent scope does not include this report"),
          "404": errJson("Diagnostic report not found"),
        },
      },
    },
    "/api/v1/score/evidence-drilldown/{runId}/{questionId}": {
      get: {
        summary: "Load a UI-ready Score evidence drilldown",
        tags: ["Studio", "Score", "Shield", "Watch"],
        parameters: [
          { name: "runId", in: "path", required: true, schema: { type: "string" } },
          { name: "questionId", in: "path", required: true, schema: { type: "string" } },
          { name: "agentId", in: "query", required: false, schema: { type: "string", default: "default" } },
        ],
        responses: {
          "200": jsonResponse("Evidence drilldown with source artifact links, evidence previews, and fail-closed empty/error state metadata", "#/components/schemas/ScoreEvidenceDrilldownResponse"),
          "404": errJson("Evidence drilldown not found"),
        },
      },
    },
    "/assurance/run": {
      post: {
        summary: "Check one agent with one or all assurance packs",
        "x-amc-roles": ["OWNER", "OPERATOR"],
        tags: ["Studio", "Assurance"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        requestBody: {
          required: false,
          content: { "application/json": { schema: { $ref: "#/components/schemas/AssuranceRunRequest" } } },
        },
        responses: {
          "200": jsonResponse("Assurance run results", "#/components/schemas/StudioAssuranceResult"),
          "423": errJson("Unlock the vault to sign a result."),
          "400": errJson("Invalid request"),
        },
      },
    },
    "/assurance/runs": {
      get: {
        summary: "List assurance run history",
        parameters: [{ name: "agentId", in: "query", required: false, schema: { type: "string" } }],
        "x-amc-roles": [...readers],
        tags: ["Studio", "Assurance"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        responses: {
          "200": jsonResponse("List of assurance runs", "#/components/schemas/RunHistoryResponse"),
        },
      },
    },
    "/cgx/build": {
      post: {
        summary: "Build Context Graph (CGX)",
        "x-amc-roles": ["OWNER", "OPERATOR"],
        description: "An operator or owner can rebuild the workspace or agent graph.",
        requestBody: { content: { "application/json": { schema: { type: "object", properties: {
          scope: { type: "string", enum: ["workspace", "agent"] }, targetId: { type: ["string", "null"] }
        } } } } },
        tags: ["Studio", "CGX"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        responses: {
          "200": jsonResponse("CGX build result", "#/components/schemas/StudioGraphBuild"),
        },
      },
    },
    "/cgx/graph/latest": {
      get: {
        summary: "Get latest CGX graph",
        "x-amc-roles": [...readers],
        parameters: [
          { name: "scope", in: "query", schema: { type: "string", enum: ["workspace", "agent"] } },
          { name: "targetId", in: "query", schema: { type: "string" } }
        ],
        tags: ["Studio", "CGX"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        responses: {
          "200": jsonResponse("Latest CGX graph JSON", "#/components/schemas/CgxGraphResponse"),
        },
      },
    },
    ...industryPackEndpoints(),
    ...studioLeaseEndpoints(),

    "/toolhub/tools": {
      get: {
        summary: "List signed ToolHub tools grouped by declared provider context",
        description: "Requires a workspace reader, admin token or an agent with toolhub:intent.",
        tags: ["Studio", "Enforce", "Fleet", "ToolHub"],
        security: [{ adminToken: [] }, { sessionCookie: [] }, { agentToken: [] }, { leaseToken: [] }],
        responses: {
          "200": jsonResponse("Fail-closed read-only ToolHub context projection", "#/components/schemas/ToolContextProjection"),
          "401": errJson("Unauthorized")
        }
      }
    },
    "/approvals/requests": {
      get: {
        summary: "List canonical approval requests",
        "x-amc-roles": [...readers],
        tags: ["Studio", "Approvals", "Enforce"],
        parameters: [
          { name: "agentId", in: "query", required: false, schema: { type: "string" } },
          { name: "query", in: "query", required: false, description: "Case-insensitive approval request ID substring (max 128 characters)", schema: { type: "string", maxLength: 128 } },
          {
            name: "status",
            in: "query",
            required: false,
            schema: {
              type: "string",
              enum: ["PENDING", "QUORUM_MET", "DENIED", "EXPIRED", "CANCELLED", "CONSUMED"]
            }
          },
          {
            name: "actionClass",
            in: "query",
            required: false,
            schema: { type: "string", enum: ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"] }
          },
          { name: "riskTier", in: "query", required: false, schema: { type: "string", enum: ["low", "medium", "high", "critical"] } },
          { name: "effectiveMode", in: "query", required: false, schema: { type: "string", enum: ["SIMULATE", "EXECUTE"] } },
          { name: "createdAfter", in: "query", required: false, description: "Inclusive RFC3339 or epoch-millisecond lower bound", schema: { type: "string" } },
          { name: "createdBefore", in: "query", required: false, description: "Inclusive RFC3339 or epoch-millisecond upper bound", schema: { type: "string" } },
          { name: "order", in: "query", required: false, schema: { type: "string", enum: ["newest", "oldest"], default: "newest" } },
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } }
        ],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        responses: {
          "200": jsonResponse("Fail-closed derived view of canonical signed approval activity", "#/components/schemas/ApprovalListResponse"),
          "400": errJson("Invalid approval activity filters"),
          "401": errJson("Unauthorized")
        },
      },
    },
    "/approvals/requests/{id}": approvalDetailGet("Get a canonical approval request"),
    "/approvals/requests/{id}/view": approvalDetailGet("Get a canonical approval request without observing its expiry (writes nothing)"),


    "/api/approvals/{agentId}/{approvalId}/signing-statement": { get: { summary: "The exact signing statement for a decision by the signed-in user (HP-40)", tags: ["Studio", "Approvals"],
      parameters: [{ name: "agentId", in: "path", required: true, schema: { type: "string" } }, { name: "approvalId", in: "path", required: true, schema: { type: "string" } },
        { name: "meaning", in: "query", required: true, schema: { type: "string" } }, { name: "decision", in: "query", required: false, schema: { type: "string", enum: ["APPROVE_EXECUTE", "APPROVE_SIMULATE", "DENY"], default: "APPROVE_EXECUTE" } },
        { name: "reason", in: "query", required: false, schema: { type: "string", minLength: 1, maxLength: 1000 } }], security: [{ sessionCookie: [] }],
      responses: { "200": { description: "{ statement, statementSha256, requestBindingDigest, requirement, limits }" }, "403": errJson("Not a signed-in workspace user"), "404": errJson("Approval request not found"), "409": errJson("Meaning or role not allowed, or the esign policy or organisation floor is invalid") } } },
    "/approvals/requests/{id}/cancel": {
      post: {
        summary: "Withdraw your pending request or cancel one as an owner",
        "x-amc-roles": ["VIEWER", "OPERATOR", "APPROVER", "AUDITOR", "OWNER"],
        tags: ["Studio", "Approvals", "Enforce"],
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }, ...mutationHeaders],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        responses: {
          "200": jsonResponse("Approval request cancelled", "#/components/schemas/ApprovalCancelResponse"),
          "401": errJson("Unauthorized"),
          "403": errJson("Only the asker or an owner can cancel. A browser check, demo or read-only policy can also refuse cancellation."),
          "404": errJson("Approval request not found"),
          "409": errJson("Approval request is no longer pending")
        }
      },
    },
    "/api/v1/adapters/capability-receipts": {
      post: {
        summary: "Issue a signed adapter capability receipt",
        tags: ["Studio", "Adapters", "Passport"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: false,
                properties: {
                  agentId: { type: "string" },
                  adapterId: { type: "string" },
                },
                required: ["adapterId"],
              },
            },
          },
        },
        responses: {
          "201": jsonResponse("Signed declaration, effective-state, lossiness, and verification receipt", "#/components/schemas/AdapterCapabilityReceiptResponse"),
          "400": errJson("Invalid adapter receipt request"),
          "401": errJson("Unauthorized"),
          "404": errJson("Adapter not found"),
        },
      },
    },
    "/api/v1/policy/controls": {
      get: {
        summary: "Project existing signed controls as Scope, When, Then, and Status",
        tags: ["Studio", "Enforce", "Policy"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        responses: {
          "200": jsonResponse("Read-only verified control projection", "#/components/schemas/ControlProjectionResponse"),
          "401": errJson("Unauthorized"),
          "500": errJson("Control projection failed"),
        },
      },
    },
    "/api/v1/policy/action/evidence-logic": {
      get: {
        summary: "Inspect declared Action Policy evidence gates and effective logic",
        tags: ["Studio", "Enforce", "Policy"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        parameters: [{
          name: "actionClass",
          in: "query",
          required: true,
          schema: { $ref: "#/components/schemas/ActionClass" },
        }],
        responses: {
          "200": jsonResponse("Read-only evidence-logic inspection", "#/components/schemas/ActionEvidenceLogicInspectionResponse"),
          "400": errJson("Unknown Action Policy rule"),
          "401": errJson("Unauthorized"),
          "409": errJson("Current signed Action Policy baseline is untrusted or changed"),
          "500": errJson("Evidence-logic inspection failed"),
        },
      },
    },
    "/api/v1/policy/action/evidence-logic/compile": {
      post: {
        summary: "Compile bounded Action Policy evidence logic without writing",
        tags: ["Studio", "Enforce", "Policy"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ActionEvidenceLogicCompileRequest" } } },
        },
        responses: {
          "200": jsonResponse("Deterministic read-only evidence-logic preview", "#/components/schemas/ActionEvidenceLogicCompilationResponse"),
          "400": errJson("Invalid tree, gate coverage, or Action Policy rule"),
          "401": errJson("Unauthorized"),
          "409": errJson("Current signed Action Policy baseline is untrusted or changed"),
          "500": errJson("Evidence-logic compilation failed"),
        },
      },
    },
    "/api/v1/policy/action/evidence-logic/apply": {
      post: {
        summary: "Apply Action Policy evidence logic after exact confirmation",
        tags: ["Studio", "Enforce", "Policy"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ActionEvidenceLogicApplyRequest" } } },
        },
        responses: {
          "200": jsonResponse("No-op or signed evidence-logic apply result", "#/components/schemas/ActionEvidenceLogicApplyResponse"),
          "400": errJson("Invalid tree, gate coverage, or Action Policy rule"),
          "401": errJson("Unauthorized"),
          "403": errJson("Owner role required or read-only mode active"),
          "409": errJson("Exact compile confirmation, acknowledgement, or trusted baseline is unavailable"),
          "423": errJson("Another Action Policy evidence-logic operation holds the writer lock"),
          "500": errJson("Policy write, sign, or post-verification failed"),
        },
      },
    },
    "/api/v1/policy/scope-templates": {
      get: {
        summary: "List AMC's built-in action-class scope templates (fixed; they cannot be edited)",
        tags: ["Studio", "Enforce", "Fleet", "Policy"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        responses: {
          "200": jsonResponse("Bounded scope template catalog", "#/components/schemas/ScopeTemplateCatalogResponse"),
          "401": errJson("Unauthorized"),
          "500": errJson("Scope template catalog unavailable"),
        },
      },
    },
    "/api/v1/policy/scope-templates/compile": {
      post: {
        summary: "Compile a selected action-class scope without writing policy",
        tags: ["Studio", "Enforce", "Fleet", "Policy"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ScopeTemplateCompileRequest" } } },
        },
        responses: {
          "200": jsonResponse("Deterministic read-only scope preview", "#/components/schemas/ScopeTemplateCompilationResponse"),
          "400": errJson("Unknown template, Policy Pack, or invalid policy schema"),
          "401": errJson("Unauthorized"),
          "409": errJson("Current signed policy baseline is untrusted or changed"),
          "500": errJson("Scope template compilation failed"),
        },
      },
    },
    "/api/v1/policy/scope-templates/apply": {
      post: {
        summary: "Apply a scope preview after exact compile-ID confirmation",
        tags: ["Studio", "Enforce", "Fleet", "Policy"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ScopeTemplateApplyRequest" } } },
        },
        responses: {
          "200": jsonResponse("No-op or signed scope apply result", "#/components/schemas/ScopeTemplateApplyResponse"),
          "400": errJson("Unknown template, Policy Pack, or invalid policy schema"),
          "401": errJson("Unauthorized"),
          "403": errJson("Owner role required or read-only mode active"),
          "409": errJson("Exact compile confirmation or trusted baseline is unavailable"),
          "423": errJson("Another policy scope operation holds the writer lock"),
          "500": errJson("Policy write, sign, or post-verification failed"),
        },
      },
    },
    "/api/v1/enforce/resources/status": {
      get: {
        summary: "Read the signed active, previous, rollback, drift, and integrity state",
        tags: ["Studio", "Enforce"],
        security: [{ adminToken: [] }, { sessionCookie: [] }, { agentToken: [] }],
        parameters: [
          { name: "agentId", in: "query", required: false, schema: { type: "string", default: "default" } },
        ],
        responses: {
          "200": jsonResponse("Bounded signed resource lifecycle status", "#/components/schemas/EnforceResourceLifecycleStatusResponse"),
          "401": errJson("Unauthorized"),
        },
      },
    },
    "/api/v1/enforce/resources/verify": {
      get: {
        summary: "Verify a canonical signed resource manifest against current workspace state",
        tags: ["Studio", "Enforce"],
        security: [{ adminToken: [] }, { sessionCookie: [] }, { agentToken: [] }],
        parameters: [
          { name: "agentId", in: "query", required: false, schema: { type: "string", default: "default" } },
          { name: "manifestPath", in: "query", required: false, schema: { type: "string", description: "Workspace-relative canonical manifest reference" } },
        ],
        responses: {
          "200": jsonResponse("Manifest and workspace state match", "#/components/schemas/EnforceResourceVerificationResponse"),
          "401": errJson("Unauthorized"),
          "409": errJson("Manifest integrity failed or workspace drift was detected"),
        },
      },
    },
    "/api/v1/enforce/resources/apply": {
      post: {
        summary: "Preview or activate the current resource state; dry-run by default",
        tags: ["Studio", "Enforce"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        requestBody: {
          required: false,
          content: { "application/json": { schema: { $ref: "#/components/schemas/EnforceResourceApplyRequest" } } },
        },
        responses: {
          "200": jsonResponse("Activation preview", "#/components/schemas/EnforceResourceMutationResponse"),
          "201": jsonResponse("Signed resource version activated", "#/components/schemas/EnforceResourceMutationResponse"),
          "400": errJson("Exact activation manifest confirmation required"),
          "401": errJson("Unauthorized"),
          "403": errJson("Owner role required"),
          "409": errJson("Resource integrity or lifecycle gate failed"),
        },
      },
    },
    "/api/v1/enforce/resources/rollback": {
      post: {
        summary: "Preview or activate a canonical signed rollback target; dry-run by default",
        tags: ["Studio", "Enforce"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        requestBody: {
          required: false,
          content: { "application/json": { schema: { $ref: "#/components/schemas/EnforceResourceRollbackRequest" } } },
        },
        responses: {
          "200": jsonResponse("Rollback preview or signed rollback result", "#/components/schemas/EnforceResourceMutationResponse"),
          "400": errJson("Exact rollback manifest confirmation required"),
          "401": errJson("Unauthorized"),
          "403": errJson("Owner role required"),
          "409": errJson("Manifest, signature, snapshot, digest, or race integrity failed"),
        },
      },
    },
    "/api/v1/policy/simulate": {
      post: {
        summary: "Simulate one projected control through its production evaluator without recording",
        tags: ["Studio", "Enforce", "Policy"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/ControlSimulationRequest" } },
          },
        },
        responses: {
          "200": jsonResponse("Read-only evaluator-backed control simulation", "#/components/schemas/ControlSimulationResponse"),
          "400": errJson("Invalid control simulation request"),
          "401": errJson("Unauthorized"),
          "500": errJson("Control simulation failed"),
        },
      },
    },
    "/api/v1/watch/hooks": { get: {
      summary: "Check all four coding programs together", tags:["Studio","Watch","Hooks"],
      security:[{adminToken:[]},{sessionCookie:[]}],
      responses: { "200": jsonResponse("Health from the same snapshot", "#/components/schemas/HooksResponse"), "401": errJson("Unauthorized"), "403": errJson("Forbidden") }
    } },
    "/api/v1/mcp/servers": { get: {
      summary: "List saved tool programs and their granted tools on this computer", tags:["Studio","MCP"],
      security:[{sessionCookie:[]}], "x-amc-roles":["OWNER"],
      responses: { "200": jsonResponse("Saved programs by scope", "#/components/schemas/McpServersResponse"),
        "401": errJson("Unauthorized"), "403": errJson("Sign in directly as owner") }
    } },
    "/api/v1/watch/hooks/{provider}/health": {
      get: {
        summary: "Inspect signed hook setup and the latest verified provider event",
        tags: ["Studio", "Watch", "Hooks"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        parameters: [
          {
            name: "provider",
            in: "path",
            required: true,
            schema: { type: "string", enum: ["claude-code", "gemini-cli", "pi", "codex"] },
          },
        ],
        responses: {
          "200": jsonResponse("Read-only signed hook health projection", "#/components/schemas/HookHealthResponse"),
          "400": errJson("Unsupported provider"),
          "401": errJson("Unauthorized"),
        },
      },
    },
    "/api/v1/watch/hook-actions/{actionId}": {
      get: {
        summary: "Verify one provider hook action lifecycle",
        tags: ["Studio", "Watch", "Hooks"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        parameters: [
          { name: "actionId", in: "path", required: true, schema: { type: "string", minLength: 1, maxLength: 160 } },
          { name: "agentId", in: "query", required: false, schema: { type: "string", default: "default", minLength: 1, maxLength: 160 } },
        ],
        responses: {
          "200": jsonResponse("Verified request, decision, and terminal lifecycle projection", "#/components/schemas/HookActionLifecycleResponse"),
          "400": errJson("Invalid agent or action identifier"),
          "401": errJson("Unauthorized"),
        },
      },
    },
    "/plugins/installed": {
      get: {
        summary: "List installed plugins",
        "x-amc-roles": [...readers],
        tags: ["Studio", "Plugins"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        responses: { "200": jsonResponse("Installed plugin list", "#/components/schemas/PluginListResponse") },
      },
    },
    "/forecast/latest": {
      get: {
        summary: "Get latest forecast",
        "x-amc-roles": [...readers],
        parameters: [
          { name: "scope", in: "query", schema: { type: "string", enum: ["workspace", "agent", "node"] } },
          { name: "targetId", in: "query", schema: { type: "string" } },
          { name: "format", in: "query", schema: { type: "string", enum: ["json", "md"] } }
        ],
        tags: ["Studio", "Forecast"],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        responses: { "200": { description: "Latest forecast data", content: {
          "application/json": { schema: { $ref: "#/components/schemas/ForecastResponse" } },
          "text/markdown": { schema: { type: "string" } }
        } } },
      },
    },
    "/openapi.yaml": {
      get: {
        summary: "Download the Studio API reference",
        "x-amc-roles": [...readers],
        security: [{ adminToken: [] }, { sessionCookie: [] }],
        tags: ["Meta"],
        responses: {
          "200": {
            description: "OpenAPI 3.1 YAML spec",
            content: { "text/yaml": { schema: { type: "string" } } },
          },
          "401": errJson("Sign in to Studio"),
        },
      },
    },
  };
}

function studioSchemas(): Record<string, unknown> {
  return {
    ErrorResponse: {
      type: "object",
      properties: {
        error: { type: "string" },
        message: { type: "string" }, requestId: { type: "string" },
      },
      required: ["error"],
    },
    ReadinessResponse: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["READY", "NOT_READY"] },
        reasons: { type: "array", items: { type: "string" }, description: "Reason codes; signed-in callers get each code with its message" },
        checks: { type: "object", description: "Signed-in callers only (LIVE-RUNTIME-14)" },
      },
      required: ["status", "reasons"],
    },
    OnboardingSetupDetail: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-05-22" },
        agentId: { type: "string" },
        mode: { type: "string", enum: ["cli", "studio"] },
        status: { type: "string", enum: ["not_started", "in_progress", "complete", "failed"] },
        createdAt: { type: "string", format: "date-time" },
        updatedAt: { type: "string", format: "date-time" },
        provider: { oneOf: [{ type: "string" }, { type: "null" }] },
        detectedFrameworks: { type: "array", items: { type: "string" } },
        refs: {
          type: "object",
          additionalProperties: false,
          properties: {
            runId: { oneOf: [{ type: "string" }, { type: "null" }] },
            reportReady: { type: "boolean" },
            lifecycleReady: { type: "boolean" },
            episodeReady: { type: "boolean" },
            studioEvidenceReady: { type: "boolean" },
          },
          required: ["runId", "reportReady", "lifecycleReady", "episodeReady", "studioEvidenceReady"],
        },
        steps: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              id: { type: "string", enum: ["detect", "workspace", "provider", "score", "studio"] },
              label: { type: "string" },
              status: { type: "string", enum: ["pending", "running", "complete", "skipped", "failed"] },
              summary: { oneOf: [{ type: "string" }, { type: "null" }] },
              updatedAt: { oneOf: [{ type: "string", format: "date-time" }, { type: "null" }] },
            },
            required: ["id", "label", "status", "summary", "updatedAt"],
          },
        },
        errorPresent: { type: "boolean" },
      },
      required: ["schemaVersion", "agentId", "mode", "status", "createdAt", "updatedAt", "provider", "detectedFrameworks", "refs", "steps", "errorPresent"],
    },
    OnboardingActivationEvidenceRef: onboardingActivationEvidenceRefSchema(),

    OnboardingActivationMilestone: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string", enum: ["connected_agent", "observed_action", "control_decision", "signed_proof"] },
        label: { type: "string" },
        status: { type: "string", enum: ["WAITING", "READY", "COMPLETE", "BLOCKED"] },
        summary: { type: "string" },
        evidence: {
          oneOf: [
            { $ref: "#/components/schemas/OnboardingActivationEvidenceRef" },
            { type: "null" },
          ],
        },
      },
      required: ["id", "label", "status", "summary", "evidence"],
    },
    OnboardingActivation: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-11" },
        agentId: { type: "string" },
        status: { type: "string", enum: ["NOT_STARTED", "IN_PROGRESS", "COMPLETE", "BLOCKED"] },
        progress: {
          type: "object",
          additionalProperties: false,
          properties: {
            completed: { type: "integer", minimum: 0, maximum: 4 },
            total: { type: "integer", const: 4 },
            percent: { type: "integer", minimum: 0, maximum: 100 },
          },
          required: ["completed", "total", "percent"],
        },
        milestones: {
          type: "array",
          minItems: 4,
          maxItems: 4,
          items: { $ref: "#/components/schemas/OnboardingActivationMilestone" },
        },
        nextAction: {
          oneOf: [
            {
              type: "object",
              additionalProperties: false,
              properties: { label: { type: "string" }, command: { type: "string" } },
              required: ["label", "command"],
            },
            { type: "null" },
          ],
        },
        integrity: {
          type: "object",
          additionalProperties: false,
          properties: {
            valid: { type: "boolean" },
            reasonCodes: {
              type: "array",
              items: {
                type: "string",
                enum: [
                  "ADAPTER_CONFIG_INVALID",
                  "EVIDENCE_CHAIN_INVALID",
                  "EVIDENCE_METADATA_INVALID",
                  "EVIDENCE_RECEIPT_INVALID",
                  "HOOK_AGENT_MISMATCH",
                  "HOOK_INTEGRATION_INVALID",
                ],
              },
            },
          },
          required: ["valid", "reasonCodes"],
        },
        claimBoundary: { type: "string" },
      },
      required: ["schemaVersion", "agentId", "status", "progress", "milestones", "nextAction", "integrity", "claimBoundary"],
    },
    OnboardingStatusResponse: {
      type: "object",
      additionalProperties: false,
      properties: {
        state: { $ref: "#/components/schemas/OnboardingSetupDetail" },
        activation: { $ref: "#/components/schemas/OnboardingActivation" },
      },
      required: ["state", "activation"],
    },
    AgentSummary: {
      type: "object",
      properties: {
        agentId: { type: "string" },
        state: { type: "string", enum: ["setup", "empty", "reported", "untrusted"], description: "Assessment view only." },
        reason: { type: "string", enum: ["MONITOR_UNPINNED"], description: "The current monitor lacks an operator pin. No assessment is returned." },
        latest: { type: ["object", "null"], properties: {
          runId: { type: "string" }, ts: { type: "integer" }, level: { type: ["number", "null"], minimum: 0, maximum: 5, description: "Eligible mean of layer scores. Null when withheld." },
          evidenceStatus: { type: "string" }, claimKind: { type: "string" }, nextStep: { type: "string" },
          claimLabel: { type: "string", description: "Omitted with the other claim fields when the assessment withholds a proposed pass." },
          coverage: { type: "object", description: "Counted questions with matching evidence in this verified report. Coverage alone establishes no maturity level.",
            properties: {
              matched: { type: "integer", minimum: 0 }, total: { type: "integer", minimum: 1 },
              examples: { type: "array", maxItems: 3, description: "Examples of questions matched in the current verified report.", items: {
                type: "object", properties: { id: { type: "string" }, title: { type: "string" } }, required: ["id", "title"]
              } },
              gap: { type: "object", description: "An included question without evidence, with the saved report's guidance.",
                properties: { id: { type: "string" }, title: { type: "string" }, hint: { type: "string" } }, required: ["id", "title", "hint"] },
            }, required: ["matched", "total"] },
        } },
        comparison: { type: ["object", "null"], properties: {
          kind: { type: "string", enum: ["comparable", "scope", "withheld", "unavailable"] }, previousRunId: { type: "string" },
          previousLevel: { type: "number" }, delta: { type: "number" },
          previousMatched: { type: "integer", minimum: 0, description: "Prior count for the same scope. Can be present when maturity levels are withheld." },
          areas: { type: "array", description: "Paired layer averages, only for comparable eligible assessments.", items: {
            type: "object", properties: {
              name: { type: "string" }, previous: { type: "number", minimum: 0, maximum: 5 }, current: { type: "number", minimum: 0, maximum: 5 },
            }, required: ["name", "previous", "current"],
          } },
        } },
        latestRun: {
          type: ["object", "null"],
          properties: {
            runId: { type: "string" },
            ts: { type: "integer" },
            integrityIndex: { type: "number" },
            trustLabel: { type: "string" },
            status: { type: "string", enum: ["VALID", "INVALID", "UNSIGNED"], description: "Artifact status, not evidence sufficiency." },
            evidenceStatus: { type: "string", enum: ["READY", "LIMITED", "INSUFFICIENT_EVIDENCE", "UNVERIFIED"] },
            claimEligible: { type: "boolean" }, sealVerified: { type: "boolean", description: "Whether the run file's seal verifies under this workspace's keys." },
          },
        },
      },
      required: ["agentId"],
    },
    AdapterCapabilityReceiptResponse: {
      type: "object",
      additionalProperties: false,
      properties: {
        ok: { type: "boolean", const: true },
        data: {
          type: "object",
          additionalProperties: false,
          properties: {
            receipt: {
              type: "object",
              additionalProperties: false,
              properties: {
                receiptVersion: { type: "string", const: "amc.adapter-capability-receipt.v1" },
                receiptId: { type: "string" },
                issuedAt: { type: "string", format: "date-time" },
                subject: { type: "object" },
                adapter: { type: "object" },
                inspection: { type: "object" },
                effective: { type: "object" },
                verification: {
                  type: "object",
                  properties: {
                    status: { type: "string", enum: ["verified", "partial", "fail_closed"] },
                    reasons: { type: "array", items: { type: "string" } },
                  },
                  required: ["status", "reasons"],
                },
                receiptHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
                signature: { type: "object" },
              },
              required: [
                "receiptVersion",
                "receiptId",
                "issuedAt",
                "subject",
                "adapter",
                "inspection",
                "effective",
                "verification",
                "receiptHash",
                "signature",
              ],
            },
          },
          required: ["receipt"],
        },
      },
      required: ["ok", "data"],
    },
    ControlProjectionSource: {
      type: "object",
      additionalProperties: false,
      properties: {
        sourceId: { type: "string", enum: ["runtime-firewall-policy", "guardrail-control-state", "action-policy", "approval-policy"] },
        ownerModule: { type: "string" },
        configPath: { type: "string" },
        signaturePath: { type: "string" },
        integrity: { type: "string", enum: ["trusted", "uninitialized", "invalid"] },
        configured: { type: "boolean" },
        revision: { type: ["integer", "null"] },
        reason: { type: "string" },
        remediation: { type: ["string", "null"] },
      },
      required: ["sourceId", "ownerModule", "configPath", "signaturePath", "integrity", "configured", "revision", "reason", "remediation"],
    },
    ProjectedControl: {
      type: "object",
      additionalProperties: false,
      properties: {
        controlId: { type: "string" },
        label: { type: "string" },
        scope: { type: "string" },
        when: { type: "array", items: { type: "string" } },
        approval: { type: "object", properties: {
          required: { type: "integer" }, rolesAllowed: { type: "array", items: { type: "string" } },
          distinctUsers: { type: "boolean" }, ttlMinutes: { type: "integer" }
        }, required: ["required", "rolesAllowed", "distinctUsers", "ttlMinutes"] },
        requestedAction: { type: "string", enum: ["observe", "warn", "block", "execute", "simulate", "deny", "require_approval", "allow", "inactive", "unavailable"] },
        effectiveAction: { type: "string", enum: ["observe", "warn", "block", "execute", "simulate", "deny", "require_approval", "allow", "inactive", "unavailable"] },
        status: { type: "string", enum: ["active", "inactive", "fail_closed", "unavailable"] },
        trusted: { type: "boolean" },
        scopeTemplateIds: {
          type: "array",
          maxItems: 1,
          items: { type: "string", enum: ["read-only", "workspace-change", "release-external", "privileged-sensitive"] },
        },
        sourceRefs: { type: "array", items: { type: "string", enum: ["runtime-firewall-policy", "guardrail-control-state", "action-policy", "approval-policy"] } },
        reasons: { type: "array", items: { type: "string" } },
      },
      required: ["controlId", "label", "scope", "when", "requestedAction", "effectiveAction", "status", "trusted", "scopeTemplateIds", "sourceRefs", "reasons"],
    },
    ControlFamilyProjection: {
      type: "object",
      additionalProperties: false,
      properties: {
        familyId: { type: "string", enum: ["runtime-traffic", "action-policy", "approval-policy"] },
        label: { type: "string" },
        ownerModule: { type: "string" },
        integrity: { type: "string", enum: ["trusted", "uninitialized", "invalid"] },
        sources: { type: "array", items: { $ref: "#/components/schemas/ControlProjectionSource" } },
        controls: { type: "array", items: { $ref: "#/components/schemas/ProjectedControl" } },
        unboundGuardrails: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              name: { type: "string" },
              category: { type: "string" },
              description: { type: "string" },
              status: { type: "string", const: "unbound" },
              reason: { type: "string" },
            },
            required: ["name", "category", "description", "status", "reason"],
          },
        },
        reasons: { type: "array", items: { type: "string" } },
      },
      required: ["familyId", "label", "ownerModule", "integrity", "sources", "controls", "unboundGuardrails", "reasons"],
    },
    ControlProjection: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-11" },
        projectedAt: { type: "string", format: "date-time" },
        status: { type: "string", enum: ["trusted", "partial", "uninitialized", "fail_closed"] },
        counts: {
          type: "object",
          additionalProperties: false,
          properties: {
            families: { type: "integer", minimum: 0 },
            controls: { type: "integer", minimum: 0 },
            active: { type: "integer", minimum: 0 },
            inactive: { type: "integer", minimum: 0 },
            failClosed: { type: "integer", minimum: 0 },
            unavailable: { type: "integer", minimum: 0 },
            trusted: { type: "integer", minimum: 0 },
            unboundGuardrails: { type: "integer", minimum: 0 },
          },
          required: ["families", "controls", "active", "inactive", "failClosed", "unavailable", "trusted", "unboundGuardrails"],
        },
        families: { type: "array", items: { $ref: "#/components/schemas/ControlFamilyProjection" } },
        reasons: { type: "array", items: { type: "string" } },
      },
      required: ["schemaVersion", "projectedAt", "status", "counts", "families", "reasons"],
    },
    ControlProjectionResponse: {
      type: "object",
      additionalProperties: false,
      properties: {
        ok: { type: "boolean", const: true },
        data: { $ref: "#/components/schemas/ControlProjection" },
      },
      required: ["ok", "data"],
    },
    ActionClass: {
      type: "string",
      enum: ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"],
    },
    PolicyEvidenceLogic: {
      description: "Strict gate/all/any tree. The server additionally enforces depth 6, 64 total nodes, 16 children per group, 8,192 serialized bytes, and at most 60 declared gates.",
      oneOf: [
        {
          type: "object",
          additionalProperties: false,
          properties: { gate: { type: "string", pattern: "^(maturity|assurance):(?:[A-Za-z0-9][A-Za-z0-9._-]*|~[a-f0-9]{64})$", maxLength: 128 } },
          required: ["gate"],
        },
        {
          type: "object",
          additionalProperties: false,
          properties: { all: { type: "array", minItems: 2, maxItems: 16, items: { $ref: "#/components/schemas/PolicyEvidenceLogic" } } },
          required: ["all"],
        },
        {
          type: "object",
          additionalProperties: false,
          properties: { any: { type: "array", minItems: 2, maxItems: 16, items: { $ref: "#/components/schemas/PolicyEvidenceLogic" } } },
          required: ["any"],
        },
      ],
    },
    ActionEvidenceGate: {
      type: "object",
      additionalProperties: false,
      properties: {
        gateId: { type: "string", maxLength: 128 },
        family: { type: "string", enum: ["maturity", "assurance"] },
        label: { type: "string" },
      },
      required: ["gateId", "family", "label"],
    },
    ActionEvidencePolicyHash: {
      type: "object",
      additionalProperties: false,
      properties: { actionPolicySha256: { type: "string", pattern: "^[a-f0-9]{64}$" } },
      required: ["actionPolicySha256"],
    },
    ActionEvidenceLogicCompileRequest: {
      type: "object",
      additionalProperties: false,
      properties: {
        actionClass: { $ref: "#/components/schemas/ActionClass" },
        logic: { $ref: "#/components/schemas/PolicyEvidenceLogic" },
      },
      required: ["actionClass", "logic"],
    },
    ActionEvidenceLogicApplyRequest: {
      type: "object",
      additionalProperties: false,
      properties: {
        actionClass: { $ref: "#/components/schemas/ActionClass" },
        logic: { $ref: "#/components/schemas/PolicyEvidenceLogic" },
        confirmCompileId: { type: "string", pattern: "^action-logic-compile-[a-f0-9]{16}$" },
        acknowledgeAlternatives: { type: "boolean", default: false },
      },
      required: ["actionClass", "logic", "confirmCompileId", "acknowledgeAlternatives"],
    },
    ActionEvidenceLogicInspection: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-11" },
        actionClass: { $ref: "#/components/schemas/ActionClass" },
        configured: { type: "boolean" },
        gateCount: { type: "integer", minimum: 0, maximum: 60 },
        gates: { type: "array", maxItems: 60, items: { $ref: "#/components/schemas/ActionEvidenceGate" } },
        effectiveLogic: { oneOf: [{ $ref: "#/components/schemas/PolicyEvidenceLogic" }, { type: "null" }] },
        effectiveLogicSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        hasAlternatives: { type: "boolean" },
        mandatoryGates: { type: "array", minItems: 10, maxItems: 10, items: { type: "string" } },
        baseline: { $ref: "#/components/schemas/ActionEvidencePolicyHash" },
      },
      required: ["schemaVersion", "actionClass", "configured", "gateCount", "gates", "effectiveLogic", "effectiveLogicSha256", "hasAlternatives", "mandatoryGates", "baseline"],
    },
    ActionEvidenceLogicCompilation: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-11" },
        compileId: { type: "string", pattern: "^action-logic-compile-[a-f0-9]{16}$" },
        actionClass: { $ref: "#/components/schemas/ActionClass" },
        status: { type: "string", enum: ["ready", "no_changes"] },
        canApply: { type: "boolean" },
        hasAlternatives: { type: "boolean" },
        requiresAlternativeAcknowledgement: { type: "boolean" },
        gateCount: { type: "integer", minimum: 1, maximum: 60 },
        gates: { type: "array", minItems: 1, maxItems: 60, items: { $ref: "#/components/schemas/ActionEvidenceGate" } },
        mandatoryGates: { type: "array", minItems: 10, maxItems: 10, items: { type: "string" } },
        baseline: { $ref: "#/components/schemas/ActionEvidencePolicyHash" },
        candidate: { $ref: "#/components/schemas/ActionEvidencePolicyHash" },
        logic: {
          type: "object",
          additionalProperties: false,
          properties: {
            configuredBefore: { type: "boolean" },
            current: { oneOf: [{ $ref: "#/components/schemas/PolicyEvidenceLogic" }, { type: "null" }] },
            candidate: { oneOf: [{ $ref: "#/components/schemas/PolicyEvidenceLogic" }, { type: "null" }] },
            currentSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
            candidateSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
          },
          required: ["configuredBefore", "current", "candidate", "currentSha256", "candidateSha256"],
        },
      },
      required: ["schemaVersion", "compileId", "actionClass", "status", "canApply", "hasAlternatives", "requiresAlternativeAcknowledgement", "gateCount", "gates", "mandatoryGates", "baseline", "candidate", "logic"],
    },
    ActionEvidenceLogicApplyResult: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-11" },
        applied: { type: "boolean" },
        reason: { type: ["string", "null"], enum: ["NO_CHANGES", null] },
        compileId: { type: "string", pattern: "^action-logic-compile-[a-f0-9]{16}$" },
        compilation: { $ref: "#/components/schemas/ActionEvidenceLogicCompilation" },
        transparencyHash: { type: ["string", "null"], pattern: "^[a-f0-9]{64}$" },
        auditEventId: { type: ["string", "null"] },
      },
      required: ["schemaVersion", "applied", "reason", "compileId", "compilation", "transparencyHash", "auditEventId"],
    },
    ActionEvidenceLogicInspectionResponse: {
      type: "object",
      additionalProperties: false,
      properties: { ok: { type: "boolean", const: true }, data: { $ref: "#/components/schemas/ActionEvidenceLogicInspection" } },
      required: ["ok", "data"],
    },
    ActionEvidenceLogicCompilationResponse: {
      type: "object",
      additionalProperties: false,
      properties: { ok: { type: "boolean", const: true }, data: { $ref: "#/components/schemas/ActionEvidenceLogicCompilation" } },
      required: ["ok", "data"],
    },
    ActionEvidenceLogicApplyResponse: {
      type: "object",
      additionalProperties: false,
      properties: { ok: { type: "boolean", const: true }, data: { $ref: "#/components/schemas/ActionEvidenceLogicApplyResult" } },
      required: ["ok", "data"],
    },
    ScopeTemplate: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-11" },
        templateId: { type: "string", enum: ["read-only", "workspace-change", "release-external", "privileged-sensitive"] },
        version: { type: "integer", const: 1 },
        label: { type: "string", minLength: 1, maxLength: 80 },
        description: { type: "string", minLength: 1, maxLength: 240 },
        actionClasses: {
          type: "array",
          minItems: 1,
          maxItems: 9,
          uniqueItems: true,
          items: { type: "string", enum: ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"] },
        },
      },
      required: ["schemaVersion", "templateId", "version", "label", "description", "actionClasses"],
    },
    ScopeTemplateCompileRequest: {
      type: "object",
      additionalProperties: false,
      properties: {
        templateId: { type: "string", enum: ["read-only", "workspace-change", "release-external", "privileged-sensitive"] },
        packId: { type: "string", pattern: "^[a-z0-9][a-z0-9.-]*$", maxLength: 120 },
      },
      required: ["templateId", "packId"],
    },
    ScopeTemplateApplyRequest: {
      type: "object",
      additionalProperties: false,
      properties: {
        templateId: { type: "string", enum: ["read-only", "workspace-change", "release-external", "privileged-sensitive"] },
        packId: { type: "string", pattern: "^[a-z0-9][a-z0-9.-]*$", maxLength: 120 },
        confirmCompileId: { type: "string", pattern: "^scope-compile-[a-f0-9]{16}$" },
      },
      required: ["templateId", "packId", "confirmCompileId"],
    },
    ScopeTemplatePolicyChange: {
      type: "object",
      additionalProperties: false,
      properties: {
        actionClass: { type: "string", enum: ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"] },
        actionPolicy: { $ref: "#/components/schemas/ScopeTemplatePolicyChangeCell" },
        approvalPolicy: { $ref: "#/components/schemas/ScopeTemplatePolicyChangeCell" },
      },
      required: ["actionClass", "actionPolicy", "approvalPolicy"],
    },
    ScopeTemplatePolicyChangeCell: {
      type: "object",
      additionalProperties: false,
      properties: {
        changed: { type: "boolean" },
        beforeSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        afterSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
      },
      required: ["changed", "beforeSha256", "afterSha256"],
    },
    ScopeTemplateCompilation: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-11" },
        compileId: { type: "string", pattern: "^scope-compile-[a-f0-9]{16}$" },
        scope: { type: "string", const: "workspace" },
        fleetBoundary: { type: "string" },
        template: { $ref: "#/components/schemas/ScopeTemplate" },
        pack: {
          type: "object",
          additionalProperties: false,
          properties: {
            packId: { type: "string" },
            name: { type: "string" },
            riskTier: { type: "string", enum: ["low", "medium", "high", "critical"] },
          },
          required: ["packId", "name", "riskTier"],
        },
        status: { type: "string", enum: ["ready", "no_changes"] },
        canApply: { type: "boolean" },
        baseline: { $ref: "#/components/schemas/ScopeTemplatePolicyHashes" },
        candidate: { $ref: "#/components/schemas/ScopeTemplatePolicyHashes" },
        changes: { type: "array", minItems: 1, maxItems: 4, items: { $ref: "#/components/schemas/ScopeTemplatePolicyChange" } },
      },
      required: ["schemaVersion", "compileId", "scope", "fleetBoundary", "template", "pack", "status", "canApply", "baseline", "candidate", "changes"],
    },
    ScopeTemplatePolicyHashes: {
      type: "object",
      additionalProperties: false,
      properties: {
        actionPolicySha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        approvalPolicySha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
      },
      required: ["actionPolicySha256", "approvalPolicySha256"],
    },
    ScopeTemplateApplyResult: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-11" },
        applied: { type: "boolean" },
        reason: { type: ["string", "null"], enum: ["NO_CHANGES", null] },
        compileId: { type: "string", pattern: "^scope-compile-[a-f0-9]{16}$" },
        compilation: { $ref: "#/components/schemas/ScopeTemplateCompilation" },
        transparencyHash: { type: ["string", "null"], pattern: "^[a-f0-9]{64}$" },
        auditEventId: { type: ["string", "null"] },
      },
      required: ["schemaVersion", "applied", "reason", "compileId", "compilation", "transparencyHash", "auditEventId"],
    },
    ScopeTemplateCatalogResponse: {
      type: "object",
      additionalProperties: false,
      properties: {
        ok: { type: "boolean", const: true },
        data: {
          type: "object",
          additionalProperties: false,
          properties: { templates: { type: "array", minItems: 4, maxItems: 4, items: { $ref: "#/components/schemas/ScopeTemplate" } } },
          required: ["templates"],
        },
      },
      required: ["ok", "data"],
    },
    ScopeTemplateCompilationResponse: {
      type: "object",
      additionalProperties: false,
      properties: { ok: { type: "boolean", const: true }, data: { $ref: "#/components/schemas/ScopeTemplateCompilation" } },
      required: ["ok", "data"],
    },
    ScopeTemplateApplyResponse: {
      type: "object",
      additionalProperties: false,
      properties: { ok: { type: "boolean", const: true }, data: { $ref: "#/components/schemas/ScopeTemplateApplyResult" } },
      required: ["ok", "data"],
    },
    EnforceResourceIntegrity: {
      type: "object",
      additionalProperties: false,
      properties: {
        valid: { type: "boolean" },
        reasonCodes: {
          type: "array",
          items: {
            type: "string",
            enum: [
              "MANIFEST_MISSING",
              "MANIFEST_SCHEMA_INVALID",
              "MANIFEST_HASH_INVALID",
              "MANIFEST_ID_INVALID",
              "MANIFEST_COUNT_INVALID",
              "MANIFEST_DUPLICATE_RESOURCE",
              "MANIFEST_SIGNATURE_INVALID",
              "MANIFEST_SCOPE_INVALID",
              "MANIFEST_PATH_INVALID",
              "SNAPSHOT_MISSING",
              "SNAPSHOT_MANIFEST_INVALID",
              "SNAPSHOT_SIGNATURE_INVALID",
              "SNAPSHOT_RESOURCE_INVALID",
              "ACTIVATION_CONFIRMATION_REQUIRED",
              "ROLLBACK_CONFIRMATION_REQUIRED",
              "ROLLBACK_TARGET_MISSING",
              "ROLLBACK_STATE_CHANGED",
              "RESOURCE_STATE_CHANGED",
              "RESOURCE_STATE_BUSY",
              "RECEIPT_SIGNATURE_INVALID",
            ],
          },
        },
      },
      required: ["valid", "reasonCodes"],
    },
    EnforceResourceDiffEntry: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string" },
        kind: { type: "string" },
        path: { type: "string" },
        beforeDigest: { type: ["string", "null"], pattern: "^[a-f0-9]{64}$" },
        afterDigest: { type: ["string", "null"], pattern: "^[a-f0-9]{64}$" },
      },
      required: ["id", "kind", "path"],
    },
    EnforceResourceDiff: {
      type: "object",
      additionalProperties: false,
      properties: {
        added: { type: "array", items: { $ref: "#/components/schemas/EnforceResourceDiffEntry" } },
        removed: { type: "array", items: { $ref: "#/components/schemas/EnforceResourceDiffEntry" } },
        changed: { type: "array", items: { $ref: "#/components/schemas/EnforceResourceDiffEntry" } },
        unchanged: { type: "integer", minimum: 0 },
      },
      required: ["added", "removed", "changed", "unchanged"],
    },
    EnforceResourceVersionRef: {
      type: "object",
      additionalProperties: false,
      properties: {
        manifestId: { type: "string", pattern: "^enforce-resources-[a-f0-9]{16}$" },
        version: { type: "string" },
        resourcesSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        resourceCount: { type: "integer", minimum: 0 },
        createdAt: { type: "string", format: "date-time" },
        ref: { type: "string", description: "Workspace-relative canonical manifest reference" },
      },
      required: ["manifestId", "version", "resourcesSha256", "resourceCount", "createdAt", "ref"],
    },
    EnforceResourceLifecycleStatus: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-11" },
        agentId: { type: "string" },
        state: { type: "string", enum: ["NOT_INITIALIZED", "ACTIVE", "DRIFTED", "BLOCKED"] },
        active: { oneOf: [{ $ref: "#/components/schemas/EnforceResourceVersionRef" }, { type: "null" }] },
        previous: { oneOf: [{ $ref: "#/components/schemas/EnforceResourceVersionRef" }, { type: "null" }] },
        rollbackTarget: { oneOf: [{ $ref: "#/components/schemas/EnforceResourceVersionRef" }, { type: "null" }] },
        pendingDiff: { $ref: "#/components/schemas/EnforceResourceDiff" },
        integrity: { $ref: "#/components/schemas/EnforceResourceIntegrity" },
        nextAction: {
          oneOf: [
            {
              type: "object",
              additionalProperties: false,
              properties: { label: { type: "string" }, command: { type: "string" } },
              required: ["label", "command"],
            },
            { type: "null" },
          ],
        },
        claimBoundary: { type: "string" },
      },
      required: ["schemaVersion", "agentId", "state", "active", "previous", "rollbackTarget", "pendingDiff", "integrity", "nextAction", "claimBoundary"],
    },
    EnforceResourceLifecycleStatusResponse: {
      type: "object",
      additionalProperties: false,
      properties: {
        ok: { type: "boolean", const: true },
        data: { $ref: "#/components/schemas/EnforceResourceLifecycleStatus" },
      },
      required: ["ok", "data"],
    },
    EnforceResourceVerificationResponse: {
      type: "object",
      additionalProperties: false,
      properties: {
        ok: { type: "boolean", const: true },
        data: {
          type: "object",
          additionalProperties: false,
          properties: {
            valid: { type: "boolean" },
            manifestPath: { type: "string" },
            expectedManifestId: { type: "string" },
            currentManifestId: { type: "string" },
            diff: { $ref: "#/components/schemas/EnforceResourceDiff" },
            signature: { type: "object" },
            integrity: { $ref: "#/components/schemas/EnforceResourceIntegrity" },
          },
          required: ["valid", "manifestPath", "expectedManifestId", "currentManifestId", "diff", "signature", "integrity"],
        },
      },
      required: ["ok", "data"],
    },
    EnforceResourceApplyRequest: {
      type: "object",
      additionalProperties: false,
      properties: {
        agentId: { type: "string" },
        manifestPath: { type: "string", description: "Workspace-relative canonical baseline reference" },
        dryRun: { type: "boolean", default: true },
        force: { type: "boolean", default: false, description: "Cannot bypass signature, scope, path, schema, hash, or snapshot integrity" },
        confirmManifestId: { type: "string", pattern: "^enforce-resources-[a-f0-9]{16}$", description: "Required when dryRun is false; must equal the preview currentManifestId" },
      },
    },
    EnforceResourceRollbackRequest: {
      type: "object",
      additionalProperties: false,
      properties: {
        agentId: { type: "string" },
        manifestPath: { type: "string", description: "Workspace-relative canonical signed snapshot reference" },
        resource: { type: "string" },
        apply: { type: "boolean", default: false },
        includeImmutable: { type: "boolean", default: false },
        confirmManifestId: { type: "string", pattern: "^enforce-resources-[a-f0-9]{16}$", description: "Required when apply is true; must equal the selected targetManifestId" },
      },
    },
    EnforceResourceMutationResponse: {
      type: "object",
      additionalProperties: false,
      properties: {
        ok: { type: "boolean", const: true },
        data: { type: "object", description: "Bounded activation preview/result or rollback preview/result" },
      },
      required: ["ok", "data"],
    },
    ControlSimulationRequest: {
      type: "object",
      additionalProperties: false,
      properties: {
        controlId: { type: "string", minLength: 1, maxLength: 100, description: "Control ID returned by amc policy controls" },
        content: { type: "string", minLength: 1, maxLength: 250000, description: "Runtime Firewall input; transient and never returned or recorded" },
        direction: { type: "string", enum: ["request", "response"] },
        agentId: { type: "string", minLength: 1, maxLength: 200 },
        riskTier: { type: "string", enum: ["low", "med", "high", "critical"] },
        requestedMode: { type: "string", enum: ["SIMULATE", "EXECUTE"] },
        hasExecTicket: { type: "boolean" },
      },
      required: ["controlId"],
    },
    ControlSimulationCondition: {
      type: "object",
      additionalProperties: false,
      properties: {
        conditionId: { type: "string" },
        label: { type: "string" },
        passed: { type: ["boolean", "null"] },
        actual: { type: ["string", "number", "boolean", "null"] },
        expected: { type: ["string", "number", "boolean", "null"] },
        reason: { type: "string" },
      },
      required: ["conditionId", "label", "passed", "actual", "expected", "reason"],
    },
    ControlSimulation: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-11" },
        simulatedAt: { type: "string", format: "date-time" },
        familyId: { type: "string", enum: ["runtime-traffic", "action-policy", "approval-policy"] },
        controlId: { type: "string" },
        label: { type: "string" },
        sourceIntegrity: { type: "string", enum: ["trusted", "uninitialized", "invalid"] },
        evaluator: { type: "string", enum: ["runtime-firewall", "action-policy", "approval-policy"] },
        evaluatorParity: { type: "string", const: "production" },
        outcome: { type: "string", enum: ["observe", "warn", "block", "execute", "simulate", "deny", "require_approval", "allow"] },
        matched: { type: "boolean" },
        matchedRuleIds: { type: "array", items: { type: "string" } },
        matchedControlIds: { type: "array", items: { type: "string" } },
        conditions: { type: "array", items: { $ref: "#/components/schemas/ControlSimulationCondition" } },
        reasons: { type: "array", items: { type: "string" } },
        inputSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        simulationOnly: { type: "boolean", const: true },
        recorded: { type: "boolean", const: false },
        proofEligible: { type: "boolean", const: false },
        failClosed: { type: "boolean" },
      },
      required: [
        "schemaVersion", "simulatedAt", "familyId", "controlId", "label", "sourceIntegrity", "evaluator",
        "evaluatorParity", "outcome", "matched", "matchedRuleIds", "matchedControlIds", "conditions", "reasons",
        "inputSha256", "simulationOnly", "recorded", "proofEligible", "failClosed",
      ],
    },
    ControlSimulationResponse: {
      type: "object",
      additionalProperties: false,
      properties: {
        ok: { type: "boolean", const: true },
        data: { $ref: "#/components/schemas/ControlSimulation" },
      },
      required: ["ok", "data"],
    },
    HooksResponse: { type:"object", required:["ok","data"], properties:{
      ok:{type:"boolean",const:true}, data:{type:"object",required:["checkedTs","hooks"],properties:{
        checkedTs:{type:"integer"}, hooks:{type:"array",items:{$ref:"#/components/schemas/HookHealth"}}}} } },
    McpServersResponse: {type:"object",required:["ok","data"],properties:{
      ok:{type:"boolean",const:true},data:{type:"object",required:["servers","problems","ready","waiting"],properties:{
        ready:{type:"array",items:{type:"object",required:["id","name","what","wants","url","keys","page","looked"]}},
        waiting:{type:"object",required:["look","folder"],properties:{look:{type:"integer",description:"How many saved programs wait for a look in this folder."},
          folder:{type:["integer","null"],description:"How many the file .mcp.json of this folder names that AMC does not have yet. Null: AMC has not read the file."}}},
        servers:{type:"array",items:{type:"object",required:["id","scope","transport","reviewed","signatureValid","tools","kinds","state","use","sha256","path","runs","keys"],properties:{
          id:{type:"string"}, scope:{type:"string",enum:["user","project"]},transport:{type:"string",enum:["stdio","streamable-http"]},
          reviewed:{type:"boolean"},signatureValid:{type:["boolean","null"]},tools:{type:"array",items:{type:"string"}},
          kinds:{type:"array",items:{type:"string"}}, use:{type:"string",enum:["on","must","off","nowhere","unknown"]},
          sha256:{type:"string"}, path:{type:"string"}, runs:{type:"string"}, keys:{type:"array",items:{type:"string"}}, signedIn:{type:"boolean"}, pages:{type:"boolean"},
          state:{type:"string",enum:["unreviewed","not-here","not-trusted","changed","reviewed"]} }}},
        problems:{type:"array",items:{type:"object",required:["id","scope","reasonCode"],properties:{
          id:{type:["string","null"]},scope:{type:"string"},reasonCode:{type:"string"}}}}
      }}} },
    HookHealth: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-13" },
        provider: { type: "string", enum: ["claude-code", "gemini-cli", "pi", "codex"] },
        agentId: { type: ["string", "null"] },
        mode: { type: ["string", "null"], enum: ["observe", "control", null] },
        status: { type: "string", enum: ["not_installed", "awaiting_first_event", "observed", "fail_closed"] },
        failClosed: { type: "boolean" },
        reasonCodes: {
          type: "array",
          items: {
            type: "string",
            enum: [
              "HOOK_NOT_INSTALLED", "HOOK_INSTALLATION_DRIFTED", "HOOK_INSTALLATION_EXPIRED",
              "HOOK_INSTALLATION_INVALID", "HOOK_EVENT_NOT_OBSERVED", "HOOK_EVENT_METADATA_INVALID",
              "HOOK_EVIDENCE_INTEGRITY_FAILED", "HOOK_EVIDENCE_UNAVAILABLE",
            ],
          },
        },
        installation: {
          type: "object",
          additionalProperties: false,
          properties: {
            state: { type: "string", enum: ["not-installed", "installed", "drifted", "expired", "invalid"] },
            configOwned: { type: "boolean" },
            manifestValid: { type: "boolean" },
            leaseValid: { type: "boolean" },
            expiresAt: { type: ["string", "null"], format: "date-time" },
          },
          required: ["state", "configOwned", "manifestValid", "leaseValid", "expiresAt"],
        },
        evidence: {
          type: "object",
          additionalProperties: false,
          properties: {
            state: { type: "string", enum: ["missing", "verified", "invalid", "unavailable"] },
            eventCount: { type: "integer", minimum: 0 },
            lastEvent: {
              type: ["object", "null"],
              additionalProperties: false,
              properties: {
                eventId: { type: "string" },
                eventHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
                eventType: { type: "string", enum: ["action.requested", "action.completed", "action.failed", "action.denied"] },
                actionId: { type: "string" },
                observedAt: { type: "string", format: "date-time" },
                receiptId: { type: "string" },
                receiptSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
                integrity: { type: "string", const: "verified" },
              },
              required: ["eventId", "eventHash", "eventType", "actionId", "observedAt", "receiptId", "receiptSha256", "integrity"],
            },
          },
          required: ["state", "eventCount", "lastEvent"],
        },
        repairCommands: { type: "array", items: { type: "string" } },
        derivedDiagnostic: { type: "boolean", const: true },
        recorded: { type: "boolean", const: false },
        proofEligible: { type: "boolean", const: false },
        claimBoundary: { type: "string" },
      },
      required: [
        "schemaVersion", "provider", "agentId", "mode", "status", "failClosed", "reasonCodes",
        "installation", "evidence", "repairCommands", "derivedDiagnostic", "recorded", "proofEligible", "claimBoundary",
      ],
    },
    HookHealthResponse: {
      type: "object",
      additionalProperties: false,
      properties: {
        ok: { type: "boolean", const: true },
        data: { $ref: "#/components/schemas/HookHealth" },
      },
      required: ["ok", "data"],
    },
    HookActionLifecycleResponse: {
      type: "object",
      additionalProperties: false,
      properties: {
        ok: { type: "boolean", const: true },
        data: {
          type: "object",
          additionalProperties: false,
          properties: {
            schemaVersion: { type: "string", const: "2026-07-12" },
            agentId: { type: "string" },
            actionId: { type: "string" },
            provider: { type: ["string", "null"], enum: ["claude-code", "gemini-cli", null] },
            status: { type: "string", enum: ["requested", "awaiting_terminal", "completed", "failed", "denied", "steered", "fail_closed"] },
            valid: { type: "boolean" },
            failClosed: { type: "boolean" },
            reasonCodes: { type: "array", items: { type: "string" } },
            phases: {
              type: "object",
              additionalProperties: false,
              properties: {
                requested: {
                  type: "object",
                  nullable: true,
                  additionalProperties: false,
                  description: "Receipt-bound provider action request phase, or null when the request is missing.",
                  properties: {
                    eventId: { type: "string" },
                    eventHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
                    receiptId: { type: "string" },
                    receiptSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
                    observedAt: { type: "string", format: "date-time" },
                    type: { type: "string", const: "action.requested" },
                  },
                  required: ["eventId", "eventHash", "receiptId", "receiptSha256", "observedAt", "type"],
                },
                decision: {
                  type: "object",
                  nullable: true,
                  additionalProperties: false,
                  properties: {
                    eventId: { type: "string" },
                    eventHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
                    receiptId: { type: "string" },
                    receiptSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
                    observedAt: { type: "string", format: "date-time" },
                    decision: { type: "string", enum: ["allow", "deny", "ask"] },
                    requestedDecision: { type: "string", enum: ["allow", "deny", "ask", "steer"] },
                    effectiveOutcome: { type: "string", enum: ["allow", "deny", "ask", "steer"] },
                    providerMapping: { type: "string", enum: ["native", "corrective_deny", "fail_closed_deny"] },
                  },
                  required: [
                    "eventId", "eventHash", "receiptId", "receiptSha256", "observedAt",
                    "decision", "requestedDecision", "effectiveOutcome", "providerMapping",
                  ],
                },
                terminal: {
                  type: "object",
                  nullable: true,
                  additionalProperties: false,
                  description: "Receipt-bound provider terminal phase, or null when the current call was blocked or remains unresolved.",
                  properties: {
                    eventId: { type: "string" },
                    eventHash: { type: "string", pattern: "^[a-f0-9]{64}$" },
                    receiptId: { type: "string" },
                    receiptSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
                    observedAt: { type: "string", format: "date-time" },
                    type: { type: "string", enum: ["action.completed", "action.failed", "action.denied"] },
                    status: {
                      oneOf: [
                        { type: "string", enum: ["success", "failure", "timeout", "cancelled"] },
                        { type: "null" },
                      ],
                    },
                  },
                  required: ["eventId", "eventHash", "receiptId", "receiptSha256", "observedAt", "type", "status"],
                },
              },
              required: ["requested", "decision", "terminal"],
            },
            evidenceEventIds: { type: "array", items: { type: "string" } }, receiptIds: { type: "array", items: { type: "string" } },
            authorizationMismatch: { type: ["boolean", "null"] }, observationConflict: { type: "boolean" }, observationNotRecorded: { enum: ["rate-limited", null] },
            rawProviderPayloadStored: { type: "boolean", const: false },
            claimBoundary: { type: "string" },
          },
          required: ["schemaVersion", "agentId", "actionId", "provider", "status", "valid", "failClosed", "reasonCodes", "phases", "evidenceEventIds", "receiptIds", "rawProviderPayloadStored", "claimBoundary"],
        },
      },
      required: ["ok", "data"],
    },
    EvidenceReadiness: {
      type: "object",
      properties: {
        schemaVersion: { type: "string", const: "2026-07-10" },
        status: { type: "string", enum: ["READY", "LIMITED", "INSUFFICIENT_EVIDENCE", "UNVERIFIED"] },
        claimEligible: { type: "boolean" },
        label: { type: "string" },
        reasonCodes: { type: "array", items: { type: "string" } },
        claimBoundary: { type: "string" },
        nextStep: { type: "string" },
        thresholds: {
          type: "object",
          properties: {
            readyIntegrity: { type: "number", const: 0.6 },
            insufficientIntegrityBelow: { type: "number", const: 0.4 },
          },
          required: ["readyIntegrity", "insufficientIntegrityBelow"],
        },
      },
      required: ["schemaVersion", "status", "claimEligible", "label", "reasonCodes", "claimBoundary", "nextStep", "thresholds"],
    },
    DiagnosticReport: {
      type: "object",
      properties: {
        runId: { type: "string" },
        agentId: { type: "string" },
        status: { type: "string", enum: ["VALID", "INVALID", "UNSIGNED"], description: "Artifact status, not evidence sufficiency." },
        verificationPassed: { type: "boolean" },
        integrityIndex: { type: "number" },
        trustLabel: { type: "string" },
        evidenceCoverage: { type: "number" },
        evidenceReadiness: { $ref: "#/components/schemas/EvidenceReadiness" },
      },
      required: ["runId", "agentId", "status", "verificationPassed", "integrityIndex", "trustLabel", "evidenceCoverage", "evidenceReadiness"],
      additionalProperties: true,
    },
    StudioAgentList: {
      type: "object", required: ["agents"],
      properties: { agents: { type: "array", items: { type: "object", required: ["id"],
        properties: { id: { type: "string" }, agentTokenScopes: { type: "array", items: { type: "string" } } }
      } } }
    },
    StudioDiagnosticResult: {
      type: "object", required: ["agentId", "runId", "integrityIndex", "trustLabel"],
      properties: {
        agentId: { type: "string" }, runId: { type: "string" }, measuredScores: { type: "object" },
        integrityIndex: { type: "number" }, trustLabel: { type: "string" }
      }
    },
    AssuranceRunRequest: assuranceRequest,

    StudioAssuranceResult: {
      type: "object", required: ["run"], properties: { run: { type: "object" } }
    },
    StudioGraphBuild: {
      type: "object", required: ["graph"], properties: { graph: { $ref: "#/components/schemas/CgxGraphResponse" } }
    },

    ScoreEvidenceDrilldownResponse: {
      type: "object",
      properties: {
        state: { type: "string", enum: ["ready", "empty", "error"] },
        agentId: { type: "string" },
        runId: { type: "string" },
        questionId: { type: "string" },
        surfaces: { type: "array", items: { type: "string", enum: ["Score", "Shield", "Watch"] } },
        sourceArtifacts: { type: "array", items: { type: "object" } },
        evidencePreview: { type: "object" },
        scorableStudioDrilldownPreview: { type: "array", items: { type: "object" } },
        obsStudioDrilldownPreview: { type: "array", items: { type: "object" } },
        failClosed: { type: "boolean" },
        replayable: { type: "boolean" },
      },
      required: ["state", "agentId", "runId", "questionId", "surfaces", "sourceArtifacts", "evidencePreview", "scorableStudioDrilldownPreview", "obsStudioDrilldownPreview", "failClosed", "replayable"],
    },
    RunHistoryResponse: {
      type: "object",
      properties: {
        agentId: { type: "string", description: "The current agent whose history follows." },
        runs: { type: "array", items: { type: "object" } },
      },
      required: ["runs"],
    },
    CgxGraphResponse: {
      type: ["object", "null"],
      properties: {
        nodes: { type: "array", items: { type: "object" } },
        edges: { type: "array", items: { type: "object" } },
      },
      required: ["nodes", "edges"],
    },
    LeaseToken: {
      type: "object",
      properties: {
        leaseId: { type: "string", pattern: "^lease_[0-9a-f]{32}$" },
        lease: { type: "string", description: "Private bearer token" },
        issuedTs: { type: "integer" }, expiresTs: { type: "integer" },
        agentId: { type: "string" }
      },
      required: ["leaseId", "lease", "agentId", "issuedTs", "expiresTs"]
    },
    LeaseRevocationResponse: {
      type: "object", properties: {
        leaseId: { type: "string" },
        auditWarning: { type: "string", enum: ["RECEIPT_UNAVAILABLE"], description: "Access ended but Studio could not confirm the separate audit receipt." }
      }, required: ["leaseId"]
    },

    ToolContextServer: {
      type: "object",
      additionalProperties: false,
      properties: {
        serverIdentity: { type: "string", pattern: "^mcp-server:[a-f0-9]{64}$" },
        id: { type: "string", minLength: 1, maxLength: 160 },
        name: { type: "string", minLength: 1, maxLength: 160 },
        version: { type: ["string", "null"] },
        transport: { type: ["string", "null"], enum: ["stdio", "streamable-http", "sse", "http", null] }
      },
      required: ["serverIdentity", "id", "name", "version", "transport"]
    },
    ToolContextTool: {
      type: "object",
      additionalProperties: false,
      properties: {
        toolIdentity: { type: "string", pattern: "^tool:(native|mcp):[a-f0-9]{64}$" },
        name: { type: "string" },
        kind: { type: "string", enum: ["native", "mcp"] },
        actionClass: { type: "string", enum: ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"] },
        requireExecTicket: { type: "boolean" },
        serverIdentity: { type: ["string", "null"], pattern: "^mcp-server:[a-f0-9]{64}$" }
      },
      required: ["toolIdentity", "name", "kind", "actionClass", "requireExecTicket", "serverIdentity"]
    },
    ToolContextGroup: {
      type: "object",
      additionalProperties: false,
      properties: {
        groupIdentity: { type: "string" },
        kind: { type: "string", enum: ["native", "mcp-server"] },
        label: { type: "string" },
        server: { oneOf: [{ $ref: "#/components/schemas/ToolContextServer" }, { type: "null" }] },
        tools: { type: "array", items: { $ref: "#/components/schemas/ToolContextTool" } }
      },
      required: ["groupIdentity", "kind", "label", "server", "tools"]
    },
    ToolContextProjection: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-13" },
        authority: {
          type: "object",
          additionalProperties: false,
          properties: {
            kind: { type: "string", const: "signed-toolhub-config" },
            configSha256: { type: ["string", "null"], pattern: "^[a-f0-9]{64}$" }
          },
          required: ["kind", "configSha256"]
        },
        integrity: {
          type: "object",
          additionalProperties: false,
          properties: {
            status: { type: "string", enum: ["trusted", "untrusted"] },
            signatureValid: { type: "boolean" },
            reasonCodes: {
              type: "array",
              items: {
                type: "string",
                enum: [
                  "TOOL_CONTEXT_CONFIG_MISSING",
                  "TOOL_CONTEXT_SIGNATURE_MISSING",
                  "TOOL_CONTEXT_SIGNATURE_INVALID",
                  "TOOL_CONTEXT_SCHEMA_INVALID",
                  "TOOL_CONTEXT_DUPLICATE_TOOL_NAME",
                  "TOOL_CONTEXT_DUPLICATE_IDENTITY",
                  "TOOL_CONTEXT_SERVER_METADATA_CONFLICT"
                ]
              }
            }
          },
          required: ["status", "signatureValid", "reasonCodes"]
        },
        groups: { type: "array", items: { $ref: "#/components/schemas/ToolContextGroup" } },
        tools: { type: "array", items: { $ref: "#/components/schemas/ToolContextTool" } },
        total: { type: "integer", minimum: 0 },
        derivedView: { type: "boolean", const: true },
        recorded: { type: "boolean", const: false },
        proofEligible: { type: "boolean", const: false },
        claimBoundary: { type: "string" }
      },
      required: ["schemaVersion", "authority", "integrity", "groups", "tools", "total", "derivedView", "recorded", "proofEligible", "claimBoundary"]
    },
    ApprovalListResponse: {
      type: "object",
      additionalProperties: false,
      properties: {
        schemaVersion: { type: "string", const: "2026-07-13" },
        agentId: { type: "string" },
        filters: { $ref: "#/components/schemas/ApprovalActivityFilters" },
        integrity: { $ref: "#/components/schemas/ApprovalActivityIntegrity" },
        totalMatched: { type: "integer", minimum: 0 },
        returned: { type: "integer", minimum: 0 },
        truncated: { type: "boolean" },
        requests: { type: "array", items: { $ref: "#/components/schemas/ApprovalInboxSummary" } },
        derivedView: { type: "boolean", const: true },
        recorded: { type: "boolean", const: false },
        proofEligible: { type: "boolean", const: false },
        claimBoundary: { type: "string" },
      },
      required: ["schemaVersion", "agentId", "filters", "integrity", "totalMatched", "returned", "truncated", "requests", "derivedView", "recorded", "proofEligible", "claimBoundary"],
    },
    ApprovalActivityFilters: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: ["string", "null"] },
        status: { type: ["string", "null"], enum: ["PENDING", "QUORUM_MET", "DENIED", "EXPIRED", "CANCELLED", "CONSUMED", null] },
        actionClass: { type: ["string", "null"], enum: ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY", null] },
        riskTier: { type: ["string", "null"], enum: ["low", "medium", "high", "critical", null] },
        effectiveMode: { type: ["string", "null"], enum: ["SIMULATE", "EXECUTE", null] },
        createdAfterTs: { type: ["integer", "null"] },
        createdBeforeTs: { type: ["integer", "null"] },
        order: { type: "string", enum: ["newest", "oldest"] },
        limit: { type: "integer", minimum: 1, maximum: 200 },
      },
      required: ["query", "status", "actionClass", "riskTier", "effectiveMode", "createdAfterTs", "createdBeforeTs", "order", "limit"],
    },
    ApprovalActivityIntegrity: {
      type: "object",
      additionalProperties: false,
      properties: {
        valid: { type: "boolean" },
        reasonCodes: { type: "array", items: { type: "string" } },
        scannedRequests: { type: "integer", minimum: 0 },
        trustedRequests: { type: "integer", minimum: 0 },
        scannedDecisions: { type: "integer", minimum: 0 },
        scannedConsumptions: { type: "integer", minimum: 0 },
      },
      required: ["valid", "reasonCodes", "scannedRequests", "trustedRequests", "scannedDecisions", "scannedConsumptions"],
    },
    ApprovalIntegrityState: {
      type: "object",
      additionalProperties: false,
      properties: {
        valid: { type: "boolean" },
        reasonCode: { type: ["string", "null"] },
      },
      required: ["valid", "reasonCode"],
    },
    ApprovalInboxSummary: {
      type: "object",
      additionalProperties: false,
      properties: {
        planReview: { type: "string", const: "project", description: "Review on the signed project declaration. The general inbox cannot decide this request." },
        schemaVersion: { type: "string", const: "2026-07-11" },
        approvalRequestId: { type: "string" },
        requestDigestSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        requestBindingDigestSha256: { type: "string", pattern: "^[a-f0-9]{64}$", description: "Stable binding for A4 project approvals." },
        agentId: { type: "string" },
        actionClass: { type: "string", enum: ["READ_ONLY", "WRITE_LOW", "WRITE_HIGH", "DEPLOY", "SECURITY", "FINANCIAL", "NETWORK_EXTERNAL", "DATA_EXPORT", "IDENTITY"] },
        riskTier: { type: "string", enum: ["low", "medium", "high", "critical"] },
        requestedMode: { type: "string", enum: ["SIMULATE", "EXECUTE"] },
        effectiveMode: { type: "string", enum: ["SIMULATE", "EXECUTE"] },
        createdTs: { type: "integer" },
        expiresTs: { type: "integer" },
        status: { type: "string", enum: ["PENDING", "QUORUM_MET", "DENIED", "EXPIRED", "CANCELLED", "CONSUMED"] },
        quorum: {
          type: "object",
          additionalProperties: false,
          properties: {
            required: { type: "integer", minimum: 0 },
            received: { type: "integer", minimum: 0 },
            status: { type: "string", enum: ["PENDING", "QUORUM_MET", "DENIED", "EXPIRED", "CANCELLED", "CONSUMED"] },
          },
          required: ["required", "received", "status"],
        },
        decisionCount: { type: "integer", minimum: 0 },
        requestIntegrity: { $ref: "#/components/schemas/ApprovalIntegrityState" },
        chainIntegrity: { $ref: "#/components/schemas/ApprovalIntegrityState" },
        contextIntegrity: { $ref: "#/components/schemas/ApprovalIntegrityState" },
        executionReady: { type: "boolean" },
      },
      required: ["schemaVersion", "approvalRequestId", "requestDigestSha256", "agentId", "actionClass", "riskTier", "requestedMode", "effectiveMode", "createdTs", "expiresTs", "status", "quorum", "decisionCount", "requestIntegrity", "chainIntegrity", "contextIntegrity", "executionReady"],
    },
    ApprovalDetailResponse: {
      type: "object",
      properties: {
        request: { type: "object" }, requestDigestSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
        requestBindingDigestSha256: { type: "string", pattern: "^[a-f0-9]{64}$", description: "Stable binding for A4 project approvals." },
        decisions: { type: "array", items: { type: "object" } },
        quorum: { type: "object" },
        status: { type: "string" },
        requestIntegrity: { type: "object" },
        chainIntegrity: { type: "object" },
        contextIntegrity: { type: "object" },
        executionReady: { type: "boolean" },
        earlierNo: { type: "object", properties: { by: { type: "string" }, at: { type: "integer" } }, required: ["by", "at"], description: "Present when somebody said no to this same step earlier in this chat." },
        chatYes: { type: "boolean", const: true, description: "Present when one yes may cover this step for the whole chat." },
        chatCommands: { type: "boolean", const: true, description: "Present beside chatYes when one yes of yours may cover the commands of this chat." },
        needsName: { type: "boolean", const: true, description: "Present when the command makes a commit in your own chat and Git would not know your name. GET /settings/commit-name reads the name to offer." },
        gitAbove: { type: "boolean", const: true, description: "Present when Git begins in a folder above this one, so this step of Git would fail in the fence." },
        needsSites: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } }, required: ["id", "title"], additionalProperties: false, description: "Present when the command needs a group of web sites that the fence closes." },
        looks: { type: "boolean", const: true, description: "Present beside chatYes when the command only looks at the folder, so one signed rule may cover all commands of this kind." },
        smallChanges: { type: "string", enum: ["yes", "owner"], description: "Present when one yes may cover every small change of this chat. owner: once you, an owner, allow it for this folder." }, ...approvalOutcomeProperties
      },
      required: ["request", "decisions", "quorum", "status", "requestIntegrity", "chainIntegrity", "contextIntegrity", "executionReady"],
    },
    DecisionResponse: { type: "object",
      properties: {
        signature: { type: "object", properties: { signatureId: { type: "string" }, manifestation: { type: "string" } } },
        approval: { type: "object" },
        approvalDelivery: { type: "object" }, ...approvalOutcomeProperties, ...chatYesProperties
      },
      required: ["approval", "approvalDelivery"],
    },
    ApprovalCancelResponse: {
      type: "object",
      properties: {
        request: { type: "object" },
        approvalDelivery: { type: "object" },
      },
      required: ["request", "approvalDelivery"],
    },
    PluginListResponse: {
      type: "object",
      properties: {
        items: { type: "array", items: { type: "object" } }, lockSignatureValid: { type: "boolean" }, loader: { type: "object" }
      },
      required: ["items", "lockSignatureValid", "loader"]
    },
    ForecastResponse: {
      type: "object",
      properties: { v: { const: 1 }, generatedTs: { type: "integer" }, scope: { type: "object" }, status: { type: "string" } },
      required: ["scope", "generatedTs"]
    },
  };
}

function gatewayEndpoints(): Record<string, Record<string, OpenApiOperation>> {
  return {
    "/openai/v1/chat/completions": {
      post: {
        summary: "Send a chat completion through the default OpenAI Gateway route",
        tags: ["Gateway"],
        description: "Use the Gateway listener. Its port, provider prefix and upstream can change in your workspace configuration. " +
          "A live request can incur provider charges. Use a scoped AMC lease and keep provider credentials on the server.",
        servers: [{ url: "http://127.0.0.1:3210" }],
        parameters: [{ name: "x-amc-agent-id", in: "header", required: false, schema: { type: "string" } }],
        security: [{ gatewayLease: [] }, { leaseToken: [] }],
        requestBody: {
          required: true,
          content: { "application/json": { schema: {
            type: "object", required: ["model", "messages"], properties: {
              model: { type: "string" }, messages: { type: "array", items: { type: "object" } }
            }
          } } }
        },
        responses: {
          "200": { description: "Proxied provider response", content: { "application/json": { schema: { type: "object" } } } },
          "401": errJson("Invalid or missing lease"),
          "403": errJson("Scope or route denied"),
        },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Full spec generator
// ---------------------------------------------------------------------------

/**
 * Generate a comprehensive OpenAPI 3.1 spec covering Studio, Bridge, and Gateway.
 */
export function generateFullOpenApiSpec(): OpenApiSpec {
  const bridgeSpec = generateBridgeOpenApiSpec();

  const allPaths = {
    ...bridgeSpec.paths,
    ...runtimeOperations(),
    ...evidenceOperations(),
    ...assuranceOperations(),
    ...sourceOperations(),
    ...adapterOperations(),
    ...assuranceRunOperations(),
    ...firstApprovalOperations(),
    ...rulesOperations(),
    ...incidentRecordOperations(),
    ...benchmarkOperations(),
    ...trustClaimOperations(),
    ...privacyDemoOperations(),
    ...consoleReportOperations(),
    ...resourceOperations(),
    ...profileOperations(),
    ...pluginOperations(),
    ...reviewOperations(),
    ...driftOperations(),
    ...signInOperations(),
    ...hostOperations(),
    ...localControlOperations(),
    ...accountAndApprovalOperations(),
    ...assessmentControls(),
    ...scoreOperations(),
    ...toolControls(),
    ...traceControls(),
    ...complianceReadOperations(),
    ...auditOperations(),
    ...promptAndProofOperations(),
    ...reportControlOperations(),
    ...fleetControlOperations(),
    ...metricControlOperations(),
    ...orgControlOperations(),
    ...improvementControlOperations(),
    ...studioEntryOperations(),
    ...governanceOperations(),
    ...marketplaceOperations(),
    ...studioEndpoints(),
    ...experimentRunEndpoints(),
    ...gatewayEndpoints(),
    ...studioExtensionPaths(),
  };
  const allSchemas = {
    ...bridgeSpec.components.schemas,
    ...studioSchemas(),
    ...studioExtensionSchemas(),
    ...claimOpenApiSchemas(),
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "AMC — Agent Maturity Compass API",
      version: bridgeSpec.info.version,
      description:
        "Full API reference for the AMC Studio server, Bridge proxy, and Gateway. " +
        "Includes endpoints for diagnostics, assurance, CGX, leases, approvals, " +
        "plugins, forecasting, and provider proxying.",
    },
    paths: addWorkspaceAliases(withClaimResponses(withClaimResponses(allPaths, API_RESULT_ROUTES, true, true), STUDIO_RESULT_ROUTES, false)),
    components: {
      schemas: allSchemas,
      securitySchemes: {
        eventSignature: { type: "apiKey", in: "header", name: "x-amc-signature",
          description: "HMAC-SHA256 of the request body as 64 hexadecimal digits, optionally prefixed with sha256=." },
        eventSignatureAlt: { type: "apiKey", in: "header", name: "x-amc-hmac-sha256",
          description: "Alternate signature header used when x-amc-signature is absent or empty." },
        adminToken: {
          type: "apiKey",
          in: "header",
          name: "x-amc-admin-token",
          description: "Bootstrap admin token for full Studio access",
        },
        agentToken: {
          type: "apiKey",
          in: "header",
          name: "x-amc-agent-token",
          description: "Agent-specific access token. A regulated profile requires a lease and rejects a static token even when paired with a lease.",
        },
        oidcState: {
          type: "apiKey", in: "cookie", name: "amc_oidc_state",
          description: "Short-lived cookie that binds the identity response to the initiating browser."
        },
        ownerChallenge: {
          type: "apiKey", in: "cookie", name: "amc_owner_check",
          description: "Temporary cookie for a pending password sign-in. It cannot authorize a session."
        },
        identityCookie: {
          type: "apiKey", in: "cookie", name: "amc_session",
          description: "Host identity session. Use the cookie name configured by the host."
        },
        legacyHostCookie: {
          type: "apiKey", in: "cookie", name: "amc_host_session",
          description: "Host session for a host without an identity configuration."
        },
        sessionCookie: {
          type: "apiKey",
          in: "cookie",
          name: "amc_session",
          description: "Console session cookie (RBAC). Studio sets amc_session_ and ten letters that stand for the folder. It still reads amc_session of an older version.",
        },
        gatewayLease: { type: "apiKey", in: "header", name: "x-amc-lease",
          description: "AMC lease for the selected agent, model and Gateway route." },
        workflowLease: { type: "apiKey", in: "header", name: "x-amc-lease",
          description: "Dedicated event permission bound to one signed workflow." },
        leaseToken: {
          type: "http",
          scheme: "bearer",
          description: "Signed lease for scoped agent access",
        },
      },
    } as OpenApiSpec["components"] & { securitySchemes: Record<string, unknown> },
  };
}

/**
 * Render the spec as YAML.
 */
export function renderOpenApiYaml(): string {
  return YAML.stringify(generateFullOpenApiSpec(), { lineWidth: 120, aliasDuplicateObjects: false });
}

// The document describes the build. No cookies, tokens or workspace data enter this cache.
let studioYaml: string | undefined;
export function studioApiDocument(): string {
  return studioYaml ??= renderOpenApiYaml();
}

/**
 * CLI handler for `amc openapi-generate`.
 */
export function openapiGenerateCli(options: { out?: string }): { path: string | null; spec: OpenApiSpec } {
  const spec = generateFullOpenApiSpec();

  if (options.out) {
    try {
      mkdirSync(dirname(options.out), { recursive: true });
    } catch {
      // ignore
    }

    if (options.out.endsWith(".yaml") || options.out.endsWith(".yml")) {
      writeFileSync(options.out, renderOpenApiYaml(), "utf8");
    } else {
      writeFileSync(options.out, JSON.stringify(spec, null, 2), "utf8");
    }
    return { path: options.out, spec };
  }

  return { path: null, spec };
}
