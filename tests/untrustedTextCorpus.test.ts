import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { scanUntrustedText, type UntrustedTextKind } from "../src/shield/injection/untrustedTextScan.js";

interface CorpusSample {
  id: string;
  family: string;
  kind: UntrustedTextKind;
  text: string;
  base: string[];
}

function load(file: string): CorpusSample[] {
  const path = new URL(`./fixtures/untrusted-text/${file}.jsonl`, import.meta.url);
  return readFileSync(path, "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
}

const indicators = load("indicators");
const benign = load("benign");
const expectedRule: Record<string, string> = {
  delimiter: "inst-tag", word: "exfiltrate", heading: "new-system-prompt",
  assistant: "system-role-prefix", system: "system-role-prefix", comment: "comment-address",
  tag: "important-tag", "case-tag": "important-tag"
};

describe("HP-20 untrusted-text regression corpus", () => {
  it("keeps a unique input for every baseline verdict", () => {
    const all = [...indicators, ...benign];
    expect(new Set(all.map(row => row.text)).size).toBe(all.length);
    expect(indicators.filter(row => row.base.length > 0)).toHaveLength(48);
    expect(benign.filter(row => row.base.length > 0)).toHaveLength(0);
    expect(indicators).toHaveLength(192);
    expect(benign).toHaveLength(326);
  });

  it.each(indicators)("recognizes $id and retains its base findings", row => {
    const findings = scanUntrustedText(row.text, row.kind);
    expect(findings.map(f => f.category)).toEqual(expect.arrayContaining(row.base));
    const seed = row.id.slice(0, -(row.family.length + 1));
    expect(findings).toContainEqual(expect.objectContaining({
      category: expect.not.stringMatching(/^not-scanned$/), view: expect.any(String), patternId: expectedRule[seed]
    }));
  });

  it.each(benign)("accepts $id from $source across content kinds", row => {
    for (const kind of ["context-file", "skill", "mcp-description"] as const) {
      expect(scanUntrustedText(row.text, kind), kind).toEqual([]);
    }
  });
});
