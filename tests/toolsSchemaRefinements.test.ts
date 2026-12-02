import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { defaultToolsConfig, toolDefinitionSchema, toolsConfigSchema } from "../src/toolhub/toolsSchema.js";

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

  it("survive the parse and YAML rewrite that amc tools init uses, without a version bump", () => {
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
});
