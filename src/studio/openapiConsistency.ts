import type { OpenApiSpec } from "../setup/integrationScaffold.js";
import type { OpenApiOperation } from "./openapiTypes.js";

export interface OpenApiContractIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  path?: string;
  method?: string;
}

function extractPathParams(path: string): string[] {
  const out: string[] = [];
  const matches = path.matchAll(/\{([^}]+)\}/g);
  for (const m of matches) {
    if (m[1]) out.push(m[1]);
  }
  return out;
}

/**
 * Perform lightweight consistency checks against the generated OpenAPI contract.
 */
export function validateOpenApiContractConsistency(spec: OpenApiSpec): OpenApiContractIssue[] {
  const issues: OpenApiContractIssue[] = [];
  const schemas = spec.components?.schemas ?? {};
  const schemaNames = new Set(Object.keys(schemas));

  const json = JSON.stringify(spec);
  const refs = [...json.matchAll(/"\$ref":"#\/components\/schemas\/([^"}]+)"/g)].map((m) => m[1]);
  for (const refName of refs) {
    if (!refName || !schemaNames.has(refName)) {
      issues.push({
        severity: "error",
        code: "missing_schema_ref",
        message: `Schema reference not found: ${String(refName)}`,
      });
    }
  }

  for (const [path, pathItem] of Object.entries(spec.paths)) {
    for (const [method, operationUnknown] of Object.entries(pathItem)) {
      const operation = operationUnknown as OpenApiOperation;
      const pathParams = new Set(extractPathParams(path));
      const declaredParams = new Set(
        (operation.parameters ?? [])
          .filter((p) => p.in === "path")
          .map((p) => String(p.name))
      );

      for (const name of pathParams) {
        if (!declaredParams.has(name)) {
          issues.push({
            severity: "error",
            code: "missing_path_param",
            path,
            method,
            message: `Path parameter '{${name}}' is not declared in operation parameters`,
          });
        }
      }

      if (!operation.responses || Object.keys(operation.responses).length === 0) {
        issues.push({
          severity: "error",
          code: "missing_responses",
          path,
          method,
          message: "Operation must declare at least one response",
        });
      }

      if (operation.security && operation.security.length > 0) {
        const responses = operation.responses ?? {};
        if (!responses["401"] && !responses["403"]) {
          issues.push({
            severity: "warning",
            code: "secured_endpoint_missing_auth_error",
            path,
            method,
            message: "Secured operation should usually document 401 and/or 403 responses",
          });
        }
      }
    }
  }

  return issues;
}
