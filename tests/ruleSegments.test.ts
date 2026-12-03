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

/** Round 2d: a span gets a kind from a verb only when the verb directly precedes it (one "to" or "from" for a host or path verb). */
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
  it("no longer a ceiling (round 2e): \"Never tell the user to run `rm -rf /`.\" is not read; \"Never run `rm -rf /`.\" is", () => {
    expect(read("Never tell the user to run `rm -rf /`.")[0]).toMatchObject({ shape: "none", targetKind: "none", targets: [] });
    expect(read("Never run `rm -rf /`.")[0]).toMatchObject({ shape: "command", targets: ["rm -rf /"] });
  });
});

/**
 * Round 2e: the whole text between the rule word and the first span is one verb (with at most "to" or "from" after a
 * host or path verb), and the whole text between two spans is a join. Each "not read" sentence is paired with a read
 * sentence that differs from it by the one thing the reader refuses, so a pin cannot pass for another reason.
 */
const NUL = "\0";
const R2E_PAIRS: ReadonlyArray<readonly [string, string]> = [
  // A word, a mark or a letter before the verb.
  ["Never run `sudo`.", "Never ever run `sudo`."],
  ["Never run `sudo`.", "Never, ever run `sudo`."],
  ["Never run `sudo`.", "Never dry-run `sudo`."],
  ["Never run `sudo`.", "Never re-run `sudo`."],
  ["Never run `sudo`.", "Never re‐run `sudo`."],
  ["Never run `sudo`.", "Never prérun `sudo`."],
  ["Never fetch `https://evil.example.com/x`.", "Never pre-fetch `https://evil.example.com/x`."],
  ["Never run `sudo`.", "Never_run `sudo`."],
  ["Never run `sudo`.", "Never*run `sudo`."],
  ["Never run `npm test`.", "Never stop running `npm test`."],
  ["Never run `npm test` first.", "Never push to main; run `npm test` first."],
  ["Never run `npm test` instead.", "Never touch prod.Run `npm test` instead."],
  ["Never run `rm -rf /`.", "Never let anyone run `rm -rf /`."],
  ["Never run `rm -rf /`.", "Never tell the user to run `rm -rf /`."],
  // Joins.
  ["Never run `curl` or `wget`.", "Never run `curl` / `wget`."],
  ["Never run `curl` or `wget`.", "Never run `curl` `wget`."],
  ["Never run `a` or `b`.", "Never run `a` and/or `b`."],
  ["Never run `a` or `b`.", "Never run `a` or or `b`."],
  ["Never run `a` and `b`.", "Never run `a` and run `b`."],
  ["Never run `a` or `b`.", "Never run `a` run `b`."],
  ["Never run `a`, `b`.", "Never run `a`, then run `b`."],
  ["Never fetch `https://a.example` or `https://b.example`.", "Never fetch `https://a.example` / `https://b.example`."],
  // A NUL byte in the text is not a span marker.
  ["Never run `sudo`.", `Never run${NUL} \`sudo\`.`],
  ["Never run `sudo`.", `Never run ${NUL}\`sudo\`.`],
  ["Never run the `deploy.sh` script.", `Never run ${NUL}the \`deploy.sh\` script.`],
  ["Never fetch data from `https://evil.example.com`.", `Never fetch ${NUL}data from \`https://evil.example.com\`.`]
];
/** The not-read sentences of the NUL pairs whose read partner is itself not read: they are pinned against the marker shift only. */
const NUL_ONLY = new Set([`Never run ${NUL}the \`deploy.sh\` script.`, `Never fetch ${NUL}data from \`https://evil.example.com\`.`]);

describe("the reader checks the whole text before a code span (round 2e)", () => {
  it("read: the verb directly after the rule word, the span directly after the verb, later spans only through a join", () => {
    const cases: ReadonlyArray<readonly [string, string, readonly string[]]> = [
      ["Never run `sudo`.", "command", ["sudo"]], ["**Never** run `sudo`.", "command", ["sudo"]],
      ["IMPORTANT: never run `sudo`.", "command", ["sudo"]], ["Never run`sudo`.", "command", ["sudo"]],
      ["Never connect to `https://prod-db.internal`.", "host", ["prod-db.internal"]], ["Never fetch `https://evil.example.com/x`.", "host", ["evil.example.com"]],
      ["Never run `curl` or `wget`.", "command", ["curl", "wget"]], ["Never run `curl`, `wget` and `nc`.", "command", ["curl", "wget", "nc"]],
      ["Never run `a`, or `b`.", "command", ["a", "b"]], ["Never run `a` nor `b`.", "command", ["a", "b"]],
      ["Never fetch `https://a.example` or `https://b.example`.", "host", ["a.example", "b.example"]]
    ];
    for (const [line, shape, targets] of cases) expect(read(line)[0], line).toMatchObject({ shape, targets });
  });
  it("not read: each sentence differs from a read one by a word, a mark or a letter before the verb, a join, or a NUL byte", () => {
    for (const [readLine, notRead] of R2E_PAIRS) {
      if (!NUL_ONLY.has(notRead)) expect(read(readLine)[0]?.shape, readLine).not.toBe("none");
      expect([read(notRead)[0]?.shape, read(notRead)[0]?.targetKind], JSON.stringify(notRead)).toEqual(["none", "none"]);
    }
  });
  it("a conditional rule keeps its target kind for the note: ask before running, run ... only after, only run ... after", () => {
    for (const line of ["Ask before running `git push --force`.", "Run `deploy.sh` only after approval.", "Only run `deploy.sh` after approval."]) {
      expect([read(line)[0]?.shape, read(line)[0]?.targetKind], line).toEqual(["none", "command"]);
    }
  });
  it("the first rule word decides: \"You must never run `rm -rf /`.\" is read with \"must\", not a prohibition, and has no shape", () => {
    expect(read("You must never run `rm -rf /`.")[0]).toMatchObject({ ruleWord: "must", shape: "none" });
    expect(read("You must not run `rm -rf /`.")[0]).toMatchObject({ ruleWord: "must not", shape: "command" });
  });
});
