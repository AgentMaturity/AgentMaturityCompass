import { afterEach, expect, test, vi } from "vitest";
import { runProcess } from "../src/exec/runProcess.js";
import { OutputCollector, SCRUB_PLACEHOLDER } from "../src/exec/outputCollector.js";
import { nativeShellSandboxPolicy } from "../src/sandbox/nativeSandboxPolicy.js";
import { fencedCommandTool, startingToolsConfig } from "../src/setup/startingRules.js";
import { toolsConfigSchema } from "../src/toolhub/toolsSchema.js";
import { folder, removeFolders } from "./helpers/aiRules.js";

afterEach(() => { removeFolders(); vi.unstubAllEnvs(); });

test("signed environment values are private in live and retained command output", async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "signed-command-test");
  vi.stubEnv("SHOP_TOKEN", "blue");
  vi.stubEnv("BUILD_LABEL", "test");
  vi.stubEnv("TEST_REGION", "north-coast");
  const { tools } = startingToolsConfig(), shell = fencedCommandTool();
  const dir = folder(toolsConfigSchema.parse({ tools: { ...tools, version: 4, allowedTools: [...tools.allowedTools, { ...shell,
    nativeSandbox: { ...shell.nativeSandbox, environmentNames: ["SHOP_TOKEN", "BUILD_LABEL", "TEST_REGION"] } }] } }));
  const policy = nativeShellSandboxPolicy(dir, 1_000), live: string[] = [];
  expect(policy.toolNames).toEqual({ SHOP_TOKEN: "blue", BUILD_LABEL: "test", TEST_REGION: "north-coast" });
  const result = await runProcess({ argv: [process.execPath, "-e", "process.stdout.write('blue north-coast, 1 test'); process.stderr.write('blue')"],
    cwd: dir, env: {}, stdin: "ignore", stdout: "capture", stderr: "capture", maxCaptureBytes: 200, graceMs: 100,
    scrubValues: policy.scrubValues ?? [], namedValues: policy.namedValues, onOutput: (_, text) => live.push(text) }).done;
  expect(result.stdout.text).toBe(`${SCRUB_PLACEHOLDER} ${SCRUB_PLACEHOLDER}, 1 test`); // a short value with an ordinary name stays readable
  expect(result.stderr.text).toBe(SCRUB_PLACEHOLDER);
  expect(live.join("")).not.toMatch(/blue|north-coast/);
});

test("a one-letter value keeps a stable mark across output chunks", () => {
  const live: string[] = [], output = new OutputCollector(200, [], text => live.push(text), ["a", "abcdefgh", ""]);
  for (const part of ["a ", "a", " a"]) output.push(Buffer.from(part));
  output.end();
  expect(live.join("")).toBe("█ █ █");
  expect(output.snapshot().text).toBe(live.join(""));
});
