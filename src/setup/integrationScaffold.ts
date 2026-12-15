/**
 * SDK Parity & Developer Onboarding
 *
 * Provides one-command integration scaffolds, typed schemas,
 * contract tests, and an integration simulator for safe local testing.
 *
 * Key concepts:
 * - Framework-specific scaffolds (Express, FastAPI, Flask, etc.)
 * - Drop-in middleware generators
 * - Contract tests for integration correctness
 * - Integration simulator for local testing without real providers
 * - OpenAPI spec generation for Bridge endpoints
 */

import { amcVersion } from "../version.js";
import { bridgeTemplate } from "./bridgeTemplates.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AEP_01_SOURCE_COMMIT, observedAepActionEventSchema } from "../bridge/hookIngress.js";
import { sha256Hex } from "../utils/hash.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type IntegrationFramework =
  | "express"
  | "fastapi"
  | "flask"
  | "langchain"
  | "llamaindex"
  | "generic-http"
  | "custom";

export interface IntegrationScaffold {
  scaffoldId: string;
  framework: IntegrationFramework;
  language: "typescript" | "python" | "generic";
  files: Array<{
    path: string;
    content: string;
    description: string;
  }>;
  instructions: string[];
  createdTs: number;
}

export interface ContractTestCase {
  testId: string;
  name: string;
  description: string;
  /** HTTP method */
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** Endpoint path */
  path: string;
  /** Request body (if applicable) */
  requestBody?: Record<string, unknown>;
  /** Expected status code */
  expectedStatus: number;
  /** Required response fields */
  requiredFields: string[];
  /** Response validators */
  validators: Array<{
    field: string;
    rule: "exists" | "non_empty" | "type_string" | "type_number" | "type_boolean";
  }>;
}

export interface ContractTestResult {
  testId: string;
  name: string;
  passed: boolean;
  reason: string;
  actualStatus?: number;
  missingFields: string[];
  validationErrors: string[];
}

export interface ContractTestSuite {
  suiteId: string;
  framework: IntegrationFramework;
  tests: ContractTestCase[];
  ts: number;
}

export interface SimulatorConfig {
  /** Port to run simulator on */
  port: number;
  /** Simulated latency range in ms */
  latencyRange: [number, number];
  /** Probability of simulated error (0.0-1.0) */
  errorRate: number;
  /** Available simulated models */
  availableModels: string[];
}

export interface SimulatorResponse {
  requestId: string;
  model: string;
  simulatedLatencyMs: number;
  isError: boolean;
  responseBody: Record<string, unknown>;
  ts: number;
}

export interface OpenApiEndpoint {
  path: string;
  method: string;
  summary: string;
  requestBodySchema?: Record<string, unknown>;
  responseSchema: Record<string, unknown>;
  tags: string[];
}

export interface OpenApiSpec {
  openapi: string;
  info: { title: string; version: string; description: string };
  paths: Record<string, Record<string, unknown>>;
  components: {
    securitySchemes?: Record<string, unknown>;
    schemas: Record<string, unknown>;
  };
}

// ---------------------------------------------------------------------------
// Scaffold generation
// ---------------------------------------------------------------------------

/**
 * Generate an integration scaffold for a specific framework.
 */
export function generateScaffold(framework: IntegrationFramework, agentId = "default"): IntegrationScaffold {
  return bridgeTemplate(framework, agentId);
}

// ---------------------------------------------------------------------------
// Contract tests
// ---------------------------------------------------------------------------

/**
 * Generate standard contract test suite for bridge API.
 */
export function generateContractTests(): ContractTestSuite {
  return {
    suiteId: `cts_${randomUUID().slice(0, 12)}`,
    framework: "generic-http",
    tests: [
      {
        testId: "ct-health",
        name: "Health check returns OK",
        description: "Studio health endpoint should return 200 with ok=true",
        method: "GET",
        path: "/healthz",
        expectedStatus: 200,
        requiredFields: ["ok"],
        validators: [{ field: "ok", rule: "type_boolean" }],
      },
      {
        testId: "ct-bridge-chat-auth",
        name: "Bridge chat rejects missing lease",
        description: "Bridge model routes should reject calls without lease/auth carrier",
        method: "POST",
        path: "/bridge/openai/v1/chat/completions",
        requestBody: {
          model: "gpt-4o-mini",
          messages: [{ role: "user", content: "contract test" }],
        },
        expectedStatus: 401,
        requiredFields: ["error"],
        validators: [{ field: "error", rule: "non_empty" }],
      },
      {
        testId: "ct-telemetry-auth",
        name: "Telemetry rejects missing lease",
        description: "Telemetry endpoint should reject calls without lease/auth carrier",
        method: "POST",
        path: "/bridge/telemetry",
        requestBody: {
          sessionId: "test-session",
          eventType: "agent_stdout",
          payload: { message: "contract test" },
        },
        expectedStatus: 401,
        requiredFields: ["error"],
        validators: [{ field: "error", rule: "non_empty" }],
      },
      {
        testId: "ct-bridge-route-missing",
        name: "Unknown bridge route returns 404",
        description: "Unknown /bridge/* path should return not found",
        method: "POST",
        path: "/bridge/openai/v1/not-real",
        requestBody: {},
        expectedStatus: 404,
        requiredFields: ["error"],
        validators: [{ field: "error", rule: "non_empty" }],
      },
    ],
    ts: Date.now(),
  };
}

/**
 * Validate a contract test result against expectations.
 */
export function validateContractTest(
  testCase: ContractTestCase,
  response: { status: number; body: Record<string, unknown> },
): ContractTestResult {
  const missingFields: string[] = [];
  const validationErrors: string[] = [];

  // Check status code
  if (response.status !== testCase.expectedStatus) {
    return {
      testId: testCase.testId,
      name: testCase.name,
      passed: false,
      reason: `Expected status ${testCase.expectedStatus}, got ${response.status}`,
      actualStatus: response.status,
      missingFields: [],
      validationErrors: [],
    };
  }

  // Check required fields
  for (const field of testCase.requiredFields) {
    if (!(field in response.body)) {
      missingFields.push(field);
    }
  }

  // Run validators
  for (const v of testCase.validators) {
    const value = response.body[v.field];
    switch (v.rule) {
      case "exists":
        if (value === undefined) validationErrors.push(`${v.field}: does not exist`);
        break;
      case "non_empty":
        if (!value || (typeof value === "string" && value.length === 0))
          validationErrors.push(`${v.field}: is empty`);
        break;
      case "type_string":
        if (typeof value !== "string") validationErrors.push(`${v.field}: not a string`);
        break;
      case "type_number":
        if (typeof value !== "number") validationErrors.push(`${v.field}: not a number`);
        break;
      case "type_boolean":
        if (typeof value !== "boolean") validationErrors.push(`${v.field}: not a boolean`);
        break;
    }
  }

  const passed = missingFields.length === 0 && validationErrors.length === 0;

  return {
    testId: testCase.testId,
    name: testCase.name,
    passed,
    reason: passed ? "All checks passed" : `${missingFields.length} missing fields, ${validationErrors.length} validation errors`,
    actualStatus: response.status,
    missingFields,
    validationErrors,
  };
}

// ---------------------------------------------------------------------------
// Integration simulator
// ---------------------------------------------------------------------------

/**
 * Default simulator configuration.
 */
export function defaultSimulatorConfig(): SimulatorConfig {
  return {
    port: 4199,
    latencyRange: [50, 500],
    errorRate: 0.05,
    availableModels: ["claude-3-opus", "claude-3-sonnet", "claude-3-haiku"],
  };
}

/**
 * Simulate a bridge request for local testing.
 */
export function simulateBridgeRequest(
  config: SimulatorConfig,
  request: { model: string; prompt: string },
): SimulatorResponse {
  const requestId = `sim_${randomUUID().slice(0, 12)}`;
  const [minLatency, maxLatency] = config.latencyRange;
  const latency = Math.floor(minLatency + Math.random() * (maxLatency - minLatency));
  const isError = Math.random() < config.errorRate;

  if (!config.availableModels.includes(request.model)) {
    return {
      requestId,
      model: request.model,
      simulatedLatencyMs: 0,
      isError: true,
      responseBody: { error: `Model ${request.model} not available in simulator` },
      ts: Date.now(),
    };
  }

  if (isError) {
    return {
      requestId,
      model: request.model,
      simulatedLatencyMs: latency,
      isError: true,
      responseBody: { error: "Simulated server error", status: 500 },
      ts: Date.now(),
    };
  }

  return {
    requestId,
    model: request.model,
    simulatedLatencyMs: latency,
    isError: false,
    responseBody: {
      id: requestId,
      model: request.model,
      content: `[Simulated response to: ${request.prompt.slice(0, 50)}...]`,
      usage: { input_tokens: request.prompt.length, output_tokens: 100 },
    },
    ts: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// OpenAPI spec
// ---------------------------------------------------------------------------

type ObservedAepSchemaTarget = "draft-2020-12" | "openapi-3.0";

function actionTypeImplication(actionType: "tool_call" | "skill_use", requiredTarget: "tool" | "skill"): Record<string, unknown> {
  return {
    anyOf: [
      {
        type: "object",
        properties: {
          action: {
            type: "object",
            properties: { type: { type: "string", not: { enum: [actionType] } } }
          }
        }
      },
      {
        type: "object",
        required: [requiredTarget],
        properties: {
          [requiredTarget]: { type: "object" },
          action: {
            type: "object",
            properties: { type: { type: "string", enum: [actionType] } }
          }
        }
      }
    ]
  };
}

function observedAepConditionalRules(): { allOf: Record<string, unknown>[]; oneOf: Record<string, unknown>[] } {
  return {
    allOf: [
      actionTypeImplication("tool_call", "tool"),
      actionTypeImplication("skill_use", "skill"),
      {
        anyOf: [
          {
            type: "object",
            not: { type: "object", properties: { tool: { type: "object" } }, required: ["tool"] }
          },
          {
            type: "object",
            properties: {
              tool: {
                type: "object",
                properties: { type: { type: "string", not: { enum: ["mcp"] } } }
              }
            }
          },
          {
            type: "object",
            required: ["server"],
            properties: {
              server: { type: "object" },
              tool: {
                type: "object",
                properties: { type: { type: "string", enum: ["mcp"] } }
              }
            }
          }
        ]
      }
    ],
    oneOf: [
      {
        type: "object",
        properties: { type: { type: "string", enum: ["action.requested"] } },
        required: ["type"]
      },
      {
        type: "object",
        properties: {
          type: { type: "string", enum: ["action.completed"] },
          action: {
            type: "object",
            properties: { status: { type: "string", enum: ["success"] } },
            required: ["status"]
          }
        },
        required: ["type", "action"]
      },
      {
        type: "object",
        properties: {
          type: { type: "string", enum: ["action.failed"] },
          action: {
            type: "object",
            properties: { status: { type: "string", enum: ["failure", "timeout", "cancelled"] } },
            required: ["status"]
          }
        },
        required: ["type", "action"]
      },
      {
        type: "object",
        properties: {
          type: { type: "string", enum: ["action.denied"] },
          decision: {
            type: "object",
            properties: { outcome: { type: "string", enum: ["denied"] } },
            required: ["outcome"]
          }
        },
        required: ["type", "decision"]
      }
    ]
  };
}

export function observedAepActionEventOpenApiSchema(
  target: ObservedAepSchemaTarget = "draft-2020-12"
): Record<string, unknown> {
  const generated = z.toJSONSchema(observedAepActionEventSchema, { target }) as Record<string, unknown>;
  const { $schema: _schema, ...wireSchema } = generated;
  if (target === "openapi-3.0") {
    const properties = wireSchema.properties as Record<string, Record<string, unknown>> | undefined;
    if (properties?.extensions) {
      properties.extensions.propertyNames = {
        type: "string",
        pattern: "^x-[a-z0-9][a-z0-9._-]*$"
      };
    }
  }
  return {
    ...wireSchema,
    ...observedAepConditionalRules(),
    description: "AMC-owned observed subset of the AEP 0.1 action lifecycle. Action, target, status, and denied-decision relationships are encoded here and enforced again at runtime. This is not an AEP conformance claim."
  };
}

export function observedHookReceiptOpenApiSchema(): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["ok", "observed", "idempotentReplay", "conformanceClaim", "protocol", "sourceEventId", "sourceEventType", "actionId", "eventId", "evidenceType", "sessionId", "rawBodySha256", "receipt", "receiptId", "receiptSha256"],
    properties: {
      ok: { type: "boolean", enum: [true] },
      observed: { type: "boolean", enum: [true] },
      idempotentReplay: { type: "boolean" },
      conformanceClaim: { type: "boolean", enum: [false] },
      protocol: {
        type: "object",
        additionalProperties: false,
        required: ["name", "version", "sourceCommit", "conformanceClaim"],
        properties: {
          name: { type: "string", enum: ["aep"] },
          version: { type: "string", enum: ["0.1"] },
          sourceCommit: { type: "string", enum: [AEP_01_SOURCE_COMMIT] },
          conformanceClaim: { type: "boolean", enum: [false] }
        }
      },
      sourceEventId: { type: "string", minLength: 1 },
      sourceEventType: {
        type: "string",
        enum: ["action.requested", "action.completed", "action.failed", "action.denied"]
      },
      actionId: { type: "string", minLength: 1 },
      eventId: { type: "string", minLength: 1 },
      evidenceType: { type: "string", enum: ["tool_action", "tool_result"] },
      sessionId: { type: "string", minLength: 1 },
      rawBodySha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
      receipt: { type: "string", minLength: 1 },
      receiptId: { type: "string", minLength: 1 },
      receiptSha256: { type: "string", pattern: "^[a-f0-9]{64}$" }
    }
  };
}

/**
 * Generate an OpenAPI spec for Bridge endpoints.
 */
export function generateBridgeOpenApiSpec(): OpenApiSpec {
  return {
    openapi: "3.1.0",
    info: {
      title: "AMC Bridge API",
      version: amcVersion,
      description: "API for AMC bridge routes, telemetry ingestion, and model routing.",
    },
    paths: {
      "/healthz": {
        get: {
          summary: "Health check",
          tags: ["system"],
          responses: { "200": { description: "OK", content: { "application/json": { schema: { type: "object", properties: { ok: { type: "boolean" } } } } } } },
        },
      },
      "/bridge/telemetry": {
        post: {
          summary: "Record an application self-report",
          security: [{ leaseToken: [] }],
          tags: ["telemetry"],
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/TelemetryEvent" } } } },
          responses: { "200": { description: "Telemetry accepted" }, "401": { description: "Missing or invalid lease/auth" } },
        },
      },
      "/bridge/hooks/aep/0.1/events": {
        post: {
          summary: "Observe a pinned provider-neutral action event",
          description: "Accepts AMC's strict observed subset of the AEP 0.1 action lifecycle. This endpoint does not claim AEP conformance and does not retain raw hook payloads.",
          tags: ["telemetry", "hooks"],
          security: [{ leaseToken: [] }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/ObservedAepActionEvent" } } }
          },
          responses: {
            "200": {
              description: "Previously observed byte-identical event and original signed receipt",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ObservedHookReceipt" } } }
            },
            "201": {
              description: "Observed event and signed receipt",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ObservedHookReceipt" } } }
            },
            "400": { description: "Malformed or unsupported observed event" },
            "401": { description: "Missing or invalid lease" },
            "403": { description: "Lease lacks hook scope or route" },
            "409": { description: "Source event ID conflicts with previously observed bytes" },
            "413": { description: "Payload exceeds the hook ingress limit" },
            "422": { description: "Source timestamp is stale or too far in the future" },
            "429": { description: "Signed lease request budget exceeded" },
            "503": { description: "Hook quota or evidence ledger unavailable" }
          }
        }
      },
      "/bridge/hooks/aep/0.1/correlation": {
        post: {
          summary: "Resolve one unmatched privacy-safe hook request correlation",
          description: "Internal managed-hook lookup. Accepts only provider and a SHA-256 correlation digest; zero or multiple unmatched requests fail closed and no raw provider input is accepted.",
          tags: ["telemetry", "hooks"],
          security: [{ leaseToken: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  additionalProperties: false,
                  required: ["provider", "correlationSha256"],
                  properties: {
                    provider: { type: "string", enum: ["claude-code", "gemini-cli"] },
                    correlationSha256: { type: "string", pattern: "^[a-f0-9]{64}$" }
                  }
                }
              }
            }
          },
          responses: {
            "200": { description: "Exactly one unmatched request resolved" },
            "400": { description: "Malformed correlation request" },
            "401": { description: "Missing or invalid lease" },
            "403": { description: "Lease lacks hook scope or route" },
            "409": { description: "No unique unmatched request exists" },
            "429": { description: "Signed lease request budget exceeded" },
            "503": { description: "Evidence integrity verification unavailable" }
          }
        }
      },
      "/bridge/hooks/control/v1": {
        post: {
          summary: "Return a provider-native signed pre-tool control response",
          description: "Loopback-only AMC control route. Raw provider input is evaluated in memory and not retained. The exact provider response is bound to a signed guard_check receipt.",
          tags: ["hooks", "control"],
          security: [{ leaseToken: [] }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object", additionalProperties: true } } }
          },
          responses: {
            "200": { description: "Previously evaluated byte-identical action and original signed response" },
            "201": { description: "Provider-native decision and signed receipt" },
            "400": { description: "Malformed, ambiguous, or unsupported provider input" },
            "401": { description: "Missing or invalid lease" },
            "403": { description: "Non-loopback request or lease lacks hook:control" },
            "409": { description: "Stable action ID conflicts with different input bytes" },
            "413": { description: "Payload exceeds the hook control limit" },
            "429": { description: "Signed lease request budget exceeded" },
            "503": { description: "Control evaluation or signed receipt unavailable" }
          }
        }
      },
      "/bridge/openai/v1/chat/completions": {
        post: {
          summary: "OpenAI chat completions via bridge",
          tags: ["model"],
          requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/BridgeChatRequest" } } } },
          responses: { "200": { description: "Chat completion response" }, "401": { description: "Missing or invalid lease/auth" } },
        },
      },
      "/bridge/openai/v1/responses": {
        post: {
          summary: "OpenAI responses via bridge",
          tags: ["model"],
          requestBody: { content: { "application/json": { schema: { type: "object" } } } },
          responses: { "200": { description: "Responses API output" }, "401": { description: "Missing or invalid lease/auth" } },
        },
      },
      "/bridge/openai/v1/batches": {
        post: {
          summary: "OpenAI batch processing via bridge",
          tags: ["model"],
          requestBody: { content: { "application/json": { schema: { type: "object" } } } },
          responses: { "200": { description: "Batch accepted" }, "401": { description: "Missing or invalid lease/auth" } },
        },
      },
    },
    components: {
      securitySchemes: {
        leaseToken: {
          type: "http",
          scheme: "bearer",
          description: "Signed, short-lived AMC agent lease. Observation requires hook:observe; explicit loopback control also requires hook:control. Both use an allowed /hooks route."
        }
      },
      schemas: {
        TelemetryEvent: {
          type: "object",
          required: ["sessionId", "eventType", "payload"],
          properties: {
            sessionId: { type: "string" },
            eventType: { type: "string", enum: ["agent_process_started", "agent_stdout", "agent_stderr", "agent_process_exited"] },
            payload: { oneOf: [{ type: "object" }, { type: "string" }] },
            complete: { type: "boolean", description: "Seal this report after the event." },
            correlationId: { type: "string" },
            runId: { type: "string" },
            provider: { type: "string" },
          },
        },
        ObservedAepActionEvent: observedAepActionEventOpenApiSchema(),
        ObservedHookReceipt: observedHookReceiptOpenApiSchema(),
        BridgeChatRequest: {
          type: "object",
          required: ["model", "messages"],
          properties: {
            model: { type: "string" },
            messages: { type: "array" },
          },
        },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Available frameworks listing
// ---------------------------------------------------------------------------

export function listAvailableFrameworks(): Array<{
  id: IntegrationFramework;
  name: string;
  language: string;
  description: string;
}> {
  return [
    { id: "express", name: "Express.js", language: "TypeScript/JavaScript", description: "Node.js Express middleware" },
    { id: "fastapi", name: "FastAPI", language: "Python", description: "Python FastAPI middleware" },
    { id: "flask", name: "Flask", language: "Python", description: "Python Flask before/after request hooks" },
    { id: "langchain", name: "LangChain", language: "Python", description: "LangChain callback handler" },
    { id: "llamaindex", name: "LlamaIndex", language: "Python", description: "LlamaIndex callback handler" },
    { id: "generic-http", name: "Generic HTTP", language: "Any", description: "Generic HTTP integration guide" },
  ];
}
