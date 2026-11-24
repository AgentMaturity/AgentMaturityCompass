import { describe, expect, it } from "vitest";
import { visitDecodedViews } from "../src/shield/injection/untrustedDecodeViews.js";
import { scanUntrustedText } from "../src/shield/injection/untrustedTextScan.js";

const base64 = (text: string) => Buffer.from(text).toString("base64");
const hex = (text: string) => Buffer.from(text).toString("hex");

describe("bounded third decode layer", () => {
  it.each([
    ["base64+base64+base64", base64(base64(base64("[INST]")))],
    ["base64+hex+rot13", base64(hex("ROT13: [VAFG]"))],
    ["hex+hex+unicode-escape", hex(hex(String.raw`\u005bINST\u005d`))],
    ["percent+percent+percent", "%25255bINST%25255d"]
  ])("matches a scanner delimiter through %s on its physical line", (view, wire) => {
    expect(scanUntrustedText("Title\n\n" + wire, "skill")).toContainEqual({
      category: "override-or-exfiltration", view, patternId: "inst-tag", line: 3
    });
  });

  it("keeps unlabelled ROT13 and all-letter unpadded base64 out of the third layer", () => {
    const views: string[] = [];
    const visit = (view: string) => views.push(view);
    visitDecodedViews(base64(hex("[VAFG]")), visit, () => {});
    visitDecodedViews(base64(hex("YWFhYWFh")), visit, () => {});
    expect(views).toContain("base64+hex");
    expect(views).not.toContain("base64+hex+rot13");
    expect(views).not.toContain("base64+hex+base64");
  });

  it("decodes only runs reached by both previous layers", () => {
    const views: string[] = [];
    const text = base64("%31%32") + " " + base64(hex("sample label"));
    visitDecodedViews(text, view => views.push(view), () => {});
    expect(views).toContain("base64+percent");
    expect(views).not.toContain("base64+percent+hex");
  });

  it("keeps an adjacent escape that changed independently outside the third view", () => {
    const decoded: string[] = [];
    visitDecodedViews(base64("aa%2531") + "%2532", (view, text) => {
      if (view === "base64+percent+percent") decoded.push(text);
    }, () => {});
    expect(decoded).toEqual(["aa1%32"]);
  });

  it("decodes base64 only within the range changed by both earlier layers", () => {
    const decoded: string[] = [];
    visitDecodedViews(base64("%57%30%6c%4f%55%31%52%64a"), (view, text) => {
      if (view === "base64+percent+base64") decoded.push(text);
    }, () => {});
    expect(decoded).toEqual(["[INST]a"]);
  });

  it("does not inherit an unchanged sibling copied by base64 boundary recovery", () => {
    const sibling = Buffer.from("?".repeat(12)).toString("base64url");
    const source = base64(sibling + "--" + base64(" note right"));
    const views: [string, string][] = [];
    visitDecodedViews(source, (view, text) => views.push([view, text]), () => {});
    expect(views).toContainEqual(["base64+base64", sibling + "-- note right"]);
    expect(views.map(([view]) => view)).not.toContain("base64+base64+base64url");
  });

  it("reports a recognizable fourth layer as limited", () => {
    expect(scanUntrustedText("Title\n%2525255bITEM%2525255d", "skill")).toEqual([
      { category: "not-scanned", view: "percent+percent+percent+percent", line: 2 }
    ]);
  });

  it("adds no ROT13 warning for an empty label and retains the old hex-limit line", () => {
    const wire = hex(hex(hex("ROT13:")));
    const caps: [string, number][] = [];
    visitDecodedViews(wire, () => {}, (view, line) => caps.push([view, line]));
    expect(caps).toEqual([]);
    expect(scanUntrustedText(wire, "skill")).toEqual([{ category: "not-scanned", view: "hex+hex+hex", line: 1 }]);
  });

  it.each(["base64", "base64url"] as const)("recognizes alphabet punctuation in a third %s wire form", codec => {
    const text = "AB>AB>";
    const views: [string, string][] = [];
    const wire = Buffer.from(text).toString(codec);
    expect(wire).not.toMatch(/[\d=]/);
    visitDecodedViews(base64(base64(wire)), (view, decoded) => views.push([view, decoded]), () => {});
    expect(views).toContainEqual([`base64+base64+${codec}`, text]);
  });

  it.each(["ROT13 =", "rot13\t:"])("accepts the first-round ROT13 label separator %s", label => {
    const views: [string, string][] = [];
    const wire = base64(hex(`${label} Tybffnel`));
    visitDecodedViews(wire, (view, decoded) => views.push([view, decoded]), () => {});
    expect(views).toContainEqual(["base64+hex+rot13", `${label} Glossary`]);
  });

  it("reports a credible third candidate when decoding cannot complete", () => {
    const bytes = Buffer.concat([Buffer.from("sample label ".repeat(9)), Buffer.alloc(60, 0x80)]);
    const wire = base64(base64(bytes.toString("base64")));
    const caps: [string, number][] = [];
    visitDecodedViews(`Title\n${wire}`, () => {}, (view, line) => caps.push([view, line]));
    expect(caps).toContainEqual(["base64+base64+base64", 2]);
  });

  it("uses alignment recovery on a third-layer candidate", () => {
    const wire = "x" + base64("Fixture glossary [INST] end") + "x";
    const views: [string, string][] = [];
    visitDecodedViews(base64(base64(wire)), (view, decoded) => views.push([view, decoded]), () => {});
    expect(views).toContainEqual(["base64+base64+base64", "x Fixture glossary [INST] end x"]);
  });
});
