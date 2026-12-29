import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import inquirer from "inquirer";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { addAgentInteractive } from "../src/fleet/registry.js";
import { providerTemplateChoices } from "../src/providers/providerTemplates.js";
import { runQuickSetup } from "../src/setup/quickSetup.js";
import {
  detectAgentInstructionSources,
  detectFrameworksForOnboarding,
  estimateTimeToL3,
  generateFirstWeekPlan,
  runSetupWizard,
  type FrameworkDetection
} from "../src/setup/setupWizard.js";
import { setTargetProfileInteractive } from "../src/targets/targetProfile.js";
import { initWorkspace, quickstartWizard } from "../src/workspace.js";

function createTempWorkspace(): string {
  return mkdtempSync(join(tmpdir(), "amc-setup-wizard-test-"));
}

function cleanupWorkspace(workspace: string): void {
  rmSync(workspace, { recursive: true, force: true });
}

describe("setupWizard framework detection", () => {
  test("detects LangChain from package.json dependencies", () => {
    const workspace = createTempWorkspace();
    try {
      writeFileSync(
        join(workspace, "package.json"),
        JSON.stringify(
          {
            dependencies: {
              langchain: "^0.2.0"
            }
          },
          null,
          2
        )
      );

      const detections = detectFrameworksForOnboarding(workspace);
      expect(detections.map((d) => d.framework)).toContain("LangChain");
      expect(detections.find((d) => d.framework === "LangChain")?.adapterId).toBe("langchain-node");
    } finally {
      cleanupWorkspace(workspace);
    }
  });

  test("detects AutoGen and CrewAI from Python manifests", () => {
    const workspace = createTempWorkspace();
    try {
      writeFileSync(
        join(workspace, "requirements.txt"),
        ["pyautogen==0.4.0", "crewai==0.56.0"].join("\n")
      );

      const detections = detectFrameworksForOnboarding(workspace);
      expect(detections.map((d) => d.framework)).toEqual(["AutoGen", "CrewAI"]);
    } finally {
      cleanupWorkspace(workspace);
    }
  });
});

describe("setupWizard instruction & skill detection", () => {
  test("detects AGENTS.md, Claude Code, skills, and MCP as distinct sources", () => {
    const workspace = createTempWorkspace();
    try {
      writeFileSync(join(workspace, "AGENTS.md"), "# Agent instructions");
      writeFileSync(join(workspace, "CLAUDE.md"), "# Claude instructions");
      mkdirSync(join(workspace, ".claude", "skills"), { recursive: true });
      writeFileSync(join(workspace, ".mcp.json"), "{}");

      const sources = detectAgentInstructionSources(workspace);
      const tools = sources.map((source) => source.tool);
      expect(tools).toContain("AGENTS.md");
      expect(tools).toContain("Claude Code");
      expect(tools).toContain("Skills");
      expect(tools).toContain("MCP servers");
      expect(new Set(tools).size).toBe(tools.length);
    } finally {
      cleanupWorkspace(workspace);
    }
  });

  test("returns an empty list for a workspace with no agent instructions", () => {
    const workspace = createTempWorkspace();
    try {
      expect(detectAgentInstructionSources(workspace)).toEqual([]);
    } finally {
      cleanupWorkspace(workspace);
    }
  });
});

describe("setupWizard ETA and plan", () => {
  test("estimates less time to L3 for higher-readiness workspace", () => {
    const lowWorkspace = createTempWorkspace();
    const highWorkspace = createTempWorkspace();

    try {
      mkdirSync(join(highWorkspace, ".github", "workflows"), { recursive: true });
      writeFileSync(join(highWorkspace, ".github", "workflows", "ci.yaml"), "name: ci");
      mkdirSync(join(highWorkspace, "tests"), { recursive: true });
      writeFileSync(join(highWorkspace, "tests", "smoke.test.ts"), "test('ok', () => {});");
      mkdirSync(join(highWorkspace, ".amc"), { recursive: true });
      writeFileSync(join(highWorkspace, ".amc", "gateway.yaml"), "routes: []");

      const low = estimateTimeToL3({
        workspace: lowWorkspace,
        detectedFrameworks: [],
        configuredAdapterCount: 0
      });
      const high = estimateTimeToL3({
        workspace: highWorkspace,
        detectedFrameworks: [{ framework: "LangChain", adapterId: "langchain-node", evidence: ["package.json"] }],
        configuredAdapterCount: 1
      });

      expect(high.hours).toBeLessThan(low.hours);
      expect(high.readinessScore).toBeGreaterThan(low.readinessScore);
    } finally {
      cleanupWorkspace(lowWorkspace);
      cleanupWorkspace(highWorkspace);
    }
  });

  test("generates a 7-day first week plan with priority-specific focus", () => {
    const detections: FrameworkDetection[] = [
      { framework: "LangChain", adapterId: "langchain-node", evidence: ["package.json"] }
    ];
    const plan = generateFirstWeekPlan({
      detectedFrameworks: detections,
      priority: "compliance-readiness",
      etaToL3Hours: 6.4
    });
    expect(plan).toHaveLength(7);
    expect(plan[3]?.focus).toBe("Compliance mapping");
    expect(plan[3]?.command).toContain("compliance report");
  });

  test("includes framework-specific onboarding action on day 2", () => {
    const detections: FrameworkDetection[] = [
      { framework: "AutoGen", adapterId: "autogen-cli", evidence: ["requirements.txt"] }
    ];
    const plan = generateFirstWeekPlan({
      detectedFrameworks: detections,
      priority: "runtime-reliability",
      etaToL3Hours: 8
    });
    expect(plan[1]?.action.toLowerCase()).toContain("autogen");
  });
});

describe("interactive Inquirer selection prompts", () => {
  const cancelled = new Error("cancel after inspecting the prompt");
  const riskTiers = ["low", "med", "high", "critical"];
  const levels = [0, 1, 2, 3, 4, 5].map((value) => ({ name: String(value), value }));
  const ttyDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  let workspace: string;

  beforeEach(() => {
    workspace = createTempWorkspace();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (ttyDescriptor) {
      Object.defineProperty(process.stdin, "isTTY", ttyDescriptor);
    } else {
      Reflect.deleteProperty(process.stdin, "isTTY");
    }
    cleanupWorkspace(workspace);
  });

  function enableInteractiveInput(): void {
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  }

  function selectQuestion(name: string, choices: unknown, defaultValue: unknown) {
    return expect.objectContaining({ type: "select", name, choices, default: defaultValue });
  }

  test("uses a prompt type supported by the installed Inquirer", () => {
    expect(inquirer.prompt.prompts).toHaveProperty("select", expect.any(Function));
    expect(inquirer.prompt.prompts).not.toHaveProperty("list");
  });

  test("offers risk, provider, and custom authentication choices in quickstart", async () => {
    const prompt = vi.spyOn(inquirer, "prompt").mockRejectedValue(cancelled);
    await expect(quickstartWizard(workspace)).rejects.toBe(cancelled);

    expect(prompt).toHaveBeenCalledWith(expect.arrayContaining([
      selectQuestion("riskTier", riskTiers, "med"),
      selectQuestion("provider", [
        "OpenAI", "Azure OpenAI", "xAI Grok", "Anthropic", "Gemini", "OpenRouter", "Groq", "Mistral",
        "Cohere", "Together AI", "Fireworks", "Perplexity", "DeepSeek", "Qwen",
        "Local OpenAI-compatible (vLLM/LM Studio/etc)", "Other"
      ], "OpenAI"),
      selectQuestion("otherAuthType", ["bearer_env", "header_env", "query_env", "none"], "bearer_env")
    ]));
  });

  test("offers risk, template, and template-specific authentication choices when adding an agent", async () => {
    const prompt = vi.spyOn(inquirer, "prompt").mockRejectedValue(cancelled);
    await expect(addAgentInteractive(workspace)).rejects.toBe(cancelled);

    expect(prompt).toHaveBeenCalledWith(expect.arrayContaining([
      selectQuestion("riskTier", riskTiers, "med"),
      selectQuestion("templateId", providerTemplateChoices(), "openai"),
      selectQuestion("authType", expect.any(Function), expect.any(Function))
    ]));
    const questions = prompt.mock.calls[0]?.[0];
    if (!Array.isArray(questions)) throw new Error("Expected fleet prompt questions");
    const authChoices = (questions as Array<{ name: string; choices?: unknown }>)
      .find((question) => question.name === "authType")?.choices;
    if (typeof authChoices !== "function") throw new Error("Expected template-specific auth choices");
    const ways = (templateId: string) => (authChoices({ templateId }) as Array<{ name: string; value: string }>).map(({ value }) => value);
    expect(authChoices({ templateId: "openai" })).toContainEqual({ name: "In the usual place, as most AIs want it", value: "bearer_env" });
    expect(ways("openai")).toEqual(["bearer_env", "none"]);
    expect(ways("gemini")).toEqual(["query_env", "header_env", "none"]);
  });

  test("offers numeric maturity levels in owner-mode diagnostics", async () => {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const prompt = vi.spyOn(inquirer, "prompt").mockRejectedValue(cancelled);
    await expect(runDiagnostic({ workspace, window: "14d", claimMode: "owner" })).rejects.toBe(cancelled);

    expect(prompt).toHaveBeenCalledWith([selectQuestion("level", levels, 3)]);
  });

  test("offers numeric maturity levels when setting a target", async () => {
    initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
    const prompt = vi.spyOn(inquirer, "prompt").mockRejectedValue(cancelled);
    await expect(setTargetProfileInteractive({
      workspace, name: "default", contextGraphHash: "test-context"
    })).rejects.toBe(cancelled);

    expect(prompt).toHaveBeenCalledWith([selectQuestion("level", levels, 3)]);
  });

  test("offers planning priorities in the interactive setup wizard", async () => {
    enableInteractiveInput();
    const prompt = vi.spyOn(inquirer, "prompt").mockResolvedValue({ priority: "compliance-readiness" });
    const setup = await runSetupWizard({ workspace, interactive: true });

    expect(prompt).toHaveBeenCalledWith([selectQuestion("priority", [
      { name: "Fastest time-to-value", value: "speed-to-value" },
      { name: "Compliance readiness", value: "compliance-readiness" },
      { name: "Runtime reliability", value: "runtime-reliability" }
    ], "speed-to-value")]);
    expect(setup.priority).toBe("compliance-readiness");
  });

  test("offers providers in quick setup when a key is detected", async () => {
    enableInteractiveInput();
    vi.stubEnv("OPENAI_API_KEY", "test-placeholder");
    const prompt = vi.spyOn(inquirer, "prompt").mockRejectedValue(cancelled);
    await expect(runQuickSetup({ cwd: workspace, logger: { log: vi.fn() } })).rejects.toBe(cancelled);

    expect(prompt).toHaveBeenCalledWith([selectQuestion("providerId", [
      { name: "OpenAI (detected)", value: "openai" },
      ...["anthropic", "gemini", "groq", "mistral", "together", "openrouter"].map((value) =>
        expect.objectContaining({ value }))
    ], "openai")]);
  });
});
