#!/usr/bin/env node
/**
 * Packs the program that every `amc` command starts (dist/cli.js and what it imports, about 3,900 files) into one file,
 * dist/amc-program.cjs, in which each part loads when it is first used. dist/amc.js starts it. No code is changed, added
 * or left out: each part stands in the file as it is in dist, and an import that ran at the start now runs at its first use.
 *
 * Kept as before:
 * - A part that does something while it loads (it registers itself, counts writes, checks the database engine) is loaded
 *   at the start. The rule finds these parts by itself: a top-level statement that is a call.
 * - `import.meta.url` is the address of the original file in dist, so files beside a part are found where they are.
 * - Packages stay in node_modules. Node finds their files by the rules for `import`, so AMC gets the same file of a package
 *   as without packing (some have a second one for `require`, some have none). dist/kernel/amcRuntime.js (a bundle with its own
 *   licences) and a part that asks `import.meta` for more than its address stay files of their own.
 */
import { build, transform } from "esbuild";
import { readFileSync, rmSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";

const dist = resolve(process.argv[2] ?? "dist"), output = resolve(dist, "amc-program.cjs");
/** What the packed file offers (src/packedProgram.ts names the same). */
const PROGRAMS = { cli: "./cli.js", hookForward: "./adapters/hookForward.js", codexForward: "./adapters/codex/codexForward.js",
  copyWorker: "./ops/backup/copyWorker.js" };
const OWN_FILE = new Set([resolve(dist, "kernel/amcRuntime.js")]);
const placeOf = file => relative(dist, file).split("\\").join("/");
const staysOwnFile = file => OWN_FILE.has(file) || /\bimport\.meta\.(?!url\b)\w/.test(readFileSync(file, "utf8"));

/** What a required module looks like to the code that imported it, the way Node shows it to an ES module. */
const BANNER = `"use strict";
const __amcDist = require("node:url").pathToFileURL(__dirname + "/").href;
const __amcTypes = require("node:util").types, __amcPath = require("node:url").fileURLToPath;
let __amcResolve;
const __amcFrom = name => require(__amcPath(__amcResolve(name)));
const __amcPackage = m => __amcTypes.isModuleNamespaceObject(m) ? m
  : Object.defineProperty(Object.create(typeof m === "object" || typeof m === "function" ? m : null), "default", { value: m, enumerable: true });`;

/** The module of `var x = require("…")` or `var x = __toESM(require("…"))`, the two forms in which esbuild writes an import. */
function requireOf(statement) {
  if (!ts.isVariableStatement(statement) || statement.declarationList.declarations.length !== 1) return null;
  const { name, initializer } = statement.declarationList.declarations[0];
  if (!initializer || !ts.isCallExpression(initializer) || !ts.isIdentifier(initializer.expression)) return null;
  const whole = initializer.expression.text === "__toESM", call = whole ? initializer.arguments[0] : initializer;
  if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.expression.text !== "require") return null;
  return { name: name.text, whole, from: call.arguments[0].text };
}
const isCall = statement => ts.isExpressionStatement(statement)
  && (ts.isCallExpression(statement.expression) || ts.isAwaitExpression(statement.expression));

/** One file of dist as CommonJS in which an import runs when the name is first used. */
async function onFirstUse(file, code) {
  const { code: text } = await transform(code, { format: "cjs", platform: "node", target: "node22", loader: "js", sourcefile: file, define: { "import.meta.url": "__amcUrl" } });
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const lazy = new Set(), changes = [];
  for (const statement of source.statements) {
    const found = requireOf(statement);
    if (found === null) continue;
    const { name, whole, from } = found, own = from.startsWith(".");
    const load = `${own || isBuiltin(from) ? "require" : "__amcFrom"}(${JSON.stringify(from)})`;
    const value = !whole ? load : !own ? `__amcPackage(${load})` : from.endsWith(".json") ? `{ default: ${load} }` : load;
    // esbuild gives names of its own (import_…) to every import except \`import * as name\`. Only those are replaced safely.
    const later = name.startsWith("import_") && !from.startsWith("node:");
    if (later) lazy.add(name);
    changes.push([statement.getStart(), statement.end, later ? `var ${name}; function ${name}_() { return ${name} ??= ${value}; }` : `var ${name} = ${value};`]);
  }
  const visit = node => {
    if (requireOf(node) !== null) return;
    if (ts.isIdentifier(node) && lazy.has(node.text) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node))
      changes.push([node.getStart(), node.end, `(${node.text}_())`]);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  let out = "", at = 0;
  for (const [from, to, words] of changes.sort((a, b) => a[0] - b[0])) { out += text.slice(at, from) + words; at = to; }
  return `const __amcUrl = __amcDist + ${JSON.stringify(placeOf(file))};\n${out}${text.slice(at)}`;
}

const parsed = file => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, false, ts.ScriptKind.JS);
const acts = file => file.endsWith(".js") && parsed(file).statements.some(isCall);

/** The parts that do something while they load, in the order in which Node loads them for this start file. */
function partsThatActAtTheStart(entry) {
  const seen = new Set(), acting = [];
  const walk = file => {
    if (seen.has(file) || !file.endsWith(".js") || staysOwnFile(file)) return;
    seen.add(file);
    const { statements } = parsed(file);
    for (const statement of statements)
      if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier?.text.startsWith("."))
        walk(resolve(dirname(file), statement.moduleSpecifier.text));
    if (file !== entry && statements.some(isCall)) acting.push(file);
  };
  walk(entry);
  return acting;
}

const programs = Object.entries(PROGRAMS).map(([name, from]) => ({ name, entry: resolve(dist, from), first: partsThatActAtTheStart(resolve(dist, from)) }));
const load = file => `require(${JSON.stringify(`./${placeOf(file)}`)});`;
const START = "exports.resolveWith = resolve => { __amcResolve = resolve; };\n" + programs.map(({ name, entry, first }) => `exports.${name} = () => { ${first.map(load).join(" ")} return ${load(entry)} };`).join("\n");
const result = await build({
  stdin: { contents: START, resolveDir: dist, sourcefile: "start.cjs", loader: "js" }, outfile: output, bundle: true, format: "cjs", platform: "node", target: "node22", packages: "external",
  minifyWhitespace: true, legalComments: "inline", logLevel: "warning", metafile: true, banner: { js: BANNER },
  plugins: [{ name: "amc-first-use", setup(api) {
    // A namespace of its own: esbuild would read these files as ES modules because package.json says so.
    api.onResolve({ filter: /.*/ }, args => {
      if (!args.path.startsWith(".")) return { path: args.path, external: true };
      const file = resolve(args.resolveDir, args.path);
      // The path stands in the packed file, so it is the place in dist and never the folder of the person who builds.
      return staysOwnFile(file) ? { path: `./${placeOf(file)}`, external: true } : { path: placeOf(file), namespace: "amc" };
    });
    api.onLoad({ filter: /.*/, namespace: "amc" }, async args => {
      const path = resolve(dist, args.path), code = readFileSync(path, "utf8").replace(/^#!.*/, ""), resolveDir = dirname(path);
      if (path.endsWith(".json")) return { contents: code, loader: "json", resolveDir };
      return { contents: await onFirstUse(path, code), loader: "js", resolveDir };
    });
  } }]
});
const known = new Set(programs.flatMap(one => [one.entry, ...one.first]));
const skipped = Object.keys(result.metafile.inputs).filter(input => input.startsWith("amc:")).map(input => resolve(dist, input.slice(4))).filter(file => !known.has(file) && acts(file));
if (skipped.length > 0) {
  rmSync(output);
  throw new Error(`pack-program: ${skipped.map(placeOf).join(", ")} does something while it loads, and only a part that is loaded later brings it. The packed program would do that too late. Put the call into a function that the part's users call.`);
}
console.log(`pack-program: ${relative(process.cwd(), output)} ${(statSync(output).size / 1e6).toFixed(1)} MB, ${Object.keys(result.metafile.inputs).length} parts, loaded at the start: ${programs.map(one => `${one.name}: ${one.first.map(placeOf).join(", ") || "none"}`).join("; ")}`);
