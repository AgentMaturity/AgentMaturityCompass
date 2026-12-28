import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";

const CONSOLE = fileURLToPath(new URL("../../src/console/", import.meta.url));
/** `early`: the names of other scripts that a script needs while it runs. What stands inside a function runs later. */
interface Script { readonly from: readonly string[]; readonly early: readonly (readonly [string, string])[]; readonly functions: ReadonlySet<string> }

function readScript(file: string): Script {
  const { statements } = ts.createSourceFile(file, readFileSync(join(CONSOLE, "assets", file), "utf8"), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const from: string[] = [], early: [string, string][] = [], names = new Map<string, readonly [string, string]>();
  for (const one of statements) {
    if (!(ts.isImportDeclaration(one) || ts.isExportDeclaration(one)) || !one.moduleSpecifier || !ts.isStringLiteral(one.moduleSpecifier) || !one.moduleSpecifier.text.startsWith(".")) continue;
    const other = normalize(join(dirname(file), one.moduleSpecifier.text));
    from.push(other);
    const parts = ts.isImportDeclaration(one) ? one.importClause?.namedBindings : undefined;
    if (parts && ts.isNamedImports(parts)) for (const { name, propertyName } of parts.elements) names.set(name.text, [other, (propertyName ?? name).text]);
  }
  const look = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isFunctionLike(node)) return;
    const found = ts.isIdentifier(node) ? names.get(node.text) : undefined, { parent } = node;
    if (found && !((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) && parent.name === node)) early.push([...found]);
    ts.forEachChild(node, look);
  };
  statements.forEach(look);
  return { from, early, functions: new Set(statements.flatMap((one) => ts.isFunctionDeclaration(one) && one.name ? [one.name.text] : [])) };
}

// A browser runs the scripts of a page one after the other. In a circle of imports one of them runs before another one that it
// needs, and when it uses a name of that one at once, the whole page stays empty.
test("every page starts: no script uses a name before the script that has it ran", () => {
  const scripts = new Map<string, Script>(), problems = new Set<string>();
  const script = (file: string): Script => { const known = scripts.get(file) ?? readScript(file); scripts.set(file, known); return known; };
  const pages = readdirSync(join(CONSOLE, "pages")).filter((name) => name.endsWith(".html"));
  const starts = pages.flatMap((page) => [...readFileSync(join(CONSOLE, "pages", page), "utf8").matchAll(/<script[^>]*type="module"[^>]*src="[^"]*assets\/([^"]+)"/g)].map(([, file]) => ({ page, file: normalize(file!) })));
  expect(starts.length).toBeGreaterThanOrEqual(pages.length);
  for (const { page, file } of starts) {
    const begun = new Set<string>(), ran = new Set<string>();
    const run = (one: string): void => {
      if (begun.has(one)) return;
      begun.add(one);
      const { from, early } = script(one);
      from.forEach(run);
      for (const [other, name] of early) if (!ran.has(other) && !script(other).functions.has(name)) problems.add(`${page}: ${one} needs ${name} of ${other} too early`);
      ran.add(one);
    };
    run(file);
  }
  expect([...problems]).toEqual([]);
});
