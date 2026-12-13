// Descriptions and membership come from the built CLI. Keep the reviewed classification in the table.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const file = "docs/security/verifier-inventory.md";
const source = readFileSync(file, "utf8");
const policy = new Map();
for (const row of source.split("\n").filter(line => line.startsWith("| `amc "))) {
  const [command, , kind, rule] = row.slice(2, -2).split(" | ");
  if (!kind || !rule || policy.has(command)) throw Error("Missing or duplicate review for " + command);
  policy.set(command, { kind, rule });
}
const { commands } = JSON.parse(execFileSync(process.execPath, ["dist/cli.js", "commands", "--json"],
  { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }));
const rows = commands.filter(item => /(^|[ -])verify($|[ -])/.test(item.path)).map(item => {
  const command = "`amc " + item.path + "`";
  const review = policy.get(command);
  if (!review) throw Error("Classify the new verification command and document its trust inputs first: " + command);
  policy.delete(command);
  const description = (item.description || "(no description registered)").replaceAll("|", "&#124;").replace(/\s+/g, " ");
  return "| " + [command, description, review.kind, review.rule].join(" | ") + " |";
});
if (policy.size) throw Error("Review obsolete rows: " + [...policy.keys()].join(", "));
const start = source.indexOf("| `amc ");
const end = source.indexOf("\n\n## Notes", start);
if (start < 0 || end < 0) throw Error("Cannot locate verification inventory");
const next = source.slice(0, start) + rows.join("\n") + source.slice(end);
if (process.argv.includes("--write")) writeFileSync(file, next);
else if (next !== source) throw Error("Run node scripts/gen-verifier-inventory.mjs --write");
console.log("Checked " + rows.length + " verification commands.");
