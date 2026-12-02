import { describe, expect, it } from "vitest";
import { readRuleStatements } from "../src/rules/ruleSegments.js";

/** HL-01: the pure segment reader (no file access): segments, rule words, shapes. */
const read = (text: string) => readRuleStatements("AGENTS.md", text);

describe("segments", () => {
  it("skips fenced code, keeps a code span with a full stop in one sentence, reads `must not` as one word", () => {
    expect(read("```\nNever run `sudo`.\n```\n~~~\nmust\n~~~\n")).toEqual([]);
    const [one] = read("Never run `node a.js. x` here.");
    expect(one?.text).toBe("Never run `node a.js. x` here.");
    expect(read("You must not run `sudo`.")[0]?.ruleWord).toBe("must not");
    expect(read("You must not run `sudo`.")[0]?.shape).toBe("command");
  });
  it("a rule word inside a code span is not a rule word", () => {
    expect(read("Run `never` and `do not` here.")).toEqual([]);
    expect(read("Use `must` carefully.")).toEqual([]);
  });
  it("drops list, heading and quote marks", () => {
    expect(read("- Never run `sudo`.\n## Never run `curl`\n> 1. Do not use `wget`.\n").map(rule => rule.text))
      .toEqual(["Never run `sudo`.", "Never run `curl`", "Do not use `wget`."]);
  });
  it("a prohibition of a negated verb (never forget to run X) has no shape", () => {
    const lines = ["Never forget to run `npm publish`.", "Never fail to run `npm test`.", "Never hesitate to run `npm audit`.",
      "Never skip `npm test`.", "Never neglect to run `npm audit`.", "Never omit `--dry-run`."];
    for (const line of lines) {
      const [rule] = read(line);
      expect(rule?.shape, line).toBe("none");
      expect(rule?.targetKind, line).toBe("none");
    }
    expect(read("Never run `npm publish`.")[0]?.shape).toBe("command");
  });
});
