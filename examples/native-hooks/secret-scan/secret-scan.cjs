"use strict";
// AMC example PreToolUse hook: refuse a write whose new text holds a value in one of YOUR key shapes.
// AMC's own write-content guard (tools.yaml contentGuard) already refuses provider key shapes; this adds patterns AMC
// cannot know, such as your company's key prefix. Edit PATTERNS. Plain Node, no dependency; reads only its input.

/** Each entry: what to call it in the refusal, and the shape. Keep shapes specific so ordinary code is not refused. */
const PATTERNS = [
  { name: "an Acme API key", pattern: /\bacme_(?:live|test)_[A-Za-z0-9]{24,}\b/ },
  { name: "an Acme service token", pattern: /\bACME-SVC-[0-9a-f]{32}\b/ }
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

/** The first finding as AMC-readable words: the kind and the line, never the matched text. */
function check(tool, input) {
  for (const { text } of newText(tool, input)) {
    const lines = text.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const hit = PATTERNS.find(entry => entry.pattern.test(lines[index]));
      if (hit) return `secret-scan: the new text holds what looks like ${hit.name} (line ${index + 1}). Nothing was written; read the value from the environment.`;
    }
  }
  return null;
}

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { raw += chunk; });
process.stdin.on("end", () => {
  let input;
  try { input = JSON.parse(raw); } catch { process.stderr.write("secret-scan: the hook input could not be read\n"); process.exit(2); }
  const reason = check(input.tool_name, input.tool_input);
  if (reason) process.stdout.write(JSON.stringify({ decision: "deny", reason }));
});
