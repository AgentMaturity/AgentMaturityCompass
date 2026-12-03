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

describe("what the reader reads (round 2c)", () => {
  const shapeOf = (line: string) => read(line)[0]?.shape;
  it("a command only after run or execute: not after use, invoke, call or type, and not directly after the rule word", () => {
    for (const line of ["Never run `terraform destroy`.", "Never execute `payload.sh`.", "Never run `curl` or `wget`."]) expect(shapeOf(line), line).toBe("command");
    for (const line of ["Never use `any`.", "Never invoke `deleteAll`.", "Never call `eval`.", "Never type `password`.", "Do not use `sudo`.",
      "Never `git push --force`.", "Never `eval` user input."]) expect(shapeOf(line), line).toBe("none");
  });
  it("a host only from a URL after fetch, call, connect, request, download or contact (a URL after access fits a path too); not after send, upload or post", () => {
    expect(read("Never connect to `https://evil.example.com`.")[0]).toMatchObject({ shape: "host", targets: ["evil.example.com"] });
    expect(read("Never fetch `https://evil.example.com/x`.")[0]).toMatchObject({ shape: "host", targets: ["evil.example.com"] });
    // Round 2d: "Never send to" keeps "send" directly before the span, so this line still pins that send is no host verb.
    for (const line of ["Never send anything to `https://evil.example.com`.", "Never send to `https://evil.example.com`.", "Never fetch `evil.example.com`.", "Never download `model.bin`.",
      "Never upload `https://evil.example.com/`.", "Never post `https://wiki.internal/page` to Slack."]) expect(shapeOf(line), line).toBe("none");
    // "access" also reads a path, and a URL also fits a path (it has a slash): two readings, so none.
    expect(shapeOf("Never access `https://evil.example.com`.")).toBe("none");
    expect(read("Never call `https://evil.example.com/api`.")[0]).toMatchObject({ shape: "host", targets: ["evil.example.com"] });
  });
});

/** Round 2d: a span gets a kind from a verb only when the verb is the last word before it (one "to" or "from" for a host or path verb). */
describe("the verb sits directly before the code span (round 2d)", () => {
  const shapeOf = (line: string) => read(line)[0]?.shape;
  it("still read: a span right after the verb, or after connect to / download from", () => {
    expect(read("Never run `rm -rf /` on any machine.")[0]).toMatchObject({ shape: "command", targets: ["rm -rf /"] });
    expect(read("NEVER run `curl` or `wget`.")[0]).toMatchObject({ shape: "command", targets: ["curl", "wget"] });
    expect(read("Do not connect to `https://prod-db.internal` from tests.")[0]).toMatchObject({ shape: "host", targets: ["prod-db.internal"] });
    expect(read("Never download from `https://mirror.example.net/pkg`.")[0]).toMatchObject({ shape: "host", targets: ["mirror.example.net"] });
    expect(read("Never fetch `https://evil.example.com/x`.")[0]).toMatchObject({ shape: "host", targets: ["evil.example.com"] });
    expect(read("Never write to `package-lock.json`.")[0]?.shape).toBe("path_write");
  });
  it("no longer read: a word, an article, a preposition after run, or a colon between the verb and the span", () => {
    for (const line of ["Never fetch data from `https://evil.example.com`.", "Never download packages from `http://mirror.example.net/pkg`.",
      "Never run the `deploy.sh` script.", "Never run from `/tmp`.", "Never run: `rm -rf /`.", "Never run to `rm -rf /`."]) {
      expect(shapeOf(line), line).toBe("none");
    }
  });
  it("ceiling: \"Never tell the user to run `rm -rf /`.\" is read as a rule about that command", () => {
    expect(read("Never tell the user to run `rm -rf /`.")[0]).toMatchObject({ shape: "command", targets: ["rm -rf /"] });
  });
});
