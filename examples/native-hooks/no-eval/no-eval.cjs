"use strict";
// AMC example PreToolUse hook: refuse a write that adds eval(, new Function( or an assignment to document.cookie.
// Plain Node, no dependency; reads only its input. It reads text, not a parse: a match inside a string or a comment
// is refused too, and code built at run time (window["ev" + "al"]) is not seen.

const RULES = [
  { name: "a call to eval", pattern: /(?:^|[^\w$.])eval\s*\(/ },
  { name: "new Function", pattern: /\bnew\s+Function\s*\(/ },
  { name: "an assignment to document.cookie", pattern: /\bdocument\.cookie\s*(?:\+=|=(?!=))/ }
];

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

function check(tool, input) {
  for (const { text } of newText(tool, input)) {
    const lines = text.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const hit = RULES.find(rule => rule.pattern.test(lines[index]));
      if (hit) return `no-eval: the new text adds ${hit.name} (line ${index + 1}). Nothing was written; use a parser or a plain function instead.`;
    }
  }
  return null;
}

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { raw += chunk; });
process.stdin.on("end", () => {
  let input;
  try { input = JSON.parse(raw); } catch { process.stderr.write("no-eval: the hook input could not be read\n"); process.exit(2); }
  const reason = check(input.tool_name, input.tool_input);
  if (reason) process.stdout.write(JSON.stringify({ decision: "deny", reason }));
});
