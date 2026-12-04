/** HL-52 (c): `amc eval suite run --html <path>` writes one self-contained HTML file: no script, every string escaped. */
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerEvalSuiteCommands } from "../../src/cli-eval-suite-commands.js";
import { evaluatorModules } from "../../src/eval/evaluatorIdentity.js";
import { renderResultsHtml } from "../../src/eval/resultsHtml.js";
import { writeHtmlPage } from "../../src/cli-eval-suite-html.js";
import type { EvalResults } from "../../src/eval/suiteRunner.js";
import { allEvents, removeWorkspace, stubWorkspace } from "../observability/helpers/stubSessionWorkspace.js";
import { writeRecordSuite } from "./helpers/evaluatorSuite.js";

vi.setConfig({ testTimeout: 300_000 });
const HOSTILE = "<script>alert(1)</script><img src=x onerror=alert(2)></style><a href=\"javascript:alert(3)\">x</a>'\"&";
const CLAIM = "Claim: Synthetic example · Result: fixture";

/** A results object shaped as the runner writes it, with hostile text where a model or a suite can put text. */
function hostileResults(): EvalResults {
  const check = { type: "exact", status: "fail", reason: "mismatch", detail: `expected "x", got ${JSON.stringify(HOSTILE)}`, ref: null };
  return { schema: "amc.eval-results/v1", runId: "0123456789abcdef", suiteId: HOSTILE, provider: { providerId: "stub", model: HOSTILE }, attemptsPerTask: 1,
    tasks: [{ taskId: HOSTILE, score: { attempts: 1, passes: 0, errors: 0 }, attempts: [{ attempt: 1, verdict: "fail", reason: HOSTILE,
      criteria: [{ id: HOSTILE, status: "fail", reason: "mismatch", detail: HOSTILE, checks: [check] }] }] }],
    summary: { attempts: 1, passes: 0, errors: 0 } } as unknown as EvalResults;
}

describe("HL-52 (c): the HTML renderer", () => {
  const html = renderResultsHtml(hostileResults(), CLAIM);

  it("leaves no hostile markup unescaped (asserted on the bytes)", () => {
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<a ");
    for (const tag of html.match(/<[^>]*>/g) ?? []) expect(tag).not.toMatch(/\s(src|href|on\w+)\s*=/i);
    expect(html.match(/<\/style>/g)).toHaveLength(1);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;/style&gt;");
  });

  it("is self-contained: a CSP that allows only inline style, no script element, no external reference", () => {
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/https?:\/\//);
    const tags = [...html.matchAll(/<\/?([a-zA-Z0-9!]+)/g)].map((match) => match[1]!.toLowerCase());
    for (const tag of tags) expect(["!doctype", "html", "head", "meta", "title", "style", "body", "h1", "h2", "p", "table", "thead", "tbody", "tr", "th", "td", "code"]).toContain(tag);
  });

  it("puts the CSP meta first in head, before the charset", () => {
    const head = html.slice(html.indexOf("<head>") + "<head>".length);
    expect(head.startsWith(`<meta http-equiv="Content-Security-Policy"`)).toBe(true);
    expect(head.indexOf("Content-Security-Policy")).toBeLessThan(head.indexOf("charset"));
  });

  it("carries the claim line, escaped", () => {
    expect(html).toContain(`<p class="claim">${CLAIM}</p>`);
  });

  it("is kept out of the evaluator identity, so the evaluator digest does not change", () => {
    expect(evaluatorModules()).not.toContain("eval/resultsHtml");
    expect(evaluatorModules().some((name) => name.startsWith("cli"))).toBe(false);
  });
});

describe("HL-52 (c): --html on eval suite run", () => {
  let ws: string, suiteDir: string, amcHome: string;
  const cwd = process.cwd();
  beforeEach(() => {
    amcHome = mkdtempSync(join(tmpdir(), "amc-html-home-")); vi.stubEnv("AMC_HOME", amcHome);
    ws = stubWorkspace("amc-html-ws-"); suiteDir = mkdtempSync(join(tmpdir(), "amc-html-suite-")); process.chdir(ws);
  });
  afterEach(() => { process.chdir(cwd); process.exitCode = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); removeWorkspace(ws); rmSync(suiteDir, { recursive: true, force: true }); rmSync(amcHome, { recursive: true, force: true }); });

  function cli(): (...args: string[]) => Promise<string> {
    const program = new Command(); program.command("eval"); registerEvalSuiteCommands(program);
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { logs.push(args.join(" ")); });
    return async (...args) => { logs.length = 0; process.exitCode = undefined; await program.parseAsync(["eval", "suite", ...args], { from: "user" }); return logs.join("\n"); };
  }

  it("writes the file with the claim line the command prints", async () => {
    const out = await cli()("run", writeRecordSuite(suiteDir), "--html", "report.html");
    expect(process.exitCode ?? 0).toBe(0);
    const html = readFileSync(join(ws, "report.html"), "utf8");
    const claim = out.split("\n").find((line) => line.startsWith("Claim: "))!;
    expect(claim).toBeDefined();
    expect(html).toContain(claim.replaceAll("&", "&amp;"));
    expect(html).toContain("record-suite");
    expect(out).toContain("report.html");
    expect(statSync(join(ws, "report.html")).mode & 0o777).toBe(0o600);
  });

  const caseInsensitive = () => existsSync(join(ws, "PROBE-CASE")) || (writeFileSync(join(ws, "probe-case"), ""), existsSync(join(ws, "PROBE-CASE")));
  it.each([
    ["an existing file", () => { writeFileSync(join(ws, "keep.html"), "precious"); return ["--html", "keep.html"]; }, "already exists; remove it first", "keep.html"],
    ["a directory", () => { mkdirSync(join(ws, "dir.html")); return ["--html", "dir.html"]; }, "already exists; remove it first", null],
    ["a symbolic link", () => { writeFileSync(join(ws, "target.html"), "precious"); symlinkSync(join(ws, "target.html"), join(ws, "link.html")); return ["--html", "link.html"]; }, "already exists; remove it first", "target.html"],
    ["a hard link to the --out file", () => { writeFileSync(join(ws, "hl.json"), "precious"); linkSync(join(ws, "hl.json"), join(ws, "hl.html")); return ["--out", "hl.json", "--html", "hl.html"]; }, "already exists; remove it first", "hl.json"],
    ["the --out path spelled another way", () => ["--out", "same.json", "--html", "./same.json"], "names the same file as --out", null],
    ["the --out path through a linked folder", () => { mkdirSync(join(ws, "real")); symlinkSync(join(ws, "real"), join(ws, "lnk")); return ["--out", "real/p.json", "--html", "lnk/p.json"]; }, "names the same file as --out", null],
    ["a missing folder", () => ["--html", "nodir/x.html"], "its folder does not exist", null],
    ["a folder that is a file", () => { writeFileSync(join(ws, "afile"), "x"); return ["--html", "afile/x.html"]; }, "its folder does not exist", null]
  ])("refuses %s before any attempt runs", async (_what, setup, message, kept) => {
    const args = setup();
    const rows = allEvents(ws).length;
    const out = await cli()("run", writeRecordSuite(suiteDir), ...args);
    expect(process.exitCode).toBe(1);
    expect(out).toContain(message);
    expect(existsSync(join(ws, ".amc", "eval", "runs"))).toBe(false);
    expect(allEvents(ws).length).toBe(rows);
    if (kept !== null) expect(readFileSync(join(ws, kept), "utf8")).toBe("precious");
  });

  it("the page write itself creates a new file only: an existing file or a link planted after the check is not written through", () => {
    writeFileSync(join(ws, "late.html"), "precious");
    expect(() => writeHtmlPage("late.html", undefined, "<p>page</p>")).toThrow("already exists; remove it first");
    expect(readFileSync(join(ws, "late.html"), "utf8")).toBe("precious");
    writeFileSync(join(ws, "victim.txt"), "precious");
    symlinkSync(join(ws, "victim.txt"), join(ws, "planted.html"));
    expect(() => writeHtmlPage("planted.html", undefined, "<p>page</p>")).toThrow();
    expect(readFileSync(join(ws, "victim.txt"), "utf8")).toBe("precious");
  });

  it("refuses CASE.JSON against --out case.json on a case-insensitive volume", async () => {
    if (!caseInsensitive()) return; // this volume tells the two names apart, so they are two files
    const out = await cli()("run", writeRecordSuite(suiteDir), "--out", "case.json", "--html", "CASE.JSON");
    expect(process.exitCode).toBe(1);
    expect(out).toContain("names the same file as --out");
    expect(existsSync(join(ws, ".amc", "eval", "runs"))).toBe(false);
  });
});
