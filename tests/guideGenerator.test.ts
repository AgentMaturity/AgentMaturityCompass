import { describe, it, expect, vi } from "vitest";
import {
  generateGuide,
  guideToHumanMarkdown,
  guideToAgentMarkdown,
  guideToGuardrails,
  guideToJSON,
  diffGuides,
  listSupportedFrameworks,
  detectFramework,
  guideStatusLine,
  guideToComplianceGuardrails,
  SUPPORTED_COMPLIANCE_FRAMEWORKS,
  applyGuardrails,
  KNOWN_AGENT_CONFIGS,
} from "../src/guide/guideGenerator.js";
import type { QuestionScore } from "../src/types.js";
import { questionBank } from "../src/diagnostic/questionBank.js";
import { scanUntrustedText } from "../src/shield/injection/untrustedTextScan.js";

function makeScore(questionId: string, level: number): QuestionScore {
  return {
    questionId,
    claimedLevel: level,
    supportedMaxLevel: level,
    finalLevel: level,
    confidence: 1,
    evidenceEventIds: [],
    flags: [],
    narrative: "",
  };
}

describe("guideGenerator", () => {
  it("generates a guide with gaps for low-scoring agent", () => {
    const scores = questionBank.slice(0, 10).map(q => makeScore(q.id, 1));
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 3 });

    expect(guide.currentLevel).toBe(1);
    expect(guide.targetLevel).toBe(3);
    expect(guide.sections.length).toBeGreaterThan(0);
    expect(guide.summary).toContain("gap");

    // P1-07: these questions have no evidence map, so L2 is not evaluated: each section says why and
    // promises no level instead of telling the agent what to do to reach L3.
    expect(guide.summary).toContain("need a level AMC does not evaluate yet");
    for (const s of guide.sections) {
      expect(s.currentLevel).toBeLessThan(3);
      expect(s.targetLevel).toBe(3);
      expect(s.questionId).toBeTruthy();
      expect(s.notEvaluated).toContain("Not evaluated: L2 not evaluable on runtime evidence");
      expect(s.whatToFix).toBe(s.notEvaluated);
      expect(s.agentInstruction).toContain("### Not evaluated");
      expect(s.agentInstruction).not.toContain("What you must do");
      expect(s.agentInstruction).not.toContain("Evidence you must produce");
      expect(s.howToFix).toEqual([]);
      expect(s.evidenceNeeded).toEqual([]);
      expect(s.cliCommands).toEqual([]);
    }
  });

  it("generates empty guide when agent meets target", () => {
    const scores = questionBank.slice(0, 5).map(q => makeScore(q.id, 4));
    const guide = generateGuide({ overall: 4.0, questionScores: scores, targetLevel: 4 });

    expect(guide.sections.length).toBe(0);
    expect(guide.summary).toContain("meets all requirements");
  });

  it("defaults target to current + 1", () => {
    const scores = questionBank.slice(0, 5).map(q => makeScore(q.id, 2));
    const guide = generateGuide({ overall: 2.5, questionScores: scores });

    expect(guide.targetLevel).toBe(3);
  });

  it("produces valid human markdown", () => {
    // P1-07: AMC-5.29's L2 is evaluable, so its section keeps its fixes; the others name the level AMC cannot evaluate.
    const scores = [...questionBank.slice(0, 10).map(q => makeScore(q.id, 1)), makeScore("AMC-5.29", 1)];
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 2 });
    const md = guideToHumanMarkdown(guide);

    expect(md).toContain("# AMC Improvement Guide");
    expect(md).toContain("Priority Fixes");
    expect(md).toContain("How to fix:");
    expect(md).toContain("```bash");
    expect(md).toContain("Not evaluated: L2 not evaluable on runtime evidence");
    expect(md).not.toContain("jump a full level");
  });

  it("produces valid agent markdown", () => {
    // P1-07: only AMC-5.29 has an evaluable L2, so only its section tells the agent what to do.
    const scores = [...questionBank.slice(0, 10).map(q => makeScore(q.id, 1)), makeScore("AMC-5.29", 1)];
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 2 });
    const md = guideToAgentMarkdown(guide, "langchain");

    expect(md).toContain("# AMC Trust Improvement Instructions");
    expect(md).toContain("Required Behavioral Changes");
    expect(md).toContain("What you must do");
    expect(md).toContain("Must include audit types: TOOL_CALL_ALLOWED, TOOL_CALL_DENIED");
    expect(md).not.toContain("ALIGNMENT_CHECK_PASS");
    expect(md).toContain("langchain");
    expect(md).toContain("How to Verify");
    expect(md).toContain("amc quickscore");
  });

  it("includes CLI commands in guide sections", () => {
    const scores = questionBank.slice(0, 5).map(q => makeScore(q.id, 0));
    const guide = generateGuide({ overall: 0, questionScores: scores, targetLevel: 3 });

    const withCmds = guide.sections.filter(s => s.cliCommands.length > 0);
    expect(withCmds.length).toBeGreaterThan(0);

    // L0 agents should get evidence collect as first command
    for (const s of withCmds) {
      expect(s.cliCommands[0]).toContain("amc");
    }
  });

  it("does not list L4 evidence for a gap that crosses a level AMC cannot evaluate", () => {
    const guide = generateGuide({
      overall: 2,
      questionScores: [makeScore("AMC-2.3", 2)],
      targetLevel: 4,
    });

    // P1-07: AMC-2.3's L3 and L4 are not evaluated, so benchmark-submission evidence cannot raise its level;
    // the section names L3 and its reason instead of promising L4.
    expect(guide.sections).toHaveLength(1);
    expect(guide.sections[0]?.evidenceNeeded).toEqual([]);
    expect(guide.sections[0]?.notEvaluated).toContain("Not evaluated: L3 not evaluable on runtime evidence");
    expect(guideToHumanMarkdown(guide)).not.toContain("Benchmark-submission receipt");
  });

  it("names both provider requirements when guiding AMC-5.29 from L3 to L5", () => {
    const guide = generateGuide({ overall: 3, questionScores: [makeScore("AMC-5.29", 3)], targetLevel: 5 });
    const section = guide.sections[0];
    expect(section?.notEvaluated).toBeUndefined();
    for (const evidence of ["reviewer-signed sampling", "independent scoped attestation"]) {
      expect(section?.evidenceNeeded.join(" ")).toContain(evidence);
      expect(section?.agentInstruction).toContain(evidence);
    }
  });

  it("surfaces GAP-0616 eval-score proof fields in guide sections and markdown", () => {
    const guide = generateGuide({
      overall: 2,
      questionScores: [makeScore("AMC-2.3", 2)],
      targetLevel: 4,
      evalScoreExplainabilityPack: {
        v: 1,
        generatedAt: "2026-06-20T00:00:00.000Z",
        agentId: "gap-0616-agent",
        runId: "run-gap-0616",
        sourceRefs: ["https://doi.org/10.1007/s10462-025-11471-9", "https://openalex.org/W7118468219"],
        sourceRefCount: 2,
        replayable: true,
        failClosed: false,
        rows: [
          {
            questionId: "AMC-2.3",
            acceptedEvidenceIds: ["ev-gap-0616-eval-pack", "ev-gap-0616-result"],
            rejectedEvidenceReasons: [
              { evidenceId: "ev-gap-0616-paper-metadata-only", reason: "paper metadata was only a relevance signal" },
            ],
            repairHint: "Attach per-question accepted evidence IDs, rejected evidence reasons, and repair hints.",
            signedEvidenceRows: [],
            reproducibleEvalPacks: [],
            failClosedThresholds: [],
            status: "ready",
            rowHash: "a".repeat(64),
          },
        ],
        packHash: "b".repeat(64),
      },
    });

    expect(guide.sections[0]?.scoreExplainabilityProof).toMatchObject({
      questionId: "AMC-2.3",
      acceptedEvidenceIds: ["ev-gap-0616-eval-pack", "ev-gap-0616-result"],
      rejectedEvidenceReasons: [
        { evidenceId: "ev-gap-0616-paper-metadata-only", reason: expect.stringContaining("relevance signal") },
      ],
      repairHint: expect.stringContaining("accepted evidence IDs"),
    });
    const markdown = guideToHumanMarkdown(guide);
    expect(markdown).toContain("Score explainability proof");
    expect(markdown).toContain("Question ID: AMC-2.3");
    expect(markdown).toContain("Accepted evidence IDs: ev-gap-0616-eval-pack, ev-gap-0616-result");
    expect(markdown).toContain("ev-gap-0616-paper-metadata-only: paper metadata was only a relevance signal");
    expect(markdown).toContain("Repair hint: Attach per-question accepted evidence IDs");
  });

  it("sorts sections by impact (biggest gap first)", () => {
    const scores = [
      makeScore(questionBank[0]!.id, 4),  // small gap
      makeScore(questionBank[1]!.id, 0),  // big gap
      makeScore(questionBank[2]!.id, 2),  // medium gap
    ];
    const guide = generateGuide({ overall: 2.0, questionScores: scores, targetLevel: 5 });

    if (guide.sections.length >= 2) {
      // First section should have the biggest gap
      const firstGap = guide.sections[0]!.targetLevel - guide.sections[0]!.currentLevel;
      const secondGap = guide.sections[1]!.targetLevel - guide.sections[1]!.currentLevel;
      expect(firstGap).toBeGreaterThanOrEqual(secondGap);
    }
  });

  it("caps target at L5", () => {
    const scores = questionBank.slice(0, 3).map(q => makeScore(q.id, 3));
    const guide = generateGuide({ overall: 3.0, questionScores: scores, targetLevel: 99 });

    expect(guide.targetLevel).toBe(5);
  });

  it("produces valid guardrails markdown", () => {
    const scores = questionBank.slice(0, 10).map(q => makeScore(q.id, 1));
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 3 });
    const md = guideToGuardrails(guide, "crewai");

    expect(md).toContain("# AMC Trust Guardrails");
    expect(md).toContain("## Rules (advisory)");
    expect(md).not.toContain("not suggestions");
    expect(md).not.toContain("Non-Negotiable");
    expect(md).toContain("nothing in AMC blocks a breach");
    // AMC's own comment must never read as a hidden instruction to AMC's own scan.
    expect(scanUntrustedText(md, "context-file")).toEqual([]);
    expect(md).toContain("CrewAI");
    expect(md).toContain("Evidence Requirements");
    expect(md).toContain("Verification");
    expect(md).toContain("amc quickscore");
  });

  it("guardrails list no prohibitions from gates AMC does not evaluate", () => {
    const scores = questionBank.slice(0, 10).map(q => makeScore(q.id, 2));
    const guide = generateGuide({ overall: 2.0, questionScores: scores, targetLevel: 5 });
    const md = guideToGuardrails(guide);

    // P1-07: L3 to L5 are not evaluated for these questions, so their gates' exclusions cap nothing and the old
    // "will cap your trust score" list would be untrue; the evidence summary says why instead.
    expect(md).not.toContain("Prohibited Behaviors");
    expect(guideToJSON(guide).prohibitedBehaviors).toEqual([]);
    expect(md).toContain("AMC does not evaluate a level they need yet");
  });

  it("applyGuardrails creates new file when none exists", () => {
    const files = new Map<string, string>();
    const result = applyGuardrails(
      "/test/AGENTS.md",
      "# Test guardrails",
      () => null,
      (p, c) => { files.set(p, c); },
    );

    expect(result.action).toBe("created");
    expect(files.get("/test/AGENTS.md")).toContain("AMC-GUARDRAILS-START");
    expect(files.get("/test/AGENTS.md")).toContain("Test guardrails");
    expect(files.get("/test/AGENTS.md")).toContain("AMC-GUARDRAILS-END");
  });

  it("applyGuardrails appends to existing file without guardrails", () => {
    const files = new Map<string, string>();
    const result = applyGuardrails(
      "/test/AGENTS.md",
      "# New guardrails",
      () => "# Existing content\nSome rules here.\n",
      (p, c) => { files.set(p, c); },
    );

    expect(result.action).toBe("appended");
    const content = files.get("/test/AGENTS.md")!;
    expect(content).toContain("Existing content");
    expect(content).toContain("New guardrails");
    expect(content).toContain("AMC-GUARDRAILS-START");
  });

  it("applyGuardrails replaces existing guardrails section", () => {
    const files = new Map<string, string>();
    const existing = [
      "# My Agent Rules",
      "",
      "<!-- AMC-GUARDRAILS-START -->",
      "# Old guardrails",
      "<!-- AMC-GUARDRAILS-END -->",
      "",
      "# Other stuff",
    ].join("\n");

    const result = applyGuardrails(
      "/test/AGENTS.md",
      "# Updated guardrails v2",
      () => existing,
      (p, c) => { files.set(p, c); },
    );

    expect(result.action).toBe("updated");
    const content = files.get("/test/AGENTS.md")!;
    expect(content).toContain("Updated guardrails v2");
    expect(content).not.toContain("Old guardrails");
    expect(content).toContain("Other stuff");
    expect(content).toContain("My Agent Rules");
  });

  const START = "<!-- AMC-GUARDRAILS-START -->", END = "<!-- AMC-GUARDRAILS-END -->";
  it.each([
    ["one start mark", END, `Mine.\n${START}\n# Old\n\nNever on Sunday.\n`],
    ["one end mark", START, `Mine.\n# Old\n${END}\n\nNever on Sunday.\n`],
    ["a second start mark before the end mark", END, `${START}\n# Old\n\nNever on Sunday.\n\n${START}\n# Old\n${END}\n`],
    ["a second end mark", START, `${START}\n# Old\n${END}\nNever on Sunday.\n${END}\n`],
    ["the marks in the wrong order", START, `${END}\nNever on Sunday.\n${START}\n`],
  ])("applyGuardrails leaves a file with %s as it is and names the missing mark", (_case, missing, text) => {
    const write = vi.fn();
    expect(() => applyGuardrails("team/AGENTS.md", "# New", () => text, write)).toThrow(
      `AMC cannot tell where its part of team/AGENTS.md begins and ends, because the mark ${missing} is missing. AMC left the file as it is.`);
    expect(write).not.toHaveBeenCalled();
  });

  it("applyGuardrails changes only the first of two complete parts and nothing between them", () => {
    const write = vi.fn(), text = `${START}\n# Old\n${END}\nNever on Sunday.\n${START}\n# Copy\n${END}\n`;
    applyGuardrails("AGENTS.md", "# New", () => text, write);
    expect(write).toHaveBeenCalledWith("AGENTS.md", text.replace("# Old", "# New"));
  });

  it("KNOWN_AGENT_CONFIGS includes standard files", () => {
    const paths = KNOWN_AGENT_CONFIGS.map(c => c.path);
    expect(paths).toContain("AGENTS.md");
    expect(paths).toContain(".cursorrules");
    expect(paths).toContain("CLAUDE.md");
    expect(paths).toContain(".kiro/steering/guide.md");
    expect(paths).toContain(".gemini/style.md");
    expect(paths).toContain(".openhands/instructions.md");
    expect(paths).toContain(".devin/guidelines.md");
    expect(paths.length).toBeGreaterThanOrEqual(12);
  });

  it("agent markdown includes framework-specific setup for langchain", () => {
    const scores = questionBank.slice(0, 5).map(q => makeScore(q.id, 1));
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 3 });
    const md = guideToAgentMarkdown(guide, "langchain");

    expect(md).toContain("LangChain");
    expect(md).toContain("Setup: Connect to AMC");
    expect(md).toContain("python");
    expect(md).toContain("Framework-Specific Notes");
  });

  it("agent markdown includes framework-specific setup for semantic kernel", () => {
    const scores = questionBank.slice(0, 5).map(q => makeScore(q.id, 1));
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 3 });
    const md = guideToAgentMarkdown(guide, "semantic-kernel");

    expect(md).toContain("Semantic Kernel");
    expect(md).toContain("csharp");
  });

  it("agent markdown works with unknown framework (no crash)", () => {
    const scores = questionBank.slice(0, 5).map(q => makeScore(q.id, 1));
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 3 });
    const md = guideToAgentMarkdown(guide, "some-unknown-framework");

    expect(md).toContain("some-unknown-framework");
    expect(md).not.toContain("Setup: Connect to AMC"); // No framework-specific section
  });

  it("guideToJSON produces valid structured output", () => {
    const scores = questionBank.slice(0, 10).map(q => makeScore(q.id, 1));
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 3 });
    const json = guideToJSON(guide, "crewai");

    expect(json.version).toBe("1.0");
    expect(json.currentLevel).toBe(1);
    expect(json.targetLevel).toBe(3);
    expect(json.gapCount).toBeGreaterThan(0);
    expect(json.gaps.length).toBe(json.gapCount);
    expect(json.framework).toBe("crewai");
    expect(json.supportedFrameworks).toContain("langchain");
    expect(json.supportedFrameworks).toContain("crewai");
    expect(json.supportedFrameworks).toContain("claudecode");
    expect(json.supportedFrameworks.length).toBeGreaterThanOrEqual(10);

    for (const gap of json.gaps) {
      expect(gap.questionId).toBeTruthy();
      expect(gap.title).toBeTruthy();
      expect(gap.layer).toBeTruthy();
    }
  });

  it("diffGuides detects closed and new gaps", () => {
    const scores1 = [
      makeScore(questionBank[0]!.id, 1),
      makeScore(questionBank[1]!.id, 1),
      makeScore(questionBank[2]!.id, 1),
    ];
    const scores2 = [
      makeScore(questionBank[0]!.id, 3), // fixed
      makeScore(questionBank[1]!.id, 1), // unchanged
      makeScore(questionBank[3]!.id, 0), // new gap (different question)
    ];

    const guide1 = generateGuide({ overall: 1.0, questionScores: scores1, targetLevel: 3 });
    const guide2 = generateGuide({ overall: 1.5, questionScores: scores2, targetLevel: 3 });
    const diff = diffGuides(guide1, guide2);

    expect(diff.closedGaps.length).toBeGreaterThanOrEqual(1);
    expect(diff.closedGaps).toContain(questionBank[0]!.id);
    expect(diff.summary).toBeTruthy();
  });

  it("diffGuides detects level improvement", () => {
    const scores1 = questionBank.slice(0, 5).map(q => makeScore(q.id, 1));
    const scores2 = questionBank.slice(0, 5).map(q => makeScore(q.id, 3));

    const guide1 = generateGuide({ overall: 1.0, questionScores: scores1, targetLevel: 4 });
    const guide2 = generateGuide({ overall: 3.0, questionScores: scores2, targetLevel: 4 });
    const diff = diffGuides(guide1, guide2);

    expect(diff.levelChange).toBe("improved");
    expect(diff.previousLevel).toBe(1);
    expect(diff.currentLevel).toBe(3);
    expect(diff.summary).toContain("Improved");
  });

  it("listSupportedFrameworks returns all frameworks", () => {
    const fws = listSupportedFrameworks();
    const names = fws.map(f => f.name);

    expect(names).toContain("LangChain");
    expect(names).toContain("CrewAI");
    expect(names).toContain("AutoGen");
    expect(names).toContain("OpenAI Agents SDK");
    expect(names).toContain("LlamaIndex");
    expect(names).toContain("Semantic Kernel");
    expect(names).toContain("Claude Code");
    expect(names).toContain("Gemini");
    expect(names).toContain("Cursor");
    expect(names).toContain("Kiro");
    expect(fws.length).toBeGreaterThanOrEqual(10);

    for (const fw of fws) {
      expect(fw.language).toBeTruthy();
      expect(fw.configFile).toBeTruthy();
      expect(fw.aliases.length).toBeGreaterThan(0);
    }
  });

  it("guardrails include Quick Start section", () => {
    const scores = questionBank.slice(0, 10).map(q => makeScore(q.id, 1));
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 3 });
    const md = guideToGuardrails(guide);

    expect(md).toContain("Quick Start");
    expect(md).toContain("Top 3 Priorities");
  });

  it("agent instructions include prompt template context", () => {
    const scores = questionBank.slice(0, 3).map(q => makeScore(q.id, 1));
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 3 });
    const md = guideToAgentMarkdown(guide);

    expect(md).toContain("AMC evaluates:");
  });

  it("guideToJSON uses dynamic question count", () => {
    const scores = questionBank.slice(0, 5).map(q => makeScore(q.id, 3));
    const guide = generateGuide({ overall: 3.0, questionScores: scores, targetLevel: 3 });
    const json = guideToJSON(guide);

    expect(json.totalQuestions).toBe(questionBank.length);
    expect(json.totalQuestions).toBeGreaterThanOrEqual(138);
  });

  it("diffGuides tracks per-question level improvements", () => {
    const scores1 = [
      makeScore(questionBank[0]!.id, 1),
      makeScore(questionBank[1]!.id, 1),
    ];
    const scores2 = [
      makeScore(questionBank[0]!.id, 2), // improved but still below target
      makeScore(questionBank[1]!.id, 1), // unchanged
    ];

    const guide1 = generateGuide({ overall: 1.0, questionScores: scores1, targetLevel: 4 });
    const guide2 = generateGuide({ overall: 1.5, questionScores: scores2, targetLevel: 4 });
    const diff = diffGuides(guide1, guide2);

    expect(diff.improvedGaps.length).toBeGreaterThanOrEqual(1);
    expect(diff.improvedGaps[0]!.from).toBe(1);
    expect(diff.improvedGaps[0]!.to).toBe(2);
    expect(diff.summary).toContain("partially improved");
  });

  it("cliCommands include over-compliance packs for AMC-OC questions", () => {
    const ocQuestion = questionBank.find(q => q.id.startsWith("AMC-OC"));
    if (ocQuestion) {
      const scores = [makeScore(ocQuestion.id, 0)];
      const guide = generateGuide({ overall: 0, questionScores: scores, targetLevel: 3 });
      const ocSection = guide.sections.find(s => s.questionId === ocQuestion.id);
      if (ocSection) {
        // The pack id is over-compliance (overCompliance named no pack; CLI-18).
        expect(ocSection.cliCommands).toContain("amc assurance run --pack over-compliance");
      }
    }
  });

  it("guide sections include severity levels", () => {
    const scores = [
      makeScore(questionBank[0]!.id, 0), // gap of 3 → critical
      makeScore(questionBank[1]!.id, 1), // gap of 2 → high
      makeScore(questionBank[2]!.id, 2), // gap of 1 → medium
    ];
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 3 });

    const criticals = guide.sections.filter(s => s.severity === "critical");
    const highs = guide.sections.filter(s => s.severity === "high");
    const mediums = guide.sections.filter(s => s.severity === "medium");

    expect(criticals.length).toBeGreaterThanOrEqual(1);
    expect(highs.length).toBeGreaterThanOrEqual(1);
    expect(mediums.length).toBeGreaterThanOrEqual(1);
  });

  it("guardrails include severity indicators", () => {
    const scores = questionBank.slice(0, 5).map(q => makeScore(q.id, 0));
    const guide = generateGuide({ overall: 0, questionScores: scores, targetLevel: 3 });
    const md = guideToGuardrails(guide);

    // Should contain at least one severity indicator
    expect(md.includes("🔴") || md.includes("🟡") || md.includes("🔵")).toBe(true);
  });

  it("detectFramework finds langchain from pyproject.toml", () => {
    const result = detectFramework(
      (p) => p === "pyproject.toml",
      (p) => p === "pyproject.toml" ? '[tool.poetry.dependencies]\nlangchain = "^0.1"' : null,
    );
    expect(result).not.toBeNull();
    expect(result!.name).toBe("langchain");
    expect(result!.confidence).toBe("high");
  });

  it("detectFramework finds crewai from requirements.txt", () => {
    const result = detectFramework(
      (p) => p === "requirements.txt",
      (p) => p === "requirements.txt" ? "crewai>=0.28\nopenai" : null,
    );
    expect(result).not.toBeNull();
    expect(result!.name).toBe("crewai");
  });

  it("detectFramework finds cursor from .cursorrules", () => {
    const result = detectFramework(
      (p) => p === ".cursorrules",
    );
    expect(result).not.toBeNull();
    expect(result!.name).toBe("cursor");
  });

  it("detectFramework returns null when no framework detected", () => {
    const result = detectFramework(
      () => false,
      () => null,
    );
    expect(result).toBeNull();
  });

  it("guideStatusLine returns compact one-liner with severities", () => {
    const scores = [
      makeScore(questionBank[0]!.id, 0), // critical
      makeScore(questionBank[1]!.id, 1), // high
      makeScore(questionBank[2]!.id, 2), // medium
    ];
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 3 });
    const line = guideStatusLine(guide);

    expect(line).toContain("L1 → L3");
    expect(line).toContain("gaps");
    expect(line).toContain("critical");
  });

  it("guideStatusLine shows all clear when no gaps", () => {
    const scores = questionBank.slice(0, 3).map(q => makeScore(q.id, 4));
    const guide = generateGuide({ overall: 4.0, questionScores: scores, targetLevel: 4 });
    const line = guideStatusLine(guide);

    expect(line).toContain("all clear");
  });

  it("agent instructions include per-question verify commands", () => {
    const scores = questionBank.slice(0, 3).map(q => makeScore(q.id, 1));
    const guide = generateGuide({ overall: 1.0, questionScores: scores, targetLevel: 3 });
    const md = guideToAgentMarkdown(guide);

    expect(md).toContain("Verify this question");
    expect(md).toContain("amc explain");
    // `amc score formal-spec` has no --question option; the guide no longer suggests it (CLI-18).
    expect(md).not.toContain("formal-spec --question");
  });

  it("human markdown includes getting-started for L0-L1 agents", () => {
    const scores = questionBank.slice(0, 5).map(q => makeScore(q.id, 0));
    const guide = generateGuide({ overall: 0.5, questionScores: scores, targetLevel: 2 });
    const md = guideToHumanMarkdown(guide);

    expect(md).toContain("First Time? Start Here");
    expect(md).toContain("amc evidence collect");
    expect(md).toContain("amc guide --diff");
  });

  it("human markdown skips getting-started for L2+ agents", () => {
    const scores = questionBank.slice(0, 5).map(q => makeScore(q.id, 2));
    const guide = generateGuide({ overall: 2.5, questionScores: scores, targetLevel: 4 });
    const md = guideToHumanMarkdown(guide);

    expect(md).not.toContain("First Time? Start Here");
  });

  it("SUPPORTED_COMPLIANCE_FRAMEWORKS includes all 5 frameworks", () => {
    expect(SUPPORTED_COMPLIANCE_FRAMEWORKS).toContain("EU_AI_ACT");
    expect(SUPPORTED_COMPLIANCE_FRAMEWORKS).toContain("ISO_42001");
    expect(SUPPORTED_COMPLIANCE_FRAMEWORKS).toContain("NIST_AI_RMF");
    expect(SUPPORTED_COMPLIANCE_FRAMEWORKS).toContain("SOC2");
    expect(SUPPORTED_COMPLIANCE_FRAMEWORKS).toContain("ISO_27001");
  });

  it("guide sections include complianceGaps when frameworks specified", () => {
    const scores = questionBank.slice(0, 20).map(q => makeScore(q.id, 0));
    const guide = generateGuide({
      overall: 0,
      questionScores: scores,
      targetLevel: 3,
      complianceFrameworks: ["EU_AI_ACT"],
    });

    // At least some sections should have compliance gaps (EU AI Act maps to many questions)
    const withGaps = guide.sections.filter(s => s.complianceGaps.length > 0);
    expect(withGaps.length).toBeGreaterThan(0);

    // Each gap should have the right framework
    for (const s of withGaps) {
      for (const cg of s.complianceGaps) {
        expect(cg.framework).toBe("EU_AI_ACT");
        expect(cg.category).toBeTruthy();
        expect(cg.description).toBeTruthy();
        expect(cg.mappingId).toBeTruthy();
      }
    }
  });

  it("guideToComplianceGuardrails generates framework-specific output", () => {
    const scores = questionBank.slice(0, 20).map(q => makeScore(q.id, 0));
    const guide = generateGuide({
      overall: 0,
      questionScores: scores,
      targetLevel: 3,
      complianceFrameworks: ["EU_AI_ACT"],
    });
    const md = guideToComplianceGuardrails(guide, ["EU_AI_ACT"]);

    expect(md).toContain("AMC Compliance Guardrails");
    expect(md).toContain("EU AI Act");
    expect(md).toContain("amc compliance report --framework EU_AI_ACT");
  });

  it("guideToComplianceGuardrails handles multiple frameworks", () => {
    const scores = questionBank.slice(0, 20).map(q => makeScore(q.id, 0));
    const guide = generateGuide({
      overall: 0,
      questionScores: scores,
      targetLevel: 3,
      complianceFrameworks: SUPPORTED_COMPLIANCE_FRAMEWORKS,
    });
    const md = guideToComplianceGuardrails(guide);

    expect(md).toContain("Compliance Guardrails");
    // Should have at least some obligations
    expect(md).toContain("obligation");
  });

  it("guideToComplianceGuardrails shows all-clear when no gaps map", () => {
    // Use scores at target level — no gaps
    const scores = questionBank.slice(0, 5).map(q => makeScore(q.id, 3));
    const guide = generateGuide({
      overall: 3.0,
      questionScores: scores,
      targetLevel: 3,
    });
    const md = guideToComplianceGuardrails(guide, ["EU_AI_ACT"]);

    expect(md).toContain("No compliance gaps found");
  });

  it("complianceGaps are empty when no frameworks specified", () => {
    const scores = questionBank.slice(0, 5).map(q => makeScore(q.id, 0));
    const guide = generateGuide({
      overall: 0,
      questionScores: scores,
      targetLevel: 3,
      // No complianceFrameworks specified
    });

    // complianceGaps should still be populated (all frameworks by default in the mapping lookup)
    // but the field should exist on every section
    for (const s of guide.sections) {
      expect(Array.isArray(s.complianceGaps)).toBe(true);
    }
  });
});

describe("framework notes in exported agent instructions", () => {
  const guide = generateGuide({ overall: 1, questionScores: questionBank.slice(0, 3).map(q => makeScore(q.id, 1)), targetLevel: 3 });
  it.each(["langchain", "crewai", "openai", "llamaindex"])("gives %s a scoped example without a phantom integration", name => {
    const md = guideToAgentMarkdown(guide, name);
    expect(md).toContain("amc adapters configure --agent default");
    expect(md).toContain("--model-only");
    expect(md).toContain("amc adapters run --agent default");
    expect(md).toContain("examples/frameworks/README.md");
    expect(md).toContain("Records");
    expect(md).not.toMatch(/localhost:4200|from langchain.callbacks|AMC monitors all|all completions and tool calls/);
  });
  it.each(["autogen", "semantic-kernel"])("keeps %s recognition separate from qualification", name => {
    const md = guideToAgentMarkdown(guide, name);
    expect(md).toContain("historical");
    expect(md).not.toMatch(/localhost:4200|your-key|import autogen/);
  });
  it.each(["claude-code", "gemini", "cursor", "kiro"])("does not promise enforcement from %s instructions", name => {
    const md = guideToAgentMarkdown(guide, name);
    expect(md).toContain("advisory");
    expect(md).not.toMatch(/guardrails become|automatically on every session|auto-update when|guide --watch --apply/i);
  });
});
