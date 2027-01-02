import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import YAML from "yaml";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import type { Paths } from "../src/studio/protectedOpenapi.js";

const site = YAML.parse(readFileSync("website/openapi.yaml", "utf8")) as { paths: Paths };

for (const [name, paths, base] of [
  ["Studio", generateFullOpenApiSpec().paths, "/api/v1"], ["website", site.paths, "/v1"]
] as const) {
  test(name + " explains when an agent is needed and how history counts runs", () => {
    for (const [verb, route] of [
      ["post", "/score/run"], ["post", "/score/formal-spec"], ["post", "/score/adversarial"],
      ["get", "/score/latest"], ["get", "/score/runs"], ["get", "/score/history"],
      ["get", "/evidence/gaps"], ["post", "/bom/generate"], ["post", "/diagnostic/run"], ["get", "/diagnostic/auto-answer"]
    ] as const) {
      const path = route.startsWith("/diagnostic") ? route : base + route;
      const operation = paths[path]?.[verb];
      expect(operation, path).toHaveProperty(["responses", "409", "content", "application/json", "schema", "properties", "code", "enum"], ["AGENT_NOT_NAMED"]);
      expect(JSON.stringify(operation), path).toMatch(/AMC_AGENT_ID.*amc agent use.*only agent/);
    }
    const history = paths[base + "/score/history"]?.get;
    const data = ["responses", "200", "content", "application/json", "schema", "allOf", 0, "properties", "data"];
    expect(history).toHaveProperty([...data, "required"], expect.arrayContaining(["agentId", "runs", "total"]));
    expect(history).toHaveProperty([...data, "required"], expect.not.arrayContaining(["withoutReport"]));
    expect(history).toHaveProperty([...data, "properties", "withoutReport"], expect.objectContaining({
      type: "array", items: { type: "string" }
    }));
    for (const path of ["/score/compare", "/score/report", "/score/report/{runId}", "/score/run/{runId}", "/bom/generate"]) {
      expect(JSON.stringify(paths[base + path]), path).toContain("A run ID needs no agent");
    }
  });
}
