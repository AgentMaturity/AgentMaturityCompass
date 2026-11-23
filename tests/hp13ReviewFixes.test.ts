import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parsePatch } from "../src/tools/builtin/applyPatchParse.js";
import { applyHunks, locateBudget } from "../src/tools/builtin/applyPatchPlan.js";
import { closestMatchHint } from "../src/tools/builtin/editHint.js";
import { searchCanonical } from "../src/tools/builtin/editMatch.js";
import { planLiteralEdits } from "../src/tools/builtin/fsEditPlan.js";
import { fsTools } from "../src/tools/builtin/fsTools.js";
import { ReadBeforeEditLedger } from "../src/tools/builtin/readBeforeEdit.js";
import { describeToolCallReadings, toolEvidenceFor } from "../src/tools/toolEvidence.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { ToolRegistry } from "../src/tools/toolRegistry.js";

/** Review fixes for lane edit (HP-13): H1, H2, M1, L2-L4, L6, L8, L9 and the audit-display part of L7. */
const SECRET = "ghp_Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv1Wx2Yz";
const plan = (before: string, find: string, replace: string) => planLiteralEdits(before, [{ find, replace }], "f.txt");
const hunksOf = (body: string) => {
  const section = parsePatch(`*** Begin Patch\n*** Update File: f.txt\n@@\n${body}\n*** End Patch`)[0]!;
  if (section.kind !== "update") throw new Error("expected an update section");
  return section.hunks;
};

describe("H1: a secret is redacted on the whole line before the hint cuts it", () => {
  const line = `${"x".repeat(185)}${SECRET} tail`;
  const text = `first\n${line}\nlast\n`;
  it("fs.edit's hint hides every part of a secret that straddles column 200", () => {
    const hint = closestMatchHint(text, `first\n${"x".repeat(185)}nope\nlast`, "f.txt")!;
    expect(hint).toContain("[AMC_REDACTED:");
    expect(hint).not.toContain("ghp_Ab1Cd2");
  });
  it("apply_patch's hint does too", () => {
    expect(() => applyHunks(text, hunksOf(`-first\n-${"x".repeat(185)}nope\n+q`), "f.txt")).toThrow(/^(?![\s\S]*ghp_Ab1Cd2)[\s\S]*AMC_REDACTED/);
  });
});

describe("H2: an indentation match never starts inside a line's indentation", () => {
  it("refuses the reviewer's case instead of writing a tab and four spaces", () => {
    expect(() => plan("def f():\n\t\tx = 1\n", "    x = 1", "    y = 2")).toThrow(/starts inside a line's indentation/);
  });
  it("still applies a match that starts at the line start", () => {
    expect(plan("def f():\n\t\tx = 1\n", "        x = 1", "        y = 2").after).toBe("def f():\n\t\ty = 2\n");
  });
});

describe("M1: apply_patch's Unicode fallbacks are capped like fs.edit", () => {
  it("skips the fallbacks on a file over 1,000,000 characters", () => {
    const big = `${"a".repeat(1_000_001)}\nsay “hi”\n`;
    expect(() => applyHunks(big, hunksOf("-say \"hi\"\n+said"), "f.txt")).toThrow(/does not match the file/);
  });
  it("charges the fallbacks to the call's 8,000,000-character budget", () => {
    const budget = locateBudget();
    budget.canonical.left = 10;
    expect(() => applyHunks("say “hi”\nnext\n", hunksOf("-say \"hi\"\n+said"), "f.txt", budget)).toThrow(/used its budget/);
  });
});

describe("L2, L4, L8: lines the edit does not change keep their bytes", () => {
  it("keeps Markdown hard breaks on unchanged lines", () => {
    expect(plan("Roses are red,  \nviolets are blue  \nend\n", "Roses are red,\nviolets are blue\nend\n", "Roses are red,\nviolets are blue\nEND\n").after)
      .toBe("Roses are red,  \nviolets are blue  \nEND\n");
  });
  it("keeps curly quotes and no-break spaces on unchanged lines", () => {
    expect(plan("« oui »\nsay “hi”\nx\n", "« oui »\nsay \"hi\"\nx", "« oui »\nsay \"hi\"\ny").after)
      .toBe("« oui »\nsay “hi”\ny\n");
  });
  it("gives new lines the file's dominant line ending, and keeps a lone-CR file lone-CR", () => {
    expect(plan("a\rb\rc\n", "a\nb", "A\nB").after).toBe("A\rB\rc\n");
    expect(plan("a\r\nb\nc\r\nd\n", "b\nc", "b\nC").after).toBe("a\r\nb\nC\r\nd\n");
  });
  it("writes a deliberate CRLF in the replacement as the file's line ending, and says so", () => {
    const result = plan("a  \nb\n", "a\nb", "x\r\ny");
    expect(result.after).toBe("x\ny\n");
    expect(result.lineEndingsChanged).toEqual([1]);
  });
});

describe("L3: an empty or whitespace-only find never matches by canonical form", () => {
  it.each([[" \n", "abc\n"], ["\n", "abc"], [" ", "a b"]])("find %j on %j", (find, text) => {
    expect(searchCanonical(text, find).kind).toBe("none");
  });
});

describe("through fs.edit", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
  function setUp(text: string) {
    const workspace = mkdtempSync(join(tmpdir(), "amc-hp13-review-"));
    dirs.push(workspace);
    writeFileSync(join(workspace, "f.txt"), text, "utf8");
    const registry = new ToolRegistry();
    for (const tool of fsTools({ ledger: new ReadBeforeEditLedger() })) registry.define(tool);
    const rows: ReturnType<typeof toolEvidenceFor>[] = [];
    const pipeline = new ToolPipeline({ registry, workspace, record: (call, outcome) => { rows.push(toolEvidenceFor(call, outcome)); } });
    const run = (name: string, args: Record<string, unknown>) => pipeline.execute({ name, agentId: "a", arguments: args, requestedMode: "EXECUTE" });
    return { run, rows };
  }
  const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1} value ${index * 7}`).join("\n") + "\n";

  it("L6: the hint shows only lines the model has read, and says when the closest text is outside them", async () => {
    const ws = setUp(lines);
    await ws.run("fs.read", { path: "f.txt", offset: 1, limit: 2 });
    const outside = await ws.run("fs.edit", { path: "f.txt", find: "line 30 value 999", replace: "x" });
    expect(outside.output).toContain("The closest text is in lines you have not read; read more of the file, then retry.");
    expect(outside.output).not.toContain("line 30 value 203");
    await ws.run("fs.read", { path: "f.txt", offset: 29, limit: 3 });
    const inside = await ws.run("fs.edit", { path: "f.txt", find: "line 30 value 999", replace: "x" });
    expect(inside.output).toContain("    30\tline 30 value 203");
  });

  it("L8: the result line says when the replacement's line endings were written as the file's", async () => {
    const ws = setUp("a  \nb\n");
    await ws.run("fs.read", { path: "f.txt" });
    const outcome = await ws.run("fs.edit", { path: "f.txt", find: "a\nb", replace: "x\r\ny" });
    expect(outcome.output).toContain("your replacement's line endings were written as the file's (LF)");
  });

  it("L9: an ambiguous match and a spent budget are named in the audit meta and in session show", async () => {
    const ws = setUp("x = 1  \ny\nx = 1\t\n");
    await ws.run("fs.read", { path: "f.txt" });
    await ws.run("fs.edit", { path: "f.txt", find: "x = 1\n", replace: "x = 2\n" });
    const audit = ws.rows.at(-1)!.find((row) => row.meta.auditType === "TOOL_CALL_FAILED")!;
    expect(audit.meta.editRefusal).toBe("ambiguous-canonical");
    const events = ws.rows.flat().map((row) => ({ event_type: row.eventType, meta_json: JSON.stringify(row.meta) }));
    expect(describeToolCallReadings(events)).toEqual([
      "fs.edit: the text to replace was not in the file byte for byte and matched more than one place when read leniently, so AMC changed nothing."
    ]);
  });

  it("L7: session show says how many tool rows it could not read", () => {
    expect(describeToolCallReadings([{ event_type: "audit", meta_json: "not json" }, { event_type: "audit", meta_json: "{" }]))
      .toEqual(["2 audit rows could not be read, so this list may be incomplete."]);
  });
});

describe("L6: the ledger keeps the lines each read showed", () => {
  it("adds ranges over the same bytes, starts again for other bytes, and a whole read stays whole", () => {
    const ledger = new ReadBeforeEditLedger();
    expect(ledger.seenLines("a", "/no/such/file")).toBeNull();
    ledger.recordReadDigest("a", "/x", "d1", [1, 2]);
    ledger.recordReadDigest("a", "/x", "d1", [5, 6]);
    expect(ledger.seenLines("a", "/x")).toEqual([[1, 2], [5, 6]]);
    ledger.recordReadDigest("a", "/x", "d2", [3, 3]);
    expect(ledger.seenLines("a", "/x")).toEqual([[3, 3]]);
    ledger.recordReadDigest("a", "/x", "d2");
    ledger.recordReadDigest("a", "/x", "d2", [9, 9]);
    expect(ledger.seenLines("a", "/x")).toBeNull();
  });
});
