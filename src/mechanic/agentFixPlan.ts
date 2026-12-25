/**
 * Agent Fix Plan: turns an AMC score into the next steps for a person.
 *
 * `amc run --fix` builds this from the unified run result: for every surface
 * that is weak, it states the problem, names the command to run next and, for
 * rules and monitoring, gives starter values to enter by hand. AMC applies no
 * step by itself and reads none of these files back. The plan is written to
 * `.amc/fix-plan/<ts>/` with a fingerprint: a plain hash that changes when the
 * plan changes. It is not a signature, so it does not show who wrote the plan.
 *
 * Pure builder + explicit writer. buildAgentFixPlan is deterministic given
 * `now`; writeAgentFixPlan performs the I/O. No Date.now()/randomness inside
 * the builder.
 */
import { join } from "node:path";
import { z } from "zod";
import { parseStation, type Station } from "../domains/stations.js";
import { getAgentPaths } from "../fleet/paths.js";
import { loadAgentConfig } from "../fleet/registry.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { ensureDir, writeFileAtomic } from "../utils/fs.js";
import { readWholeFile } from "../utils/readWholeFile.js";
import type { LetterGrade, ModuleResult, UnifiedRunResult } from "../unified/unifiedRun.js";

export const AGENT_FIX_PLAN_SCHEMA_VERSION = "amc.agent-fix-plan/1";

export interface FixArtifact {
  filename: string;
  language: string;
  content: string;
}

export interface FixStep {
  surface: string;
  /** Null, like the two values of `before`, while AMC has seen nothing of the agent: a grade would describe nothing. */
  grade: string | null;
  priority: number;
  problem: string;
  fix: string;
  applyCommand: string;
  autoApplicable: boolean;
  artifact: FixArtifact | null;
}

export interface AgentFixPlan {
  schemaVersion: string;
  agentId: string;
  generatedAt: string;
  before: {
    overallGrade: string | null;
    overallScore: number | null;
  };
  stepCount: number;
  steps: FixStep[];
  receiptHash: string;
}

const GRADE_RANK: Record<LetterGrade, number> = {
  "A+": 12, "A": 11, "A-": 10,
  "B+": 9, "B": 8, "B-": 7,
  "C+": 6, "C": 5, "C-": 4,
  "D+": 3, "D": 2, "D-": 1,
  "F": 0,
};

/** A module is "weak" (worth fixing) if skipped/pending or graded below B-. */
function isWeak(mod: ModuleResult): boolean {
  if (mod.skipped) return true;
  const rank = GRADE_RANK[mod.grade as LetterGrade];
  return rank === undefined ? true : rank < GRADE_RANK["B-"];
}

interface SurfaceFixTemplate {
  fix: string;
  applyCommand: (agentId: string) => string;
  artifact?: (agentId: string) => FixArtifact;
}

/** Nothing in AMC reads a starter file, so each one says where a person enters its values. */
const starterNote = (agentId: string): string[] => [
  `# Starter values for ${agentId}. AMC does not read this file.`,
  "# Change what does not fit, then enter each value by hand where its comment says.",
];

/** Most commands ask which agent is meant as soon as a folder has two, so a step names it. This one takes it in front. */
const improve = (agentId: string): string => `amc --agent ${agentId} improve`;

/**
 * Per-surface fix templates. Each command is one that AMC has, with the options it needs to run as printed and to leave
 * an owner's own settings as they are. An area that names its own next command (`nextCommand`) takes the place of it.
 */
const SURFACE_FIXES: Record<string, SurfaceFixTemplate> = {
  Score: {
    fix: "Raise the weakest scoring dimensions with guided, evidence-backed improvements.",
    applyCommand: improve,
  },
  Shield: {
    fix: "Analyze and harden the failing attack surfaces (injection, exfiltration, and friends).",
    applyCommand: () => "amc shield analyze <skill-file>",
  },
  Enforce: {
    fix: "Decide which actions need a yes from a person and how often the agent may ask an AI. Set it under House rules.",
    applyCommand: () => "amc up",
    artifact: (agentId) => ({
      filename: "guardrails.yaml",
      language: "yaml",
      content: [
        ...starterNote(agentId),
        "# Run `amc up` and choose House rules from your picture.",
        "",
        "# House rules, Who must say yes:",
        "ask_first:",
        "  - WRITE_HIGH        # Make a change that is hard to undo",
        "  - NETWORK_EXTERNAL  # Reach outside this computer",
        "",
        "# House rules, Limits for one agent:",
        "model_requests_per_minute: 60",
        "model_tokens_per_minute: 100000",
        "",
        "# House rules, Traffic filter. With block it also refuses harmless messages that mention a password:",
        "traffic_filter: warn",
      ].join("\n"),
    }),
  },
  Vault: {
    fix: "Initialize a signing vault so evidence and configs can be signed and verified.",
    applyCommand: () => "amc vault init",
  },
  Watch: {
    fix: "Let AMC see what the agent does: connect it, have it do one thing, then run `amc run` again. `amc monitor start` can also warn you when the score drops. It runs until you stop it and does not change this grade.",
    applyCommand: (agentId) => `amc connect --agent ${agentId} --mode supervise`,
    artifact: (agentId) => ({
      filename: "metrics.yaml",
      language: "yaml",
      content: [
        ...starterNote(agentId),
        "",
        `# The option --score-drop-threshold of \`amc monitor start --agent ${agentId}\`:`,
        "score_drop: 0.1",
        "",
        "# AMC_METRICS_BIND and AMC_METRICS_PORT, set before `amc up`. `amc metrics status` shows the address in use:",
        "metrics_address: 127.0.0.1:9464",
      ].join("\n"),
    }),
  },
  Comply: {
    fix: "Give AMC its list of which evidence belongs to which rule (EU AI Act, NIST, ISO 42001, SOC 2), then read what is still missing. The command is the next of these steps. Rows that you wrote stay.",
    applyCommand: () => "amc comply init --merge",
  },
  Fleet: {
    fix: "This part is for two agents or more. AMC needs a signed fleet file, signed settings for each agent, and one run over all of them. The command is the next of these steps. Read a file that changed before you sign it again.",
    applyCommand: () => "amc fleet score --all",
  },
  Passport: {
    fix: "Generate a shareable, verifiable agent passport credential. The first time, run `amc passport init` before that.",
    applyCommand: (agentId) => `amc passport create --scope agent --id ${agentId} --out .amc/passport/exports/${agentId}.amcpass`,
  },
};

const GENERIC_FIX: SurfaceFixTemplate = {
  fix: "Address the flagged gaps for this surface.",
  applyCommand: improve,
};

/** AMC runs no action while a signed rule file does not check, so this comes before every other rule. */
const UNCHECKED_RULES: SurfaceFixTemplate = {
  fix: "Check the signed rules. The command names each file that does not check, and how to repair it.",
  applyCommand: () => "amc doctor",
};

/** A workspace that has a vault never needs a new one: what needs a look there is the evidence log or a signature. */
const UNCHECKED_EVIDENCE: SurfaceFixTemplate = {
  fix: "Check the evidence log and the signatures. The command names what does not check and what to do. It changes nothing.",
  applyCommand: () => "amc verify --repair",
};

/** AMC has proposed rules for each station. Only an agent that works in one is offered them, beside the rules AMC enforces. */
function withStationRules(rules: SurfaceFixTemplate, station: Station, agentId: string): SurfaceFixTemplate {
  return { ...rules, fix: `${rules.fix} AMC also has proposed rules for ${station}. \`amc domain apply --agent ${agentId} --domain ${station}\` adds them to the agent's instructions, for you to review. AMC does not enforce a proposal.` };
}

function fixFor(mod: ModuleResult, known: { agentId: string; station?: Station | null; hasVault?: boolean }): SurfaceFixTemplate {
  const own = SURFACE_FIXES[mod.name] ?? GENERIC_FIX, next = mod.nextCommand;
  // Both stop at the same check of the signed settings and the evidence.
  if (mod.status === "failed" && (mod.name === "Enforce" || mod.name === "Watch")) return UNCHECKED_RULES;
  if (mod.name === "Enforce" && known.station) return withStationRules(own, known.station, known.agentId);
  if (mod.name === "Vault" && known.hasVault) return UNCHECKED_EVIDENCE;
  return next === undefined ? own : { ...own, applyCommand: () => next };
}

const appliedRulesSchema = z.object({ domainApply: z.object({ domain: z.string() }).optional() }).nullable();

/**
 * The station whose proposed rules the plan offers, from the agent's own settings. Null when they name none ("general" is
 * the default), when AMC cannot read them, or when the agent has the rules of this station already.
 */
export function agentStation(workspace: string, agentId: string): Station | null {
  try {
    const station = parseStation(loadAgentConfig(workspace, agentId).domain);
    const applied = readWholeFile(workspace, getAgentPaths(workspace, agentId).guardrails, appliedRulesSchema)?.domainApply?.domain;
    return applied === station ? null : station;
  } catch {
    return null; // The plan then offers no rules for a field of work. The other steps do not need the settings.
  }
}

export function buildAgentFixPlan(input: {
  result: UnifiedRunResult;
  agentId: string;
  station?: Station | null;
  hasVault?: boolean;
  now: number;
}): AgentFixPlan {
  const { result, agentId, now } = input;
  if (result.overallGrade === null || result.overallScore === null) throw new Error("Complete the assessment before creating a grade-based plan.");
  const graded = result.nothingToAssess !== true;
  const weak = result.modules.filter(isWeak);

  const steps: FixStep[] = weak.map((mod, index) => {
    const template = fixFor(mod, input);
    const problem = mod.skipped
      ? (mod.skipReason ?? `${mod.name} not yet evaluated`)
      : (mod.issues[0] ?? mod.summary);
    const artifact = template.artifact ? template.artifact(agentId) : null;
    return {
      surface: mod.name,
      grade: !graded ? null : mod.skipped ? "—" : mod.grade,
      priority: index + 1,
      problem,
      fix: template.fix,
      applyCommand: template.applyCommand(agentId),
      autoApplicable: false, // each step needs a person: a decision, a file to name or values to enter
      artifact,
    };
  });

  const body = {
    schemaVersion: AGENT_FIX_PLAN_SCHEMA_VERSION,
    agentId,
    generatedAt: new Date(now).toISOString(),
    before: {
      overallGrade: graded ? result.overallGrade : null,
      overallScore: graded ? result.overallScore : null,
    },
    stepCount: steps.length,
    steps,
  };
  const receiptHash = sha256Hex(canonicalize(body));
  return { ...body, receiptHash };
}

/** True while the plan matches its fingerprint. That does not show who wrote it. */
export function verifyAgentFixPlan(plan: AgentFixPlan): boolean {
  const { receiptHash, ...body } = plan;
  return sha256Hex(canonicalize(body)) === receiptHash;
}

export interface WriteAgentFixPlanResult {
  dir: string;
  planJsonPath: string;
  planMarkdownPath: string;
  artifactPaths: string[];
}

/** The name of a saved starter file, the same on disk and in the plan. */
const starterFileName = (surface: string, artifact: FixArtifact): string => `${surface.toLowerCase()}-${artifact.filename}`;

/** Write the plan (JSON + Markdown) and any generated artifacts under .amc/fix-plan/<ts>/. */
export function writeAgentFixPlan(input: {
  plan: AgentFixPlan;
  workspace: string;
  stamp: string;
}): WriteAgentFixPlanResult {
  const dir = join(input.workspace, ".amc", "fix-plan", input.stamp);
  ensureDir(dir);
  const planJsonPath = join(dir, "fix-plan.json");
  const planMarkdownPath = join(dir, "fix-plan.md");
  writeFileAtomic(planJsonPath, JSON.stringify(input.plan, null, 2));
  writeFileAtomic(planMarkdownPath, renderAgentFixPlanMarkdown(input.plan));
  const artifactPaths: string[] = [];
  for (const step of input.plan.steps) {
    if (step.artifact) {
      const artifactPath = join(dir, starterFileName(step.surface, step.artifact));
      writeFileAtomic(artifactPath, step.artifact.content);
      artifactPaths.push(artifactPath);
    }
  }
  return { dir, planJsonPath, planMarkdownPath, artifactPaths };
}

const gradeOf = (step: FixStep): string => (step.grade === null ? "" : ` (${step.grade})`);

export function renderAgentFixPlanMarkdown(plan: AgentFixPlan): string {
  const lines: string[] = [];
  lines.push(`# AMC Fix Plan — ${plan.agentId}`);
  lines.push("");
  lines.push(`- Generated: ${plan.generatedAt}`);
  if (plan.before.overallGrade !== null) lines.push(`- Before: **${plan.before.overallGrade}** (${plan.before.overallScore}/100)`);
  lines.push(`- Fixes: ${plan.stepCount}`);
  lines.push(`- Fingerprint: \`sha256:${plan.receiptHash}\`. It changes when the plan changes. The plan is not signed, so this does not show who wrote it.`);
  lines.push("");
  for (const step of plan.steps) {
    lines.push(`## ${step.priority}. ${step.surface}${gradeOf(step)}`);
    lines.push(`- Problem: ${step.problem}`);
    lines.push(`- Fix: ${step.fix}`);
    lines.push(`- Run: \`${step.applyCommand}\``);
    if (step.artifact) {
      lines.push(`- Starter values, saved as \`${starterFileName(step.surface, step.artifact)}\`. AMC does not read this file. Enter the values by hand:`);
      lines.push("");
      lines.push("```" + step.artifact.language);
      lines.push(step.artifact.content);
      lines.push("```");
    }
    lines.push("");
  }
  return lines.join("\n");
}

/** Compact colored-terminal-free summary for the CLI (caller adds color). */
export function renderAgentFixPlanText(plan: AgentFixPlan): string {
  const lines: string[] = [];
  const { stepCount: count, before: { overallGrade: grade } } = plan;
  lines.push(`  Fix plan for ${plan.agentId}: ${grade === null ? `${count} step${count === 1 ? "" : "s"}` : `${count} fix${count === 1 ? "" : "es"} (from ${grade})`}`);
  for (const step of plan.steps) {
    lines.push(`  ${step.priority}. ${step.surface}${gradeOf(step)}: ${step.fix}`);
    lines.push(`     run: ${step.applyCommand}`);
    if (step.artifact) lines.push(`     values to enter by hand: ${starterFileName(step.surface, step.artifact)}`);
  }
  lines.push(`  Plan saved. It is not signed. Its fingerprint is sha256:${plan.receiptHash.slice(0, 12)}…`);
  return lines.join("\n");
}
