
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentDriver } from "../src/agent/agentDriver.js";
import { pipelineToolSeam } from "../src/agent/pipelineToolSeam.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { bashTool } from "../src/tools/builtin/bashTool.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { ToolRegistry } from "../src/tools/toolRegistry.js";
import { loopHarness, LOOP_MODEL, LOOP_PROVIDER, textStep, toolStep } from "./helpers/agentLoopHarness.js";
import { expect, test, vi } from "vitest";
import { filesRun, watchOf } from "../src/agent/verifyWatch.js";
import { myChecksView } from "../src/rules/myChecks.js";
import { defaultToolsConfig } from "../src/toolhub/toolsSchema.js";

test.each([
  ["sh check.sh input.csv", ["check.sh"]],
  ["bash -o pipefail ./ci/check", ["ci/check"]],
  ["sh -n check.sh", []],
  ["bash -c 'echo ok' log.txt", []],
  ["./scripts/test.sh 2>log.txt", ["scripts/test.sh"]],
  ["source env.sh && . ./helpers.sh", ["env.sh", "helpers.sh"]],
  ["cd api && python3 run.py input.txt", ["api/run.py"]],
  ["node --require ./a.cjs --import=./b.js main.js data.json", ["a.cjs", "b.js", "main.js"]],
  ["node --check a.js", []],
  ["node -e 'true' test.js", []],
  ["python -m pip install -r deps.txt", []],
  ["python -m pytest -q tests suite/a.py::example", ["tests", "suite/a.py"]],
  ["uv run pytest --junitxml out.xml tests/test_a.py", ["tests/test_a.py"]],
  ["npx vitest run --config v.ts lib api/a.test.ts", ["v.ts", "api/a.test.ts"]],
  ["pnpm jest --config=jest.js src", ["jest.js"]],
  ["node --test a.js b.js", ["a.js", "b.js"]],
  ["bats -r tests", ["tests"]],
  ["cat tests/a.py", []],
  ["sh ../private.sh", []],
  ["/bin/sh /tmp/check", []],
  ["./node_modules/bin/test", []],
  ["sh a.sh && ./a.sh", ["a.sh"]],
] as const)("identifies files run by %s", (command, names) => {
  expect(filesRun(command)).toEqual(names);
});

const checks = [{ id: "unit", title: "Unit", command: "sh unit.sh", timeoutMs: 5000 }];
test("the owner switches comparison on and sees the source of each name", () => {
  expect(watchOf({ checks })).toBeUndefined();
  const watch = { paths: ["schema.json"], tests: ["tests/**"] };
  expect(watchOf({ checks, watch })).toEqual({ paths: watch.paths, tests: ["tests/**", "unit.sh", "unit.sh/**"], commands: ["sh unit.sh"] });
  const config = defaultToolsConfig();
  expect(myChecksView({ ...config, tools: { ...config.tools, afterEdits: { checks, watch } } }).compared).toEqual([
    { name: "schema.json", from: "owner", check: null },
    { name: "tests/**", from: "usual", check: null },
    { name: "unit.sh", from: "check", check: "Unit" }
  ]);
});

test.each(["testsAdded", "testsEdited", "testsDeleted"])("the signed check records %s for the script it runs", async field => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "watch-test-only");
  const command = field === "testsDeleted" ? "rm unit.sh" : "printf 'exit 0' > unit.sh";
  const h = loopHarness({ scripts: [toolStep("change", "bash", JSON.stringify({ command })), textStep("Done.")] });
  try {
    if (field !== "testsAdded") writeFileSync(join(h.dir, "unit.sh"), "exit 1\n");
    initToolsConfig(h.dir, { tools: { ...defaultToolsConfig().tools, version: 3, afterEdits: { checks, watch: { paths: ["unrelated"] } } } });
    const registry = new ToolRegistry();
    registry.define(bashTool());
    const tools = pipelineToolSeam({ registry, pipeline: new ToolPipeline({ workspace: h.dir, registry }), agentId: "default" });
    const driver = new AgentDriver({ session: h.session, llm: h.llm, systemPromptEventId: h.systemPromptEventId, tools,
      route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 256 } } });
    driver.followup("Update the check");
    await driver.whenIdle();
    const rows = h.events().map(event => JSON.parse(event.meta_json) as Record<string, unknown>);
    expect(rows.filter(row => row.kind === "native-verification-changed")).toEqual([
      expect.objectContaining({ [field]: 1, complete: true, turn: 1, watchedEdited: 0 })
    ]);
  } finally {
    h.finish();
    h.session.disposeWithoutClosing();
    rmSync(h.dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
}, 60_000);
