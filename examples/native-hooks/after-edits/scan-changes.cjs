"use strict";
// AMC example after-edit check: scan the files changed in this git working tree for the three things the hook examples
// refuse (a company key shape, eval-like calls, an import across a forbidden folder boundary). Prints file:line and
// what was found, never the matched text; exits 1 on a finding, 2 when the changed files cannot be listed.
// It runs after the turn's edits, so it reports and does not prevent. Plain Node and git; reads only this working tree.
const { spawnSync } = require("node:child_process");
const { readFileSync, statSync } = require("node:fs");
const path = require("node:path");

// Keep these tables in step with the hooks you installed (secret-scan, no-eval, module-boundaries).
const PATTERNS = [
  { name: "an Acme API key", pattern: /\bacme_(?:live|test)_[A-Za-z0-9]{24,}\b/ },
  { name: "an Acme service token", pattern: /\bACME-SVC-[0-9a-f]{32}\b/ },
  { name: "a call to eval", pattern: /(?:^|[^\w$.])eval\s*\(/ },
  { name: "new Function", pattern: /\bnew\s+Function\s*\(/ },
  { name: "an assignment to document.cookie", pattern: /\bdocument\.cookie\s*(?:\+=|=(?!=))/ }
];
const FORBIDDEN = [{ from: "src/ui/", to: "src/db/" }];
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["']([^"']+)["']/g;
const MAX_BYTES = 1024 * 1024;

function git(args) {
  const run = spawnSync("git", ["-c", "core.quotepath=off", ...args, "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return run.status === 0 ? run.stdout.split("\0").filter(Boolean) : null;
}

// ponytail: changed since the last commit plus untracked files; in a repository with no commit yet, every tracked file.
const tracked = git(["diff", "--name-only", "--relative", "HEAD"]) ?? git(["ls-files", "--cached"]);
const untracked = git(["ls-files", "--others", "--exclude-standard"]);
if (tracked === null || untracked === null) {
  console.error("scan-changes: this is not a git working tree, so the changed files are unknown.");
  process.exit(2);
}

const findings = [];
for (const file of [...new Set([...tracked, ...untracked])].sort()) {
  let text;
  try {
    if (!statSync(file).isFile() || statSync(file).size > MAX_BYTES) continue;
    text = readFileSync(file, "utf8");
  } catch { continue; } // deleted or unreadable: nothing to scan
  if (text.includes("\0")) continue;
  const rules = FORBIDDEN.filter(rule => file.startsWith(rule.from));
  text.split("\n").forEach((line, index) => {
    for (const hit of PATTERNS.filter(entry => entry.pattern.test(line))) findings.push(`${file}:${index + 1}: ${hit.name}`);
    for (const match of line.matchAll(IMPORT)) {
      const spec = match[1];
      const target = spec.startsWith(".") ? path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)) : spec;
      const rule = rules.find(candidate => `${target}/`.startsWith(candidate.to));
      if (rule) findings.push(`${file}:${index + 1}: an import from ${rule.to} in a file under ${rule.from}`);
    }
  });
}

if (findings.length > 0) {
  console.log(findings.join("\n"));
  process.exit(1);
}
