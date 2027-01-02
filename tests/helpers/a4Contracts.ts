import { readFileSync } from "node:fs";
import { Ajv } from "ajv";
import YAML from "yaml";
import { expect } from "vitest";
import { generateFullOpenApiSpec } from "../../src/studio/openapi.js";

export function checkA4Result(body: unknown, path: string, method: "get" | "post") {
  const publicApi = YAML.parse(readFileSync(new URL("../../website/openapi.yaml", import.meta.url), "utf8"));
  for (const [name, spec, base] of [["Studio", generateFullOpenApiSpec(), "/api"], ["public", publicApi, ""]] as const) {
    const key = base + "/v1/a4/projects/{projectId}" + path;
    const schema = spec.paths[key][method].responses["200"].content["application/json"].schema;
    const validate = new Ajv({ strict: false }).compile({ components: spec.components, ...schema });
    expect(validate(body), name + " " + key + " " + JSON.stringify(validate.errors)).toBe(true);
    expect(validate({ ...Object(body), extra: true }), name + " unexpected field").toBe(false);
    expect(validate({ ...Object(body), claimLabel: undefined }), name + " missing claim").toBe(false);
  }
}
