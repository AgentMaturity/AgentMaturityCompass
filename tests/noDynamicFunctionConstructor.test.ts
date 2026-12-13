/**
 * No file under src/ compiles text into code with the Function constructor, outside the allow list below (T-098).
 * The scan reads code tokens through the TypeScript parser, so comments and detection strings (text that scans for the
 * pattern rather than using it) do not match. A program embedded as a template string, the way worker bootstraps are
 * shipped, is parsed as code too.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ALLOWED: Readonly<Record<string, string>> = {
  "src/codemode/workerBootstrap.ts":
    "Code Mode's worker program; CodeModeRunner runs it only inside the OS sandbox and refuses to run unconfined.",
};

const root = process.cwd();

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:[cm]?ts|[cm]?js)$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [path] : [];
  });
}

/** Lines (1-based) where `Function(...)` or `new Function(...)` is called, including inside embedded programs. */
function functionConstructorLines(path: string, text: string): number[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression) && node.expression.text === "Function") {
      lines.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    }
    if (ts.isNoSubstitutionTemplateLiteral(node) && /\bFunction\s*\(/.test(node.text)) {
      const offset = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
      lines.push(...functionConstructorLines(`${path}#embedded.js`, node.text).map((line) => line + offset));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return lines;
}

function scan(): Map<string, number[]> {
  const found = new Map<string, number[]>();
  for (const path of sourceFiles(join(root, "src"))) {
    const lines = functionConstructorLines(path, readFileSync(path, "utf8"));
    if (lines.length > 0) found.set(relative(root, path).split(sep).join("/"), lines);
  }
  return found;
}

describe("no dynamic Function constructor under src/", () => {
  const found = scan();

  it("finds no Function constructor outside the allow list", () => {
    const offending = [...found].filter(([path]) => !(path in ALLOWED)).map(([path, lines]) => `${path}:${lines.join(",")}`);
    expect(offending).toEqual([]);
  });

  it("keeps no stale allow-list entry", () => {
    expect(Object.keys(ALLOWED).filter((path) => !found.has(path))).toEqual([]);
  });

  it("reads code tokens, not comments or detection strings", () => {
    expect(functionConstructorLines("a.ts", '// new Function("x")\nconst p = ["Function(", "new Function("];')).toEqual([]);
    expect(functionConstructorLines("a.ts", 'const f = new Function("return 1");\nconst g = Function("return 2");')).toEqual([1, 2]);
    expect(functionConstructorLines("a.ts", 'const program = String.raw`\nconst run = new Function("x");\n`;')).toEqual([2]);
  });
});
