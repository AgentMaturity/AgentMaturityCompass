import { stripVTControlCharacters } from "node:util";
import type { Command } from "commander";
import { beforeAll, describe, test, expect, vi } from "vitest";
import { surfaceCard, surfaceCards } from "../src/surfaces/surfaceCards.js";
import { lockVault } from "../src/vault/vault.js";
import { cliProgram } from "./helpers/cliProgram.js";
import { at } from "./settings/home.js";
import { ownWorkspace } from "./settings/workspace.js";
import { scoreToGrade, type LetterGrade } from "../src/unified/unifiedRun.js";

describe("unified run", () => {
  test("scoreToGrade maps correctly across full range", () => {
    const cases: Array<[number, LetterGrade]> = [
      [100, "A+"],
      [97, "A+"],
      [95, "A"],
      [93, "A"],
      [91, "A-"],
      [90, "A-"],
      [88, "B+"],
      [85, "B"],
      [83, "B"],
      [81, "B-"],
      [80, "B-"],
      [78, "C+"],
      [75, "C"],
      [73, "C"],
      [71, "C-"],
      [70, "C-"],
      [68, "D+"],
      [65, "D"],
      [63, "D"],
      [61, "D-"],
      [60, "D-"],
      [55, "F"],
      [0, "F"],
    ];
    for (const [score, expected] of cases) {
      expect(scoreToGrade(score), `score ${score} → ${expected}`).toBe(expected);
    }
  });

  test("scoreToGrade boundary values are correct", () => {
    // Just below each boundary
    expect(scoreToGrade(96)).toBe("A");
    expect(scoreToGrade(92)).toBe("A-");
    expect(scoreToGrade(89)).toBe("B+");
    expect(scoreToGrade(82)).toBe("B-");
    expect(scoreToGrade(76)).toBe("C");
    expect(scoreToGrade(72)).toBe("C-");
    expect(scoreToGrade(66)).toBe("D");
    expect(scoreToGrade(62)).toBe("D-");
    expect(scoreToGrade(59)).toBe("F");
  });

  test("renderUnifiedResult produces non-empty output", async () => {
    const { renderUnifiedResult } = await import("../src/unified/unifiedRenderer.js");
    const result = {
      agentId: "test-agent",
      ts: Date.now(),
      modules: [
        {
          name: "Score",
          icon: "①",
          grade: "B" as LetterGrade,
          score: 83,
          summary: "240 questions scored",
          issues: [],
        },
        {
          name: "Shield",
          icon: "②",
          grade: "C+" as LetterGrade,
          score: 77,
          summary: "119 packs: 92 passed, 27 failed",
          issues: ["injection: 2 scenarios failed"],
        },
      ],
      overallGrade: "B-" as LetterGrade,
      overallScore: 80,
      surfaceCoverage: { evaluated: 2, total: 8, pending: ["Enforce", "Vault", "Watch", "Comply", "Fleet", "Passport"], failed: [] },
      topFixes: [
        { action: "Fix injection defense", impact: "Shield → B+", command: "amc shield analyze" },
      ],
    };
    const output = renderUnifiedResult(result);
    expect(output).toContain("AMC Full Assessment");
    expect(output).toContain("test-agent");
    expect(output).toContain("Score");
    expect(output).toContain("Shield");
    expect(output).toContain("Overall Grade");
    expect(output).toContain("Surface coverage");
    expect(output).toContain("Top fixes");
    expect(output.length).toBeGreaterThan(200);

    // Escapes follow chalk: none for a pipe, a log file, NO_COLOR or --no-color (level 0), colour in a terminal.
    const { default: chalk } = await import("chalk");
    const level = chalk.level;
    try {
      chalk.level = 0;
      const plain = renderUnifiedResult(result);
      expect(plain).not.toContain("\x1b");
      expect(plain).toContain("Overall Grade:  B-");
      chalk.level = 3;
      const coloured = renderUnifiedResult(result);
      expect(coloured).toContain("\x1b[");
      expect(coloured).not.toMatch(/\u001b\[(?:37|97|38;[25];[0-9;]+)m/);
    } finally {
      chalk.level = level;
    }
  });

  test("renderCIAnnotations produces GitHub-compatible annotations", async () => {
    const { renderCIAnnotations } = await import("../src/unified/unifiedRenderer.js");
    const result = {
      agentId: "test-agent",
      ts: Date.now(),
      modules: [
        {
          name: "Shield",
          icon: "②",
          grade: "F" as LetterGrade,
          score: 30,
          summary: "many failures",
          issues: ["injection failed", "exfiltration failed"],
        },
        {
          name: "Watch",
          icon: "⑤",
          grade: "C" as LetterGrade,
          score: 73,
          summary: "partial",
          issues: ["no alerting"],
        },
      ],
      overallGrade: "D" as LetterGrade,
      overallScore: 63,
      surfaceCoverage: { evaluated: 2, total: 8, pending: [], failed: [] },
      topFixes: [],
    };
    const output = renderCIAnnotations(result);
    expect(output).toContain("::error title=AMC Shield::injection failed");
    expect(output).toContain("::error title=AMC Shield::exfiltration failed");
    expect(output).toContain("::warning title=AMC Watch::no alerting");
    expect(output).toContain("::notice title=AMC Overall Grade::D (63/100)");
  });

  // 2026-11-15: in a fresh folder amc run printed "Overall Grade: F (15/100)" with Vault "A+" while bare amc said the score was empty.
  test("shows no grade when AMC has seen nothing to assess", async () => {
    const { renderUnifiedResult, renderCIAnnotations } = await import("../src/unified/unifiedRenderer.js");
    const result = {
      agentId: "default",
      ts: Date.now(),
      modules: [
        { name: "Score", icon: "①", grade: "F" as LetterGrade, score: 0, summary: "235 questions scored, 235 below target", issues: ["Skills: 0.0/5.0"] },
        { name: "Vault", icon: "④", grade: "A+" as LetterGrade, score: 100, summary: "vault ready", issues: [] },
      ],
      overallGrade: "F" as LetterGrade,
      overallScore: 15,
      nothingToAssess: true,
      surfaceCoverage: { evaluated: 2, total: 8, pending: [], failed: [] },
      topFixes: [{ action: "Improve weakest dimensions", impact: "Score → F (+22.5 overall)", command: "amc improve" }],
    };
    const text = renderUnifiedResult(result).replace(/\x1b\[[0-9;]*m/g, "");
    expect(text).toContain("Overall Grade:  none yet");
    expect(text).toContain("nothing to grade");
    expect(text).not.toMatch(/15\/100|A\+|Grade:\s+F/);
    expect(text.match(/not graded yet/g)).toHaveLength(2);
    expect(text).toContain("amc improve");
    expect(text).not.toMatch(/\+22\.5|grade impact/);
    const ci = renderCIAnnotations(result);
    expect(ci).toContain("::notice title=AMC Overall Grade::none yet");
    expect(ci).not.toMatch(/::error|15\/100/);
    expect(renderUnifiedResult({ ...result, nothingToAssess: false }).replace(/\x1b\[[0-9;]*m/g, "")).toContain("(15/100)");
  });
});

describe("amc run in a folder before the first grade", () => {
  ownWorkspace();
  let program: Command;
  beforeAll(async () => { program = await cliProgram(); }, 120_000);

  async function run(...options: string[]): Promise<string> {
    vi.stubEnv("AMC_ASSURANCE_MODEL", undefined);
    vi.stubEnv("NO_COLOR", "1");
    const output: string[] = [], cwd = process.cwd(), exit = process.exitCode;
    const write = vi.spyOn(console, "log").mockImplementation((...words: unknown[]) => { output.push(words.join(" ")); });
    try {
      process.chdir(at.project);
      await program.parseAsync(["run", ...options], { from: "user" });
      return stripVTControlCharacters(output.join("\n")).trim();
    } finally { process.chdir(cwd); process.exitCode = exit; write.mockRestore(); }
  }

  test("each of the eight grades has the sentence of its card and the first steps come from the cards", async () => {
    const text = (await run()).replace(/\s+/g, " ");
    const cards = (await surfaceCards({ workspace: at.project, agentId: "default", sees: "all" })).filter(card => card.surface !== "a4");
    expect(cards).toHaveLength(8);
    for (const card of cards) {
      const name = card.surface[0]!.toUpperCase() + card.surface.slice(1);
      const heading = text.indexOf(name + " ·");
      expect(heading, name).toBeGreaterThan(0);
      expect(text.slice(heading).replace(/^[A-Za-z]+ ·+ — \(not graded yet\) /, "").startsWith(card.says)).toBe(true);
    }
    expect(text).toContain("Overall Grade: none yet");
    expect(text).toContain("Things to set up:");
    expect(text).toContain("1. Score: Confirm the key amc trust pin-monitor");
    expect(text).toContain("2. Shield: Choose an AI amc assurance run --agent default --pack security-starter --ai <company/name>");
    expect(text).toContain("3. Enforce: Review working rules amc rules update");
    expect(text).toContain("Improve: amc mechanic plan create");
    expect(text).not.toContain("grade impact");
  }, 120_000);

  test("--ci keeps the annotations and the coverage line", async () => {
    const text = await run("--ci");
    expect(text).toContain("::notice title=AMC Overall Grade::none yet");
    expect(text).toContain("Surface coverage:");
    expect(text).not.toContain("nobody has confirmed the key that signs the records");
  }, 120_000);

  test("--json keeps the eight module summaries and gives no grade", async () => {
    const text = await run("--json");
    const result = JSON.parse(text) as { modules: { name: string; summary: string }[] };
    expect(result).toMatchObject({ agentId: "default", nothingToAssess: true, overallGrade: null, overallScore: null });
    expect(result.modules).toHaveLength(8);
    expect(result.modules[0]).toMatchObject({ name: "Score", summary: expect.any(String) });
    expect(result).not.toHaveProperty("cards");
  }, 120_000);

  test("--score-only starts with the sentence of Score", async () => {
    const text = await run("--score-only");
    const card = await surfaceCard("score", { workspace: at.project, agentId: "default", sees: "all" });
    expect(card.says).toContain("nobody has confirmed the key");
    expect(text.split("\n")[0]).toBe(card.says);
  }, 120_000);

  test("--score-only tells a person how to sign when the keys are locked", async () => {
    lockVault(at.project);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    vi.stubEnv("AMC_VAULT_PASSPHRASE_FILE", undefined);
    const first = (await run("--score-only")).split("\n")[0];
    expect(first).toContain("AMC measured but could not sign the result");
    expect(first).toContain("Without that it shows no level.");
    expect(first).toContain("AMC_VAULT_PASSPHRASE_FILE");
  }, 120_000);

  test("--score-only --json prints only the diagnostic result", async () => {
    const result: unknown = JSON.parse(await run("--score-only", "--json"));
    expect(result).toMatchObject({ agentId: "default", runId: expect.any(String), claimEligible: false,
      evidenceStatus: "INSUFFICIENT_EVIDENCE", reportJsonSha256: expect.any(String), integrityIndex: null, score: null });
    expect(result).not.toHaveProperty("cards");
  }, 120_000);
});

test("amc run puts each card sentence directly below its own letter grade", async () => {
  const { SURFACES, SURFACE_WORDS } = await import("../src/surfaces/card.js");
  const { renderUnifiedResult } = await import("../src/unified/unifiedRenderer.js");
  const cards = SURFACES.filter(surface => surface !== "a4").map(surface => ({
    surface, agentId: "desk", state: "good" as const, at: 1, page: "./" + surface,
    facts: [], steps: [], brief: "Checked", says: `The answer for ${SURFACE_WORDS[surface].name}.`
  }));
  const modules = cards.map(({ surface }, i) => ({ name: SURFACE_WORDS[surface].name, icon: String(i),
    grade: i % 2 ? "A" as const : "B" as const, score: i % 2 ? 95 : 85, summary: "Internal summary", issues: [] }));
  const text = stripVTControlCharacters(renderUnifiedResult({
    agentId: "desk", ts: 1, modules, overallGrade: "A-", overallScore: 90,
    topFixes: [], surfaceCoverage: { evaluated: 8, total: 8, pending: [], failed: [] }
  }, { cards: [...cards].reverse() }));
  for (const { name, grade } of modules) {
    expect(text).toMatch(new RegExp(name + " ·+ " + grade + "\\n +The answer for " + name + "\\."));
  }
  expect(text).not.toContain("Internal summary");
});
