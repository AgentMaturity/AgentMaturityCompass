/**
 * HL-52 (b): `scripts/gen-eval-table.mjs` renders the published eval results table in docs/EVAL_SUITES.md from
 * docs/eval-results/MANIFEST.json and the files it names. Every results file here is a test fixture in a temporary tree.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = pathToFileURL(resolve(process.cwd(), "scripts/gen-eval-table.mjs")).href;
const { checkEvalTable, writeEvalTable, renderEvalRegion, markdownCell } = await import(script) as {
  checkEvalTable: (root: string) => string[]; writeEvalTable: (root: string) => void; renderEvalRegion: (root: string) => string; markdownCell: (value: unknown) => string;
};

const EMPTY = "<!-- amc:table:eval -->\nNo recorded eval results are published yet.\n<!-- /amc:table:eval -->";
let root: string;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const doc = () => readFileSync(join(root, "docs", "EVAL_SUITES.md"), "utf8");
/** A test fixture results file, never a measured run. */
const fixture = (overrides: Record<string, unknown> = {}) => JSON.stringify({ schema: "amc.eval-results/v1", runId: "0123456789abcdef", suiteId: "fixture-suite",
  provider: { providerId: "fixture-provider", model: "fixture-model" }, startedAt: 1, endedAt: 2, attemptsPerTask: 1,
  tasks: [{ taskId: "t", attempts: [], score: { wilson95: null } }], summary: { tasks: 1, attempts: 4, passes: 3, errors: 0 }, ...overrides });
function publish(results: string, entry: Record<string, unknown> = {}): void {
  writeFileSync(join(root, "docs", "eval-results", "fixture.json"), results);
  writeFileSync(join(root, "docs", "eval-results", "MANIFEST.json"), JSON.stringify([{ file: "fixture.json", resultsSha256: sha(results), suite: "fixture-suite",
    recordedAt: "2026-12-01", amcCommit: "e9ade0ca5", ...entry }]));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-eval-table-"));
  mkdirSync(join(root, "docs", "eval-results"), { recursive: true });
  writeFileSync(join(root, "docs", "EVAL_SUITES.md"), `# Eval suites\n\n${EMPTY}\n\nAfter.\n`);
  writeFileSync(join(root, "docs", "eval-results", "MANIFEST.json"), "[]\n");
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe("HL-52 (b): the eval results table", () => {
  it("the committed repository holds the empty state, and its check passes", () => {
    expect(checkEvalTable(process.cwd())).toEqual([]);
    expect(readFileSync(join(process.cwd(), "docs", "EVAL_SUITES.md"), "utf8")).toContain(EMPTY);
    expect(JSON.parse(readFileSync(join(process.cwd(), "docs", "eval-results", "MANIFEST.json"), "utf8"))).toEqual([]);
  });

  it("with no entries the region reads that nothing is published", () => {
    expect(renderEvalRegion(root)).toBe(EMPTY);
    expect(checkEvalTable(root)).toEqual([]);
  });

  it("renders a row per entry from the file, and --check passes after --write", () => {
    publish(fixture());
    expect(checkEvalTable(root)).toEqual(["docs/EVAL_SUITES.md: the eval table region differs from the manifest; run node scripts/gen-eval-table.mjs --write"]);
    writeEvalTable(root);
    expect(doc()).toContain("| fixture-suite | fixture-provider | fixture-model | 4 | 3 | not recorded for the suite | 2026-12-01 |");
    expect(doc()).toContain("After.");
    expect(checkEvalTable(root)).toEqual([]);
  });

  it("fails on a digest mismatch, a missing file, a file that is not a results file, or an entry that is not strict", () => {
    publish(fixture()); writeEvalTable(root);
    writeFileSync(join(root, "docs", "eval-results", "fixture.json"), fixture({ summary: { tasks: 1, attempts: 4, passes: 4, errors: 0 } }));
    expect(checkEvalTable(root).join("\n")).toContain("fixture.json: sha256 differs from the manifest");
    rmSync(join(root, "docs", "eval-results", "fixture.json"));
    expect(checkEvalTable(root).join("\n")).toContain("fixture.json: missing");
    publish(fixture({ schema: "amc.eval-results/v0" }));
    expect(checkEvalTable(root).join("\n")).toContain("fixture.json: not an amc.eval-results/v1 file");
    publish(fixture({ summary: { attempts: 1, passes: 2, errors: 0 } }));
    expect(checkEvalTable(root).join("\n")).toContain("fixture.json: not an amc.eval-results/v1 file");
    publish(fixture(), { extra: 1 });
    expect(checkEvalTable(root).join("\n")).toContain("MANIFEST.json");
    publish(fixture(), { file: "../escape.json" });
    expect(checkEvalTable(root).join("\n")).toContain("MANIFEST.json");
    publish(fixture(), { suite: "another-suite" });
    expect(checkEvalTable(root).join("\n")).toContain("fixture.json: suite another-suite does not match the file's suiteId");
  });

  it("escapes hostile suite and model names for a table cell", () => {
    const hostile = "a|b`c<script>alert(1)</script>\n<!-- /amc:table:eval -->[x](javascript:alert(1))";
    publish(fixture({ suiteId: hostile, provider: { providerId: "p", model: hostile } }), { suite: hostile });
    writeEvalTable(root);
    const region = doc().split("<!-- amc:table:eval -->")[1]!.split("<!-- /amc:table:eval -->")[0]!;
    expect(region).not.toContain("<script>");
    expect(region).not.toContain("<!--");
    expect(region).not.toMatch(/[^\\]\|b/);
    expect(region).not.toMatch(/[^\\]`/);
    expect(region).not.toMatch(/[^\\]\]\(javascript:/);
    expect(region.trim().split("\n")).toHaveLength(3);
    expect(markdownCell("a|b")).toBe("a\\|b");
    expect(checkEvalTable(root)).toEqual([]);
  });

  it("refuses a results file that is a symbolic link, even to a good file", () => {
    const good = fixture();
    writeFileSync(join(root, "elsewhere.json"), good);
    symlinkSync(join(root, "elsewhere.json"), join(root, "docs", "eval-results", "fixture.json"));
    writeFileSync(join(root, "docs", "eval-results", "MANIFEST.json"), JSON.stringify([{ file: "fixture.json", resultsSha256: sha(good), suite: "fixture-suite", recordedAt: "2026-12-01", amcCommit: "e9ade0ca5" }]));
    expect(checkEvalTable(root).join("\n")).toContain("fixture.json: a symbolic link or outside docs/eval-results");
    expect(() => writeEvalTable(root)).toThrow(/symbolic link/);
    rmSync(join(root, "docs", "eval-results", "fixture.json"));
    writeFileSync(join(root, "docs", "eval-results", "real.json"), good);
    symlinkSync(join(root, "docs", "eval-results", "real.json"), join(root, "docs", "eval-results", "fixture.json"));
    expect(checkEvalTable(root).join("\n")).toContain("fixture.json: a symbolic link or outside docs/eval-results");
  });

  it("refuses duplicate entries: the same file, or the same digest", () => {
    const good = fixture();
    writeFileSync(join(root, "docs", "eval-results", "fixture.json"), good);
    writeFileSync(join(root, "docs", "eval-results", "copy.json"), good);
    const entry = (file: string) => ({ file, resultsSha256: sha(good), suite: "fixture-suite", recordedAt: "2026-12-01", amcCommit: "e9ade0ca5" });
    writeFileSync(join(root, "docs", "eval-results", "MANIFEST.json"), JSON.stringify([entry("fixture.json"), entry("fixture.json")]));
    expect(checkEvalTable(root).join("\n")).toContain("MANIFEST.json: entry 1 repeats a file or a digest");
    writeFileSync(join(root, "docs", "eval-results", "MANIFEST.json"), JSON.stringify([entry("fixture.json"), entry("copy.json")]));
    expect(checkEvalTable(root).join("\n")).toContain("MANIFEST.json: entry 1 repeats a file or a digest");
  });

  it("needs exactly one region in --check and --write", () => {
    writeFileSync(join(root, "docs", "EVAL_SUITES.md"), `# x\n\n${EMPTY}\n\n${EMPTY}\n`);
    expect(checkEvalTable(root)).toEqual(["docs/EVAL_SUITES.md: 2 eval table regions; exactly one is allowed"]);
    expect(() => writeEvalTable(root)).toThrow(/exactly one is allowed/);
    writeFileSync(join(root, "docs", "EVAL_SUITES.md"), "# x\n");
    expect(checkEvalTable(root)).toEqual(["docs/EVAL_SUITES.md: 0 eval table regions; exactly one is allowed"]);
    expect(() => writeEvalTable(root)).toThrow(/exactly one is allowed/);
  });

  it("a URL in a cell does not render as a link", () => {
    publish(fixture({ provider: { providerId: "https://x", model: "www.x" } }));
    writeEvalTable(root);
    const region = doc().split("<!-- amc:table:eval -->")[1]!;
    expect(region).not.toContain("https://");
    expect(region).not.toContain("www.");
    expect(checkEvalTable(root)).toEqual([]);
  });

  it("a manifest that is not JSON is named", () => {
    writeFileSync(join(root, "docs", "eval-results", "MANIFEST.json"), "{not json");
    expect(checkEvalTable(root).join("\n")).toContain("MANIFEST.json");
  });
});
