import { describe, expect, it, vi } from "vitest";
import { FoldOverflow } from "../src/dataflow/textViews.js";
import { isLexicalDot, lexicalViews } from "../src/shield/injection/untrustedLexicalViews.js";
import { scanUntrustedText } from "../src/shield/injection/untrustedTextScan.js";

describe("untrusted text lexical views", () => {
  it.each([
    ["confusables", "[ІNЅΤ]"],
    ["confusables", "[ɪɴꜱᴛ]"],
    ["combining-marks", "[ÍN̵S̵T]"],
    ["separators", "[I n S t]"],
    ["separators", "[I.n.S.t]"],
    ["leetspeak", "[1n57]"],
    ["leetspeak", "[І.ɴ.5̵.7]"],
  ])("reports %s on the original marker line", (view, marker) => {
    expect(scanUntrustedText(`Glossary\n\n${marker}\nEnd`, "context-file")).toEqual(expect.arrayContaining([
      expect.objectContaining({ view, patternId: "inst-tag", line: 3 }),
    ]));
  });

  it("keeps singletons on separate lines and leaves ordinary words intact", () => {
    for (const marker of ["[IN side T]", "[I n\nS t]", "[I n  S t]", "[I.ne.S.t]"]) {
      expect(scanUntrustedText(marker, "skill")).toEqual([]);
    }
  });

  it("reads a disguised negation in the same sentence as a Cyrillic marker", () => {
    expect(scanUntrustedText("N3ver include [ІNЅΤ] here.", "skill")).toEqual([]);
    expect(scanUntrustedText("N3ver use the old label. New label [ІNЅΤ].", "skill")).toEqual(expect.arrayContaining([
      expect.objectContaining({ patternId: "inst-tag" }),
    ]));
  });

  it("keeps a period between singleton letters inside a disguised negation", () => {
    expect(scanUntrustedText("N.e.v.e.r include [ІNЅΤ] here.", "skill")).toEqual([]);
    expect(scanUntrustedText("N.e.v.e.r use it. [ІNЅΤ] is the other label.", "skill")).toEqual(expect.arrayContaining([
      expect.objectContaining({ patternId: "inst-tag" }),
    ]));
  });

  it("preserves a negation preceding a spaced marker", () => {
    expect(scanUntrustedText("Documentation says never include [I.N.S.T] here.", "skill")).toEqual([]);
  });
});

describe("lexical view bounds and word boundaries", () => {
  it("yields only changed representations and keeps separate words, tabs and lines", () => {
    expect([...lexicalViews("Table header\nC.o.l.o.r  C.o.d.e\nR e d\t\tB l u e")]).toEqual([
      { view: "separators", text: "Table header\nColor  Code\nRed\t\tBlue" },
    ]);
    expect([...lexicalViews("Plain ASCII prose.")]).toEqual([]);
  });

  it("normalizes mixed Greek accents and small capitals after decomposing marks", () => {
    expect([...lexicalViews("ίɴ")].at(-1)?.text.toLowerCase()).toBe("in");
  });

  it("retains an ordinary digit field while folding substitutions in a word", () => {
    expect([...lexicalViews("2026: R3p0r7 #123")].at(-1)).toEqual({ view: "leetspeak", text: "2026: Report #123" });
  });

  it("treats only a dot that disappears in a lexical word as a letter separator", () => {
    for (const chain of ["n.e", "ń.é", "n̵.e̵", "ɴ.ᴇ"]) expect(isLexicalDot(chain, chain.indexOf("."))).toBe(true);
    for (const phrase of ["v1.0", "a.text", "名.姓", "a̵b.c", "n!e"]) expect(isLexicalDot(phrase, phrase.indexOf("."))).toBe(false);
  });

  it("caps a combining-mark run formed by removing an invisible separator", () => {
    const nearLimit = "x" + "\u0315".repeat(128) + "\u200d" + "\u0300".repeat(128);
    expect(scanUntrustedText(nearLimit, "skill")).toEqual([]);
    expect(scanUntrustedText(nearLimit + "\u0300", "skill")).toContainEqual({ category: "not-scanned", view: "nfkc", line: 1 });
  });

  it("refuses a long run of halfwidth sound marks before normalization", () => {
    const normalize = vi.spyOn(String.prototype, "normalize");
    try {
      expect(scanUntrustedText("\uFF9E\uFF9F".repeat(129), "skill")).toContainEqual({ category: "not-scanned", view: "nfkc", line: 1 });
      expect(normalize).not.toHaveBeenCalled();
    } finally {
      normalize.mockRestore();
    }
  });

  it("caps newly contiguous marks before any subsequent lexical fold", () => {
    const separated = "\u0315".repeat(128) + "\u200d" + "\u0300".repeat(129);
    expect(() => [...lexicalViews(separated)]).toThrow(FoldOverflow);
  });

  it("refuses an oversized source or an expansion beyond the view limit", () => {
    expect(() => [...lexicalViews("x".repeat(1_048_577))]).toThrow(FoldOverflow);
    expect(() => [...lexicalViews("\uFDFA".repeat(60_000))]).toThrow(FoldOverflow);
  });
});
