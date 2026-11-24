import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import YAML from "yaml";
import { describe, expect, test } from "vitest";

type Action = {
  inputs: Record<string, unknown>;
  runs: {
    using: string;
    steps: Array<{ name: string; uses?: string; run?: string; with?: { script?: string } }>;
  };
};

describe.each(["action.yml", "amc-action/action.yml"])("%s", (file) => {
  const action = YAML.parse(readFileSync(file, "utf8")) as Action;

  test("declares every referenced input", () => {
    expect(action.runs.using).toBe("composite");
    const references = [...JSON.stringify(action).matchAll(/\binputs\.([\w-]+)/g)];
    for (const [, input] of references) {
      expect(action.inputs, input).toHaveProperty(input!);
    }
  });

  test("keeps expressions out of executable source", () => {
    for (const step of action.runs.steps) {
      expect(step.run ?? "", step.name).not.toMatch(/\$\{\{/);
      expect(step.with?.script ?? "", step.name).not.toMatch(/\$\{\{/);
    }
  });

  test("pins each third-party action by full commit SHA", () => {
    for (const step of action.runs.steps) {
      if (step.uses) expect(step.uses, step.name).toMatch(/^[\w.-]+\/[\w./-]+@[a-f0-9]{40}$/);
    }
  });

  test("does not invoke a moving AMC install channel", () => {
    for (const step of action.runs.steps) {
      expect(step.run ?? "", step.name).not.toMatch(/curl[^\n]*\|\s*(?:ba)?sh\b|\bnpx\s|@latest\b/);
    }
  });
});

test("renders user-controlled text as a single inline Markdown value", () => {
  const { escapeMarkdown } = createRequire(import.meta.url)("../amc-action/report-text.cjs") as {
    escapeMarkdown: (value: string) => string;
  };
  expect(escapeMarkdown("a[<x>]|\n\u001b\u202e`$() @b")).toBe(
    "a&#91;&#60;x&#62;&#93;&#124;\\u000a\\u001b\\u202e&#96;&#36;&#40;&#41; &#64;b",
  );
});

test("both assessment actions use the same verified release installer", () => {
  for (const file of ["action.yml", "amc-action/action.yml"]) {
    const action = YAML.parse(readFileSync(file, "utf8")) as Action;
    expect(action.runs.steps.find((step) => step.name.startsWith("Install AMC"))?.run).toContain("/install-cli.sh");
  }
  expect(readFileSync("amc-action/install-cli.sh", "utf8")).not.toMatch(/curl[^\n]*\|\s*(?:ba)?sh\b|\bnpx\s|@latest\b/);
});
