/**
 * HL-52 (a): a paragraph of docs/COMMANDS_BY_JOB.md (moved there from the README) that cites a recorded run (`qualification/<record>/runs/<file>.txt`) quotes that run's
 * own output. Every code span in such a paragraph must occur in a run file the paragraph links, and no count marker may
 * sit in it: `gen-counts` rewrites a marker to today's count, which would make a dated quote say what the run never printed.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(process.cwd());
const RUN_LINK = /\]\((?:https:\/\/github\.com\/AgentMaturity\/AgentMaturityCompass\/blob\/main\/)?(qualification\/[^)\s]+\/runs\/[^)\s]+\.txt)\)/g;

/** README paragraphs (blank-line separated) that link at least one run file, with the files they link. */
function citingParagraphs(readme: string): Array<{ text: string; files: string[] }> {
  return readme.split(/\n\s*\n/).map((text) => ({ text, files: [...text.matchAll(RUN_LINK)].map((match) => match[1]!) })).filter((p) => p.files.length > 0);
}

describe("HL-52 (a): README quotes of recorded runs", () => {
  const readme = readFileSync(join(root, "docs/COMMANDS_BY_JOB.md"), "utf8");
  const paragraphs = citingParagraphs(readme);

  it("the README cites at least one recorded run file", () => {
    expect(paragraphs.length).toBeGreaterThan(0);
  });

  it("every linked run file exists", () => {
    for (const file of paragraphs.flatMap((p) => p.files)) expect(existsSync(join(root, file)), file).toBe(true);
  });

  it("every code span in a citing paragraph occurs in a run file it links", () => {
    for (const { text, files } of paragraphs) {
      const outputs = files.filter((file) => existsSync(join(root, file))).map((file) => readFileSync(join(root, file), "utf8"));
      const spans = [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);
      expect(spans.length, text).toBeGreaterThan(0);
      for (const span of spans) expect(outputs.some((output) => output.includes(span)), `${span} is not in ${files.join(", ")}`).toBe(true);
    }
  });

  it("the domain assess run is quoted from its record, exit code included", () => {
    const cited = paragraphs.find((p) => p.files.some((file) => file.endsWith("/domain-assess-health.txt")));
    expect(cited?.text).toContain("`# exit 1`");
    expect(cited?.text).toContain("`Industry Packs are locked.`");
    expect(readme).not.toMatch(/domain assess[^\n]*needs no licence/);
    expect(readme).not.toMatch(/`amc init` workspace it exited 0/);
  });

  it("no count marker sits in a paragraph that quotes a recorded run", () => {
    for (const { text } of paragraphs) expect(text).not.toMatch(/<!-- amc:count:/);
  });

  it("each citing paragraph also links the record's runs folder", () => {
    for (const { text, files } of paragraphs) {
      for (const folder of new Set(files.map((file) => `${dirname(file)}/`))) expect(text).toMatch(new RegExp(`\\]\\((?:https://github\\.com/[^)]+/blob/main/)?${folder}\\)`));
    }
  });
});
