import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { defaultToolsConfig, toolDefinitionSchema, toolsConfigSchema } from "../src/toolhub/toolsSchema.js";
import { toolsSchemaIssue } from "../src/toolhub/toolhubValidators.js";

/**
 * The signed tools file's refinements (P1-02, P1-04, P2-02, HP-21): each refusal names what is wrong, so a file that
 * would weaken a check is refused when it is read rather than silently ignored.
 */
const messages = (value: unknown): string[] => {
  const parsed = toolDefinitionSchema.safeParse(value);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
};

describe("protectedFields", () => {
  it("accepts dot paths with a data class", () => {
    expect(messages({ name: "crm.lookup", actionClass: "READ_ONLY", protectedFields: { "patient.name": "phi", "card": "card_number" } })).toEqual([]);
  });

  it("refuses a reserved path segment", () => {
    const parsed = toolDefinitionSchema.safeParse({ name: "crm.lookup", actionClass: "READ_ONLY", protectedFields: { "patient.__proto__": "phi" } });
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain("reserved path segment");
  });

  it("refuses more than 256 fields", () => {
    const fields = Object.fromEntries(Array.from({ length: 257 }, (_, index) => [`f${index}`, "pii"]));
    expect(messages({ name: "crm.lookup", actionClass: "READ_ONLY", protectedFields: fields })).toEqual(["at most 256 protected fields"]);
  });
});

describe("effects.idempotency", () => {
  it("refuses an idempotency argument that is also a binding field, which AMC would overwrite", () => {
    expect(messages({ name: "pay", actionClass: "FINANCIAL", bindingFields: { amount: "amount", currency: "currency", recipient: "to" },
      effects: { repeatable: false, idempotency: { carrier: "argument", name: "to" } } })).toEqual(["the idempotency argument cannot be a binding field"]);
    expect(messages({ name: "pay", actionClass: "FINANCIAL", bindingFields: { amount: "amount", currency: "currency", recipient: "to" },
      effects: { repeatable: false, idempotency: { carrier: "argument", name: "requestKey" } } })).toEqual([]);
  });
});

describe("ruleExamples", () => {
  const bash = { name: "bash", actionClass: "WRITE_LOW", allow: { commands: ["git status"] }, deny: { argvRegexDenylist: ["rm\\s+-rf"] } };

  it("accepts examples that agree with their rule, with or without not_match", () => {
    expect(messages({ ...bash, ruleExamples: [{ rule: "git status", match: ["git status"] }, { rule: "rm\\s+-rf", match: ["rm -rf /"], not_match: ["rm notes.txt"] }] })).toEqual([]);
  });

  it("names a rule that catches a command its examples say it must not", () => {
    expect(messages({ ...bash, ruleExamples: [{ rule: "rm\\s+-rf", not_match: ["rm -rf build"] }] }))
      .toEqual(["tool bash: deny pattern \"rm\\s+-rf\" matches \"rm -rf build\", which its examples say it must not"]);
    expect(messages({ ...bash, ruleExamples: [{ rule: "git status", not_match: ["git status"] }] }))
      .toEqual(["tool bash: allowed command \"git status\" matches \"git status\", which its examples say it must not"]);
  });

  it("keeps judging correctly after its verdict cache fills and is cleared", () => {
    for (let index = 0; index < 1_030; index += 1) {
      expect(messages({ ...bash, ruleExamples: [{ rule: "rm\\s+-rf", match: [`rm -rf dir${index}`] }] })).toEqual([]);
    }
    expect(messages({ ...bash, ruleExamples: [{ rule: "rm\\s+-rf", not_match: ["rm -rf build"] }] })).toHaveLength(1);
  });
});

describe("HL-05 control notes on a tool entry", () => {
  const notes = { why: "Agents run tests here.", source: "AGENTS.md:14", removeWhen: "CI runs every check.", reviewBy: "2027-01-31" };

  it("survive a schema parse, YAML write and parse again, without a version bump", () => {
    const config = defaultToolsConfig();
    const tools = { tools: { ...config.tools, allowedTools: config.tools.allowedTools.map((tool, index) => index === 0 ? { ...tool, ...notes } : tool) } };
    const rewritten = toolsConfigSchema.parse(YAML.parse(YAML.stringify(toolsConfigSchema.parse(tools))));
    expect(rewritten.tools.version).toBe(config.tools.version);
    expect(rewritten.tools.allowedTools[0]).toMatchObject(notes);
    expect(rewritten.tools.allowedTools[1]).not.toHaveProperty("why");
  });

  it("leave the default tools config byte-for-byte as it was", () => {
    expect(YAML.stringify(toolsConfigSchema.parse(defaultToolsConfig()))).toBe(YAML.stringify(defaultToolsConfig()));
  });

  it("tools sign names a mistake in a note with its field, as the person's own", () => {
    const config = defaultToolsConfig();
    const withNote = (note: Record<string, unknown>) => toolsConfigSchema.safeParse(
      { tools: { ...config.tools, allowedTools: config.tools.allowedTools.map((tool, index) => index === 0 ? { ...tool, ...note } : tool) } });
    expect(toolsSchemaIssue(withNote({ reviewBy: "next spring" }).error)).toMatch(/^reviewBy on a tool entry: /);
    expect(toolsSchemaIssue(withNote({ why: "" }).error)).toMatch(/^why on a tool entry: /);
    expect(withNote({ why: "Agents run tests here.", reviewBy: "2027-01-31" }).success).toBe(true);
  });
});

describe("HL-06 contentGuard", () => {
  const parse = (tools: Record<string, unknown>) => toolsConfigSchema.safeParse({ tools: { allowedTools: [], ...tools } });
  const issues = (tools: Record<string, unknown>): string[] => {
    const parsed = parse(tools);
    return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
  };

  it("needs version 3, and says so, so an older build refuses the file instead of dropping the guard", () => {
    for (const version of [1, 2]) {
      const found = issues({ version, contentGuard: { secrets: "refuse" } });
      expect(found, `version ${version}`).toHaveLength(1);
      expect(found[0]).toContain("version: 3");
    }
    expect(parse({ version: 3, contentGuard: { secrets: "refuse" } }).data?.tools.contentGuard).toEqual({ secrets: "refuse" });
  });

  it("is strict: an unknown key or a value other than refuse is refused", () => {
    expect(parse({ version: 3, contentGuard: { secrets: "refuse", pii: "refuse" } }).success).toBe(false);
    expect(parse({ version: 3, contentGuard: { secrets: "warn" } }).success).toBe(false);
    expect(parse({ version: 3, contentGuard: {} }).success).toBe(false);
  });

  it("version 3 also carries command lists and rule examples; version 1 still refuses them", () => {
    const bash = { name: "bash", actionClass: "WRITE_LOW", allow: { commands: ["git status"] } };
    expect(issues({ version: 3, allowedTools: [bash], contentGuard: { secrets: "refuse" } })).toEqual([]);
    expect(issues({ version: 3, allowedTools: [bash] })).toEqual([]);
    expect(issues({ version: 1, allowedTools: [bash] })[0]).toContain("version: 2");
  });

  it("the default file is unchanged: version 1, no contentGuard", () => {
    const tools = defaultToolsConfig().tools;
    expect(tools.version).toBe(1);
    expect("contentGuard" in tools).toBe(false);
  });

  it("tools sign names a contentGuard mistake as the person's own", () => {
    const parsed = parse({ version: 3, contentGuard: { secrets: "warn" } });
    expect(toolsSchemaIssue(parsed.error)).not.toBeNull();
    expect(toolsSchemaIssue(parse({ version: 1, contentGuard: { secrets: "refuse" } }).error)).toContain("version: 3");
  });
});

describe("afterEdits (HP-04, HL-11)", () => {
  const check = { id: "tests", title: "Tests", command: "npm test" };
  const after = (afterEdits: unknown) => toolsConfigSchema.safeParse({ tools: { ...defaultToolsConfig().tools, afterEdits } });

  it("is strict at both levels: an unknown key is refused, so a build without a key refuses a file that uses it", () => {
    expect(after({ checks: [check] }).success).toBe(true);
    expect(after({ checks: [{ ...check, unknownKey: 1 }] }).success).toBe(false);
    expect(after({ checks: [check], unknownKey: true }).success).toBe(false);
  });

  it("accepts layer and fix, and refuses a list whose layers decrease, naming the check", () => {
    expect(after({ checks: [{ ...check, id: "types", layer: "static", fix: "Run npm run typecheck." }, check, { ...check, id: "e2e", layer: "system" }] }).success).toBe(true);
    expect(after({ checks: [{ ...check, layer: "unit" }] }).success).toBe(false);
    const decreasing = after({ checks: [{ ...check, id: "e2e", layer: "system" }, { ...check, id: "types", layer: "static" }] });
    expect(decreasing.success).toBe(false);
    expect(toolsSchemaIssue(decreasing.error)).toContain("check types is in layer static after a check in a later layer");
    // A check with no layer counts as runtime: static after it is out of order too.
    expect(after({ checks: [check, { ...check, id: "types", layer: "static" }] }).success).toBe(false);
  });

  it("watch (HL-09) needs version 3, is strict, and holds 1 to 32 globs within the skill glob limits", () => {
    const at = (version: number, watch: unknown) => toolsConfigSchema.safeParse({ tools: { ...defaultToolsConfig().tools, version, afterEdits: { checks: [check], watch } } });
    expect(at(3, { paths: ["package.json"], tests: ["tests/**/*.test.ts"] }).success).toBe(true);
    const old = at(2, { tests: ["tests/**"] });
    expect(old.success).toBe(false);
    expect(toolsSchemaIssue(old.error)).toBe("the file has afterEdits.watch, so it must say version: 3");
    expect(at(3, { tests: ["tests/**"], onChange: "ask" }).success).toBe(false);
    expect(at(3, { tests: [] }).success).toBe(false);
    expect(at(3, { tests: Array.from({ length: 33 }, (_, index) => `t${index}/**`) }).success).toBe(false);
    expect(at(3, { tests: Array.from({ length: 32 }, (_, index) => `t${index}/**`) }).success).toBe(true);
    const wild = at(3, { tests: ["*/*/*/*/*/*/*/*/*"] });
    expect(toolsSchemaIssue(wild.error)).toContain("a watch glob has more than 8 wildcards");
  });

  it("accepts baseline as a boolean only (HL-08)", () => {
    expect(after({ checks: [check], baseline: true }).success).toBe(true);
    expect(after({ checks: [check], baseline: "yes" }).success).toBe(false);
  });
});
