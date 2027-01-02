// Publish the native Studio contract and the A4 Forge routes (P1-57) into the public OpenAPI 3.0 document.
// Run after building: node scripts/update-native-task-openapi.mjs [--check]
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { amcVersion } from "../dist/version.js";
import { generateFullOpenApiSpec } from "../dist/studio/openapi.js";
import { resolveListenPolicy } from "../dist/studio/listenPolicy.js";
import { nativeTaskEndpoints, nativeTaskSchemas } from "../dist/studio/nativeTaskOpenapi.js";
import { projectTraceEndpoints, projectTraceSchemas } from "../dist/studio/projectTraceOpenapi.js";
import { experimentRunEndpoints } from "../dist/studio/trialCoordinationOpenapi.js";
import { a4Endpoints, a4Schemas } from "../dist/studio/a4Openapi.js";
import { scoreOperations } from "../dist/studio/scoreOpenapi.js";
import { diagnosticOperations } from "../dist/studio/assessmentOpenapi.js";
import { STUDIO_RESULT_ROUTES } from "../dist/studio/studioClaimOutput.js";
import { profileOperations } from "../dist/studio/profileOpenapi.js";
import { assuranceRunOperations, firstApprovalOperations } from "../dist/studio/workflowOpenapi.js";
import { sourceOperations } from "../dist/studio/sourceOpenapi.js";
import { API_RESULT_ROUTES, withClaimResponses } from "../dist/api/resultRouteRegistry.js";

function schema30(value) {
  if (Array.isArray(value)) return value.map(schema30);
  if (!value || typeof value !== "object") return value;
  const result = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, schema30(child)]));
  // OpenAPI 3.0 uses a boolean on the sibling bound. Preserve the tightest JSON Schema limit.
  for (const [bound, exclusive] of [["minimum", "exclusiveMinimum"], ["maximum", "exclusiveMaximum"]]) {
    const value = result[exclusive];
    if (typeof value !== "number") continue;
    const inclusive = result[bound];
    if (typeof inclusive === "number" && (bound === "minimum" ? inclusive > value : inclusive < value)) {
      delete result[exclusive];
    } else {
      result[bound] = value;
      result[exclusive] = true;
    }
  }
  if (Array.isArray(result.type)) {
    const types = result.type.filter(type => type !== "null");
    if (types.length !== 1 || !result.type.includes("null")) throw new Error("Unsupported OpenAPI type union");
    result.type = types[0];
    result.nullable = true;
  }
  if (Object.hasOwn(result, "const")) {
    result.enum = [result.const];
    delete result.const;
  }
  // Keep null as a distinct choice when a response can also be a value such as "locked".
  if (result.anyOf?.some(branch => branch.type === "null")) {
    result.anyOf = result.anyOf.map(branch => branch.type === "null"
      ? { type: "object", nullable: true, enum: [null] } : branch);
  }
  if (result.oneOf?.some(branch => branch.type === "null")) {
    const branches = result.oneOf.filter(branch => branch.type !== "null");
    if (branches.length !== 1) throw new Error("Unsupported nullable OpenAPI union");
    if (typeof branches[0].$ref === "string") {
      // OpenAPI 3.0 ignores siblings of $ref, and nullable only applies to a
      // type in the same schema. Keep the referenced constraints and represent
      // null with a separate branch whose enum excludes every object value.
      // https://spec.openapis.org/oas/v3.0.3.html#schema-object
      result.oneOf = [branches[0], { type: "object", nullable: true, enum: [null] }];
    } else {
      if (!branches[0].type) throw new Error("Unsupported nullable OpenAPI union");
      delete result.oneOf;
      Object.assign(result, branches[0], { nullable: true });
    }
  }
  return result;
}

const authNames = { adminToken: "amcAdminToken", sessionCookie: "amcSessionCookie", workflowLease: "amcWorkflowLease" };
const publicPaths = (endpoints) => Object.fromEntries(Object.entries(endpoints).map(([path, methods]) => [
  path.replace(/^\/api\//, "/"),
  Object.fromEntries(Object.entries(methods).map(([method, operation]) => [method, {
    ...schema30(operation),
    security: operation.security.map(requirement => Object.fromEntries(Object.entries(requirement).map(([name, scopes]) => {
      if (!authNames[name]) throw new Error(`Unknown native security scheme: ${name}`);
      return [authNames[name], scopes];
    })))
  }]))
]));
const paths = publicPaths(nativeTaskEndpoints());
const projectTracePaths = publicPaths(projectTraceEndpoints());
// A4 result routes reference ClaimResult exactly as the generated spec does (one claim per result).
const a4Paths = publicPaths(withClaimResponses(a4Endpoints(), API_RESULT_ROUTES, true));

function publishBlock(source, kind, value, indent, insert, label = "NATIVE TASK") {
  const start = `${" ".repeat(indent)}# BEGIN GENERATED ${label} ${kind}\n`;
  const end = `${" ".repeat(indent)}# END GENERATED ${label} ${kind}\n`;
  const block = start + YAML.stringify(value, { lineWidth: 110 }).split("\n").filter(Boolean)
    .map(line => " ".repeat(indent) + line).join("\n") + "\n" + end;
  const from = source.indexOf(start);
  if (from < 0) {
    if (source.includes(end)) throw new Error(`Unpaired ${label} ${kind} marker`);
    return insert(source, block);
  }
  const to = source.indexOf(end, from + start.length);
  if (to < 0 || source.indexOf(start, from + start.length) >= 0) throw new Error(`Invalid ${label} ${kind} markers`);
  return source.slice(0, from) + block + source.slice(to + end.length);
}

const path = fileURLToPath(new URL("../website/openapi.yaml", import.meta.url));
const original = readFileSync(path, "utf8");
const { apiPort } = resolveListenPolicy({ env: {}, hostMode: false });
if (amcVersion === "unknown" || original.match(/^  version: .+$/gm)?.length !== 1) throw new Error("Missing API package version");
const versioned = original
  .replace(/^  version: .+$/m, () => `  version: ${amcVersion}`)
  .replace(/^( +- url:\s+(["']?)http:\/\/(?:localhost|127\.0\.0\.1):)\d+(?=(?:\/api)?\2[ \t]*(?:#.*)?$)/gm,
    (_, prefix) => prefix + apiPort);
const document = YAML.parse(versioned);
if (document.info.version !== amcVersion || document.servers[0].url !== `http://localhost:${apiPort}/api`) {
  throw new Error("Review the public API header and Studio server configuration");
}
if (document.openapi !== "3.0.3") throw new Error("Review the native publisher for the new public OpenAPI version");
const insertSchemas = (source, block) => {
  if (!source.includes("\ntags:\n")) throw new Error("Missing public schema insertion boundary");
  return source.replace("\ntags:\n", `\n${block}\ntags:\n`);
};
const appendPaths = (source, block) => {
  if (Object.keys(document).at(-1) !== "paths") throw new Error("Public paths must be the final section");
  return source.trimEnd() + "\n" + block;
};
let output = publishBlock(versioned, "SCHEMAS", schema30(nativeTaskSchemas()), 4, insertSchemas);
output = publishBlock(output, "PATHS", paths, 2, appendPaths);
output = publishBlock(output, "SCHEMAS", schema30(a4Schemas()), 4, insertSchemas, "A4");
output = publishBlock(output, "PATHS", a4Paths, 2, appendPaths, "A4");
output = publishBlock(output, "SCHEMAS", schema30(projectTraceSchemas()), 4, insertSchemas, "PROJECT TRACE");
output = publishBlock(output, "PATHS", projectTracePaths, 2, appendPaths, "PROJECT TRACE");
// Studio serves this legacy submission route at its origin root. Most published endpoints use /api.
const experimentServers = document.servers.map(server => {
  if (!server.url.endsWith("/api")) throw new Error("Review the Studio experiment route base URL");
  return { ...server, url: server.url.slice(0, -4) };
});
const experimentPaths = publicPaths(experimentRunEndpoints());
for (const item of Object.values(experimentPaths)) item.servers = experimentServers;
output = publishBlock(output, "PATHS", experimentPaths, 2, appendPaths, "EXPERIMENT RUN");
const diagnostics = publicPaths(withClaimResponses(diagnosticOperations(), STUDIO_RESULT_ROUTES, false));
for (const item of Object.values(diagnostics)) item.servers = experimentServers;
output = publishBlock(output, "PATHS", diagnostics, 2, appendPaths, "DIAGNOSTIC");

// Use Studio's response schemas, role checks and claim labels for clients of the chat and recovery pages.
const studio = generateFullOpenApiSpec().paths;
const workspacePaths = publicPaths({
  "/auth/me": studio["/auth/me"],
  "/passport/verify": studio["/passport/verify"],
  "/api/v1/policy/allowed-ais": { get: studio["/api/v1/policy/allowed-ais"].get },
  "/api/v1/policy/ai-rules": { get: studio["/api/v1/policy/ai-rules"].get },
  ...Object.fromEntries([
    "/api/v1/console/house-rules", "/api/v1/chats/terminal", "/api/v1/chats/terminal/{session}",
    "/api/v1/chats/search", "/api/v1/copies/work", "/api/v1/copies/take-over", "/api/v1/keeping/copies",
    "/api/v1/keeping/copies/try", "/api/v1/keeping/copies/plan", "/api/v1/keeping/copies/plan/end"
  ].map(route => [route, studio[route]]))
});
for (const route of ["/auth/me", "/passport/verify"]) workspacePaths[route].servers = experimentServers;
output = publishBlock(output, "PATHS", workspacePaths, 2, appendPaths, "WORKSPACE");

// Keep these paths in their original sections and retain the public report envelope.
const scores = publicPaths(withClaimResponses(scoreOperations(), API_RESULT_ROUTES, true));
scores["/assurance/run"] = publicPaths({ "/assurance/run": studio["/assurance/run"] })["/assurance/run"];
Object.assign(scores["/assurance/run"].post, { tags: ["assurance"], servers: experimentServers }); // beside the other assurance requests
for (const [route, methods] of Object.entries(scores)) {
  for (const operation of Object.values(methods)) {
    const schema = operation.responses["200"]?.content?.["application/json"]?.schema;
    if (schema?.allOf?.[0]?.properties?.data?.$ref === "#/components/schemas/DiagnosticReport") {
      schema.allOf[0] = { $ref: "#/components/schemas/DiagnosticReportResponse" };
    }
  }
  const start = output.indexOf(`\n  ${route}:\n`);
  const end = output.indexOf("\n\n", start + 1);
  if (start < 0 || end < 0) throw new Error("Missing public path boundary for " + route);
  const block = YAML.stringify({ [route]: methods }, { lineWidth: 110 }).trimEnd().split("\n").map(line => "  " + line).join("\n");
  output = output.slice(0, start + 1) + block + output.slice(end);
}
// P0-23: every registered result route is in the public document. Routes the hand-written part does not describe are
// published as claim-labelled stubs; this block's own earlier output does not count as described.
const RESULT_LABEL = "RESULT ROUTE", resultBegin = `  # BEGIN GENERATED ${RESULT_LABEL} PATHS\n`;
const previousStart = original.indexOf(resultBegin), previousEnd = original.indexOf(`  # END GENERATED ${RESULT_LABEL} PATHS\n`);
const previous = previousStart < 0 ? {} : YAML.parse(original.slice(previousStart + resultBegin.length, previousEnd)
  .split("\n").map(line => line.slice(2)).join("\n")) ?? {};
const shapeOf = (route) => route.replace(/^\/api(?=\/v1\/)/, "").replace(/:\w+|\{[^}]+\}/g, "{}");
const described = new Set(Object.keys(document.paths).filter(key => !Object.hasOwn(previous, key)).map(shapeOf));
const missingResultRoutes = API_RESULT_ROUTES.filter(route => !described.has(shapeOf(route.path)));
const resultPaths = Object.fromEntries(Object.entries(withClaimResponses({}, missingResultRoutes, true, true))
  .map(([path, methods]) => [path.replace(/^\/api\//, "/"), schema30(methods)]));
// Keep the signed observation inputs and read-only history together in both documents.
Object.assign(resultPaths, publicPaths(withClaimResponses({ ...sourceOperations(), ...profileOperations(), ...assuranceRunOperations() }, API_RESULT_ROUTES, true)));
Object.assign(resultPaths, publicPaths(firstApprovalOperations()));
output = publishBlock(output, "PATHS", resultPaths, 2, appendPaths, RESULT_LABEL);
const proofHeaders = paths["/v1/native-tasks"].post.parameters.filter(parameter => parameter.in === "header");
for (const action of ["decide", "cancel"]) {
  output = publishBlock(output, `APPROVAL ${action.toUpperCase()} HEADERS`, proofHeaders, 8, (source, block) => {
    const boundary = `\n  /approvals/requests/{id}/${action}:\n`;
    const start = source.indexOf(boundary);
    if (start < 0) throw new Error(`Missing approval ${action} operation`);
    const end = source.indexOf("\n  /", start + boundary.length);
    const section = source.slice(start, end < 0 ? undefined : end);
    const id = "        - { name: id, in: path, required: true, schema: { type: string } }\n";
    if (!section.includes(id)) throw new Error(`Missing approval ${action} parameter insertion boundary`);
    return source.slice(0, start) + section.replace(id, id + block) + (end < 0 ? "" : source.slice(end));
  });
}
if (process.argv.includes("--check")) {
  if (output !== original) throw new Error("Public native task contract is stale; run the publisher after building");
} else if (output !== original) {
  writeFileSync(path, output);
}
