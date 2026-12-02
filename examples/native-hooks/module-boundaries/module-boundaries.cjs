"use strict";
// AMC example PreToolUse hook: refuse a write to a file under one directory that adds an import from another.
// Edit FORBIDDEN. Plain Node, no dependency; reads only its input. Relative imports are resolved against the file's
// folder; a bare import is compared as written, so a path alias (@/db) or a package name is not resolved.
const path = require("node:path");

/** Workspace-relative folders, each ending in "/": files under `from` may not import anything under `to`. */
const FORBIDDEN = [
  { from: "src/ui/", to: "src/db/", why: "UI code reaches the database through src/api/." }
];

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["']([^"']+)["']/g;

/** The new text of a write, per file: fs.write's content, fs.edit's replacements, a patch's added lines. */
function newText(tool, input) {
  if (input === null || typeof input !== "object") return [];
  if (tool === "fs.write") return typeof input.content === "string" ? [{ path: input.path, text: input.content }] : [];
  if (tool === "fs.edit") {
    const edits = Array.isArray(input.edits) ? input.edits : [{ replace: input.replace }];
    return [{ path: input.path, text: edits.map(edit => (edit && typeof edit.replace === "string" ? edit.replace : "")).join("\n") }];
  }
  if (tool !== "apply_patch" || typeof input.patch !== "string") return [];
  const files = [];
  let current = null;
  for (const line of input.patch.split(/\r?\n/)) {
    const header = /^\*\*\* (?:Add File|Update File|Move to): (.+)$/.exec(line);
    if (header) { current = { path: header[1].trim(), lines: [] }; files.push(current); continue; }
    if (current && line.startsWith("+")) current.lines.push(line.slice(1));
  }
  return files.map(file => ({ path: file.path, text: file.lines.join("\n") }));
}

/** A workspace-relative path with forward slashes, or null when it lies outside the workspace. */
function relativeTo(cwd, file) {
  const posix = String(file).replace(/\\/g, "/");
  const relative = path.posix.normalize(path.isAbsolute(posix) ? path.relative(cwd, posix).replace(/\\/g, "/") : posix);
  return relative.startsWith("../") ? null : relative.replace(/^\.\//, "");
}

function check(cwd, tool, input) {
  for (const { path: file, text } of newText(tool, input)) {
    const from = typeof file === "string" ? relativeTo(cwd, file) : null;
    if (from === null) continue;
    const rules = FORBIDDEN.filter(rule => from.startsWith(rule.from));
    if (rules.length === 0) continue;
    const lines = text.split("\n");
    for (let index = 0; index < lines.length; index++) {
      for (const match of lines[index].matchAll(IMPORT)) {
        const spec = match[1];
        const target = spec.startsWith(".") ? path.posix.normalize(path.posix.join(path.posix.dirname(from), spec)) : spec;
        const rule = rules.find(candidate => `${target}/`.startsWith(candidate.to));
        if (rule) return `module-boundaries: a file under ${rule.from} may not import from ${rule.to} (line ${index + 1}). Nothing was written. ${rule.why}`;
      }
    }
  }
  return null;
}

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { raw += chunk; });
process.stdin.on("end", () => {
  let input;
  try { input = JSON.parse(raw); } catch { process.stderr.write("module-boundaries: the hook input could not be read\n"); process.exit(2); }
  const reason = check(typeof input.cwd === "string" ? input.cwd : process.cwd(), input.tool_name, input.tool_input);
  if (reason) process.stdout.write(JSON.stringify({ decision: "deny", reason }));
});
