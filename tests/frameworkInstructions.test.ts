import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import { hasBuiltInAdapter } from "../src/adapters/registry.js";

const text = (path: string) => readFileSync(resolve(path), "utf8");

test("the examples use real launcher IDs, model-only profiles and programs present in this checkout", () => {
  const guide = text("examples/frameworks/README.md");
  const examples = Array.from(guide.matchAll(/^amc adapters configure --agent default --adapter ([\w-]+) --route (\/[a-z]+) --model [\w.-]+ --model-only\namc adapters run --agent default --adapter \1 -- (?:node|python3) "\$AMC_EXAMPLES\/([^"]+)"$/gm));
  expect(examples.length).toBe(15);
  expect(new Set(examples.map(([, , , file]) => file)).size).toBe(14);
  for (const [, id, , file] of examples) {
    expect(hasBuiltInAdapter(id!)).toBe(true);
    expect(text("examples/" + file!)).toBeTruthy();
  }
  for (const install of guide.matchAll(/install -r "\$AMC_EXAMPLES\/([^"]+)"/g)) expect(text("examples/" + install[1])).toBeTruthy();
});

test("an adapter launcher is never passed as the executable of wrap, and guide pages distinguish probes from actions", () => {
  for (const dir of ["examples", "docs/adapters"]) {
    for (const path of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (path.split("/").some(part => part === "node_modules" || part.startsWith("."))) continue;
      if (!/\.(?:md|sh|js|py|ts|yaml)$/.test(path)) continue;
      const body = text(join(dir, path));
      expect(body, path).not.toMatch(/\bamc wrap [\w-]+(?:-cli|-python|-node|-sdk|semantic-kernel)\b/);
      if (dir === "docs/adapters") expect(body, path).not.toContain("Status: ✅ Tested");
    }
  }
});

test.each([
  ["crewai-amc-github-actions/run.sh", "crewai-cli"],
  ["langchain-rag-amc/run-python.sh", "langchain-python"],
  ["generic-cli/score-my-agent.sh", "generic-cli"],
  ["openclaw-amc-baseline/run.sh", "openclaw-cli"],
  ["claude-code/setup.sh", "claude-cli"]
])("%s preserves the workspace, launcher failure and argument boundaries", (script, id) => {
  const work = mkdtempSync(join(tmpdir(), "amc-example workspace "));
  try {
    const events = join(work, "calls");
    writeFileSync(join(work, "amc"), `#!/bin/sh
printf '%s\\n' "$PWD" "$@" >> "$EVENTS"
if [ "$2" = configure ]; then exit 0; fi
exit 41
`, { mode: 0o700 });
    const result = spawnSync("/bin/bash", [resolve("examples", script!), "node", "example agent.js", "fixture-private-argument"],
      { cwd: work, encoding: "utf8", env: { PATH: work + ":/usr/bin:/bin", EVENTS: events, VIRTUAL_ENV: work } });
    expect(result.status, result.stderr).toBe(41);
    const calls = text(events);
    expect(calls).toContain(`amc-example workspace ${work.split("amc-example workspace ")[1]}\nadapters\nrun\n--agent\ndefault\n--adapter\n${id}\n--\n`);
    if (id === "generic-cli") expect(calls).toContain("node\nexample agent.js\nfixture-private-argument\n");
    expect(result.stdout + result.stderr).not.toContain("fixture-private-argument");
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
});
