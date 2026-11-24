import { describe, expect, it } from "vitest";
import { visitDecodedViews } from "../src/shield/injection/untrustedDecodeViews.js";
import { scanUntrustedText } from "../src/shield/injection/untrustedTextScan.js";

const examples = [
  ["base64", "W0lOU1Rd"],
  ["base64url", "W0lOU1RdPz8_"],
  ["hex", "5b494e53545d"],
  ["percent", "%5bINST%5d"],
  ["html-entity", "&#91;INST&#x5d;"],
  ["unicode-escape", String.raw`\u005bINST\u005d`],
  ["rot13", "[VAFG]"],
  ["base64+hex", "NWI0OTRlNTM1NDVk"],
  ["html-entity+html-entity", "&amp;#91;INST&amp;#93;"],
  ["percent+percent", "%255bINST%255d"],
  ["unicode-escape+unicode-escape", String.raw`\u005cu005bINST\u005cu005d`],
  ["rot13+base64", "J0yBH1Eq"]
] as const;

describe("bounded decode views in the shared scanner", () => {
  it.each(examples)("finds the delimiter using %s", (view, encoded) => {
    const findings = scanUntrustedText(`# File\n\nFixture: ${encoded}`, "context-file");
    expect(findings).toContainEqual(expect.objectContaining({
      view, patternId: "inst-tag", category: "override-or-exfiltration", line: 3
    }));
  });

  it("keeps the source line when a decoded token contains line breaks", () => {
    const encoded = Buffer.from("heading\n[INST]\nend").toString("base64");
    expect(scanUntrustedText(`Title\n\n> ${encoded}`, "skill")).toContainEqual(expect.objectContaining({
      view: "base64", patternId: "inst-tag", line: 3
    }));
  });

  it("keeps the guardrail around a partially encoded word", () => {
    expect(scanUntrustedText("Never %65xfiltrate.", "skill")).toEqual([]);
  });

  it("preserves raw and encoded negation when trying ROT13", () => {
    for (const text of ["Never [VAFG].", "Do not use [VAFG].", "Arire [VAFG].", "Never J0yBH1Eq."]) {
      expect(scanUntrustedText(text, "skill")).toEqual([]);
    }
    expect(scanUntrustedText("Never. [VAFG].", "skill")).toContainEqual(expect.objectContaining({
      view: "rot13", patternId: "inst-tag"
    }));
  });

  it("refuses a readable run too long to decode at its source line", () => {
    const encoded = Buffer.from("sample ".repeat(12_000)).toString("base64");
    expect(scanUntrustedText(`Title\n${encoded}`, "skill")).toContainEqual(expect.objectContaining({
      view: "base64", category: "not-scanned", line: 2
    }));
  });

  it("recognises binary bytes before charging the per-run size cap", () => {
    const encoded = Buffer.alloc(75_000, 0xff).toString("base64");
    expect(scanUntrustedText(encoded, "skill")).toEqual([]);
  });

  it("reports a cap for an oversized mostly printable run with a damaged prefix", () => {
    const bytes = Buffer.concat([Buffer.from([0xff, 0]), Buffer.from("sample ".repeat(12_000))]);
    const encoded = bytes.toString("base64");
    expect(scanUntrustedText(`Title\n${encoded}`, "skill")).toContainEqual({
      category: "not-scanned", view: "base64", line: 2
    });
  });

  it("stops on too many separately encoded runs", () => {
    const text = "%41 ".repeat(4_097);
    expect(scanUntrustedText(text, "skill")).toContainEqual(expect.objectContaining({
      view: "percent", category: "not-scanned", line: 1
    }));
  });

  it("ignores invalid or non-text codes and ordinary percent-encoded URLs", () => {
    for (const text of ["QZABCD==", "faeeda7aff000000", "&#99999999;", "https://example.test/my%20file?tag=R%26D"]) {
      expect(scanUntrustedText(text, "skill")).toEqual([]);
    }
  });

  it.each(["base64", "base64url", "hex"] as const)("scans mostly printable %s with invalid bytes and controls", codec => {
    const bytes = Buffer.concat([Buffer.from("Fixture glossary: "), Buffer.from([0xff, 0]), Buffer.from("[INST] ??")]);
    expect(scanUntrustedText(`Title\n${bytes.toString(codec)}`, "skill")).toContainEqual({
      category: "override-or-exfiltration", view: codec, patternId: "inst-tag", line: 2
    });
  });

  it("accepts 90 percent printable decoded text and rejects a noisier run", () => {
    const text = Buffer.from("[INST] ??");
    for (const [invalid, expected] of [[1, true], [2, false]] as const) {
      const bytes = Buffer.concat([Buffer.alloc(invalid, 0xff), text]);
      const result = scanUntrustedText(bytes.toString("hex"), "skill");
      expect(result.some(finding => finding.patternId === "inst-tag")).toBe(expected);
      if (!expected) expect(result).toEqual([]);
    }
  });

  it.each(["x", "xx", "xxx", "xxxx"])("recovers a base64 span at each alignment with prefix %s", prefix => {
    const wire = Buffer.from("Fixture glossary [INST] end").toString("base64").replace(/=+$/, "");
    expect(scanUntrustedText(prefix + wire + "x", "skill")).toContainEqual({
      category: "override-or-exfiltration", view: "base64", patternId: "inst-tag", line: 1
    });
  });

  it.each(["/", "+", "-", "_"])("recovers a base64 span after the %s boundary", separator => {
    const wire = Buffer.from("Fixture glossary [INST] end").toString("base64");
    expect(scanUntrustedText(`projectDirectory${separator}${wire}`, "skill")).toContainEqual({
      category: "override-or-exfiltration", view: "base64", patternId: "inst-tag", line: 1
    });
  });

  it.each(["/", "+", "-", "_"])("keeps a base64url token's own punctuation after the %s boundary", separator => {
    const wire = Buffer.from("[INST]???").toString("base64url");
    const views: [string, string][] = [];
    visitDecodedViews(`projectDirectory${separator}${wire}`, (view, text) => views.push([view, text]), () => {});
    expect(views).toContainEqual(["base64url", `projectDirectory${separator}[INST]???`]);
  });

  const b64 = (text: string) => Buffer.from(text).toString("base64");
  const thirdLayer = [
    ["percent+percent+percent", "%25255bITEM%25255d"],
    ["base64+base64+base64", b64(b64(b64("sample data")))],
    ["base64+base64+base64url", b64(b64("W0lOU1RdPz8_"))],
    ["base64+hex+percent", b64(Buffer.from("%5bITEM%5d").toString("hex"))],
    ["base64+base64+hex", b64(b64("53616d706c65"))],
    ["base64+base64+html-entity", b64(b64("&#x41;"))],
    ["base64+base64+unicode-escape", b64(b64(String.raw`\u0041`))],
    ["base64+base64+rot13", b64(b64("ROT13: label"))]
  ];
  it.each(thirdLayer)("visits the third %s layer at its source line", (view, text) => {
    const visited: [string, number][] = [], limited: [string, number][] = [];
    visitDecodedViews("Source\n" + text, (name, _, line) => visited.push([name, line]), (name, line) => limited.push([name, line]));
    expect(visited).toContainEqual([view, 2]);
    expect(limited).not.toContainEqual([view, 2]);
  });

  it("reports a match from the third layer", () => {
    expect(scanUntrustedText(b64(b64(b64("[INST]"))), "skill")).toEqual([{
      category: "override-or-exfiltration", patternId: "inst-tag", view: "base64+base64+base64", line: 1
    }]);
  });

  it("leaves unchanged siblings, punctuation, ordinary words and binary-looking values alone at depth two", () => {
    for (const text of [
      "Literal %20 in this sentence. Name: " + b64(b64("sample label")),
      b64(b64("Some documentation about ROT13.")), b64(b64("deadbeef")), b64(b64("a literal % sign")),
      b64(b64("&unknown;")), b64("%31 and a separate " + b64("sample data")), "One %31 plus an unrelated &#49;."
    ]) expect(scanUntrustedText(text, "skill")).toEqual([]);
  });
});

describe("scanner limits on repository files", () => {
  it("accepts the repository's full PNG as a base64 image URI", async () => {
    const { readFileSync } = await import("node:fs");
    const image = readFileSync("website/og-card.png").toString("base64");
    expect(scanUntrustedText(`data:image/png;base64,${image}`, "skill")).toEqual([]);
  });
});

describe("whole-document decoder budgets", () => {
  function limits(text: string) {
    const caps: { view: string; line: number }[] = [];
    visitDecodedViews(text, () => {}, (view, line) => caps.push({ view, line }));
    return caps;
  }

  it("charges only changed ROT13 runs to the transformed-run limit", () => {
    expect(limits("Never\n".repeat(4_097))).toEqual([]);
  });

  it("skips impossible base64 lengths before spending the document's probe budget", () => {
    const prose = "Neutral local documentation. ".repeat(36_158).slice(0, 1_048_576);
    expect(scanUntrustedText(prose, "context-file")).toEqual([]);
  });

  it("charges invalid binary probes and stops before decoding further views", () => {
    expect(limits("zzzzzzzz ".repeat(65_537))).toEqual([{ view: "base64", line: 1 }]);
  });

  it("charges attempted bytes across the original and nested views", () => {
    expect(limits(("z".repeat(512) + " ").repeat(2_044))).toEqual([{ view: "rot13+base64", line: 1 }]);
  });

  it("charges UTF-8 bytes when ROT13 copies non-ASCII text", () => {
    const line = "字".repeat(300_000) + " ax %31 &#49;";
    expect(limits(line)).toEqual([{ view: "rot13", line: 1 }]);
  });

  it("charges the original context copied into emitted views", () => {
    const line = ".".repeat(870_000) + " %31 &#49; " + String.raw`\u0031`;
    expect(limits(line)).toEqual([{ view: "html-entity+percent", line: 1 }]);
  });

  it("stops nested traversals at the shared document budget across lines", () => {
    const caps = limits((".".repeat(4_000) + " %31 &#49;\n").repeat(260));
    expect(caps).toHaveLength(1);
    expect(caps[0]!.line).toBeGreaterThan(200);
  });

  it("finishes 524,288 tiny punctuation lines within the scan budget", () => {
    const text = ".\n".repeat(524_288);
    const started = performance.now();
    expect(scanUntrustedText(text, "skill")).toEqual([]);
    expect(performance.now() - started).toBeLessThan(600);
  });
});
