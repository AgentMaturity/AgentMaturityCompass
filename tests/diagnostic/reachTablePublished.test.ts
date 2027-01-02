import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { questionBank } from "../../src/diagnostic/questionBank.js";
import { levelReach, reachableLevel } from "../../src/diagnostic/levelSemantics.js";

// Keep the numerical source in one place. This is a review list, not another hand-maintained tally.
const review = [
  "docs/EXECUTIVE_OVERVIEW.md", "docs/AFTER_FIRST_SCORE.md", "docs/FIRST_FIVE_MINUTES.md", "docs/GETTING_STARTED.md",
  "docs/SECURITY.md", "docs/VALIDITY_STUDY_PREREGISTRATION.md", "spec/validity/preregistration-v1.json",
  "website/index.html", "website/blog.html", "website/llms.txt", "website/compliance.html", "website/methodology.html",
  "website/docs/methodology.html", "website/docs/getting-started.html", "website/lite.html", "website/executive.html",
  "website/vs-promptfoo.html", "website/docs/competitive-analysis.md", "website/figures/levels.json"
];
const advice = "Reach changes need a new methodology version. Review " + review.join(", ");
const source = (file: string) => readFileSync(file, "utf8");
const files = ["docs/COMMANDS_BY_JOB.md", "docs/SCORING_METHODOLOGY.md"];
const { total, canReach } = levelReach(questionBank);

function row(file: string, level: string) {
  const cell = file === "docs/COMMANDS_BY_JOB.md" ? `**${level}**` : level;
  const lines = source(file).split(/\r?\n/).filter(line => line.startsWith("|") && line.split("|")[1]?.trim() === cell
    && (file === "docs/COMMANDS_BY_JOB.md" || /\|\s*\d+ of \d+\s*\|$/.test(line.trim())));
  expect(lines, `${file} ${level}. ${advice}`).toHaveLength(1);
  return lines[0]!.trim().split("|").at(-2)?.trim() ?? "";
}

test.each(files)("%s maturity table states the reach the code computes", file => {
  for (const [level, count] of Object.entries(canReach)) {
    const pattern = file === "docs/COMMANDS_BY_JOB.md" ? /^(\d+) of (\d+)(?:\s+\([^)]+\))?$/ : /^(\d+) of (\d+)$/;
    expect(pattern.exec(row(file, level))?.slice(1).map(Number), `${file} ${level}. ${advice}`).toEqual([count, total]);
  }
});
test("both documents state how many questions cannot rise above L1", () => {
  for (const file of files) {
    const lines = source(file).split(/\r?\n/);
    const lastCell = row(file, "L5");
    const last = lines.findIndex(line => /^\|\s*(?:\*\*)?L5(?:\*\*)?\s*\|/.test(line) && line.includes(lastCell));
    const after = lines.slice(last + 1, last + 4).join(" ");
    expect(after, `${file} L1. ${advice}`).toMatch(new RegExp(`\\b${total - canReach.L2} of (?:the )?${total} (?:default )?questions cannot rise above L1\\b`));
  }
});
test("the list of commands names the only question that can reach L3 and above", () => {
  for (const level of [3, 4, 5]) {
    const ids = questionBank.filter(question => reachableLevel(question) >= level).map(question => question.id);
    const cell = row("docs/COMMANDS_BY_JOB.md", "L" + level);
    expect(cell.match(/AMC-[\w.-]+/g), advice).toEqual(ids);
  }
});
test("each current page on the review list names the bank's size", () => {
  for (const file of review) expect(source(file).includes(String(total)), file).toBe(true);
});
