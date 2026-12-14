import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

const read = (file: string) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");

describe("security checks for pull requests", () => {
  it("decides every install script without widening permission to run code", () => {
    const workspace = YAML.parse(read("pnpm-workspace.yaml"));
    expect(workspace.onlyBuiltDependencies).toEqual(["better-sqlite3", "esbuild", "pkcs11js"]);
    expect(workspace.ignoredBuiltDependencies).toEqual(["@google/genai", "protobufjs"]);
  });
  it("runs all four jobs on each PR without access to deployment credentials", () => {
    const raw = read(".github/workflows/security-gates.yml");
    const { on, jobs, permissions } = YAML.parse(raw);
    expect(on.pull_request).toEqual({});
    expect(on.pull_request_target).toBeUndefined();
    expect(permissions).toEqual({ contents: "read" });
    expect(raw).not.toMatch(/secrets\.|continue-on-error|pull_request_target/);
    expect(Object.keys(jobs).sort()).toEqual(["codeql", "dependency-review", "security-controls", "secret-scan"].sort());
    for (const [id, job] of Object.entries(jobs) as [string, { if?: string; steps: {if?: string; uses?: string; with?: Record<string,unknown>}[] }][]) {
      expect(job.if).toEqual(id === "dependency-review" ? "github.event_name == 'pull_request'" : undefined);
      for (const step of job.steps) {
        expect(step.if).toBeUndefined();
        if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
        if (step.uses?.startsWith("actions/checkout@")) expect(step.with?.["persist-credentials"]).toBe(false);
      }
    }
    expect(jobs["secret-scan"].steps[0].with["fetch-depth"]).toBe(0);
    expect(raw).toContain("fail-on-severity: moderate");
    expect(raw).toContain("github/codeql-action/analyze@");
    expect(raw).toContain("sha256sum --check");
    expect(raw).toContain("scripts/scan-repository.sh");
    expect(raw).toContain("scripts/security-control-tests.mjs");
    expect(raw).toContain("Ignored build scripts");
  });
  it("keeps a named executable case for each control in the threat review", () => {
    const matrix = JSON.parse(read("tests/security/control-matrix.json")) as Record<string,string[][]>;
    const controls = read("docs/security/THREAT_MODEL.md").split("\n");
    expect(Object.keys(matrix)).toEqual(Array.from({ length: 20 }, (_, i) => "S" + (i + 1)));
    for (const [id, cases] of Object.entries(matrix)) {
      const index = controls.find(line => line.startsWith("| " + id + " |"));
      expect(cases.length, id).toBeGreaterThan(0);
      expect(index, id).toContain("`" + cases[0]![0] + ".test.ts`");
      for (const [spec, title, , sourceTitle] of cases) {
        expect(spec).toMatch(/^[\w/-]+$/);
        expect(title!.length).toBeGreaterThan(10);
        expect(read("tests/" + spec + ".test.ts"), id).toContain(sourceTitle ?? title);
      }
    }
  });
});
