import { expect, test } from "vitest";
import { DataPipelineBot } from "../src/agents/dataPipelineBot.js";
import { parseDSLRule } from "../src/enforce/safetyDSL.js";
import { renderTemplate } from "../src/enforce/templateEngine.js";
import { normalizeAgentId } from "../src/fleet/paths.js";
import { getGrafanaConfig } from "../src/observability/platformConfigs.js";

test("separates long runs of whitespace from conditions and values", async () => {
  const gap = " ".repeat(30_000);
  const rule = parseDSLRule('WHEN a ==' + gap + '1' + gap + 'AND b < 3 THEN LOG WITH "ok"');
  expect(rule).toMatchObject({ conditions: [{ field: "a", value: 1 }, { field: "b", value: 3 }] });
  expect(parseDSLRule("WHEN a" + gap + "b")).toHaveProperty("error");
  const result = await new DataPipelineBot().run({ data: [{ a: 1 }, { a: 2 }], transforms: ["filter:a>" + gap + "1"] });
  expect(result.data).toEqual([{ a: 2 }]);
});

test("keeps incomplete template text literal and checks the next complete variable", () => {
  const tail = "{{".repeat(30_000);
  expect(renderTemplate("{{bad} {{name}}" + tail, { name: "<ok>" }).rendered).toBe("{{bad} &lt;ok&gt;" + tail);
  expect(renderTemplate("{{bad} {{constructor}}", {}).blocked).toBe(true);
  expect(renderTemplate("{{toString}}", {}).rendered).toBe("{{toString}}");
});

test("removes only edge separators", () => {
  const middle = "-".repeat(30_000);
  expect(normalizeAgentId("--A" + middle + "B--")).toBe("a" + middle + "b");
  const endpoint = "https://metrics.invalid/" + "/".repeat(30_000) + "v1";
  expect(getGrafanaConfig({ endpoint: endpoint + "///", instanceId: "1", apiKey: "test" })).toMatchObject({ targets: [{ endpoint }] });
});
