/**
 * Unified Run Renderer — formats the unified run result as terminal output.
 */

import { stripVTControlCharacters } from "node:util";
import chalk from "chalk";
import { fold } from "../cliFormat.js";
import { referenceCeilingLine } from "./gradeReach.js";
import { GRADE_MINIMUM } from "./grades.js";
import type { SurfaceCard } from "../surfaces/card.js";
import type { UnifiedRunResult, LetterGrade, ModuleResult } from "./unifiedRun.js";

/* ── Color helpers (ANSI): the colours of the person's own terminal, which also stand out on a light ground ── */

const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const AMBER = "\x1b[33m";
const CYAN = "\x1b[36m";
/** Names, headings and commands to type have the usual colour of the window. */
const WHITE = "";

function gradeColor(grade: LetterGrade): string {
  if (grade.startsWith("A")) return GREEN;
  if (grade.startsWith("B")) return CYAN;
  if (grade.startsWith("C")) return AMBER;
  return RED;
}

function pad(s: string, len: number): string {
  // Strip ANSI for length calc
  const stripped = s.replace(/\x1b\[[0-9;]*m/g, "");
  const diff = len - stripped.length;
  return diff > 0 ? s + " ".repeat(diff) : s;
}

function dots(label: string, totalWidth: number): string {
  const stripped = label.replace(/\x1b\[[0-9;]*m/g, "");
  const dotsNeeded = Math.max(2, totalWidth - stripped.length);
  return `${DIM}${"·".repeat(dotsNeeded)}${RESET}`;
}

/* ── Main renderer ──────────────────────────────────────────── */

function gradeDetails(result: UnifiedRunResult) {
  return result.methodologyVersion ? ` · ${result.excludedCount ?? 0} excluded · ${result.methodologyVersion}` : "";
}

/** `cards`: what the panel beside a chat says about the same tools. The report then says it in the same words, and the JSON report keeps the rest. */
export function renderUnifiedResult(result: UnifiedRunResult, opts?: { ci?: boolean; firstRun?: boolean; claimLine?: string; cards?: readonly SurfaceCard[] }): string {
  const lines: string[] = [];
  const ungraded = result.incomplete || result.nothingToAssess;
  const W = 56; // content width

  // Header
  lines.push("");
  lines.push(`  ${DIM}╭${"─".repeat(W)}╮${RESET}`);
  lines.push(`  ${DIM}│${RESET}  ${BOLD}${WHITE}AMC Full Assessment${RESET} ${DIM}—${RESET} ${WHITE}${result.agentId}${RESET}${" ".repeat(Math.max(0, W - 26 - result.agentId.length))}${DIM}│${RESET}`);
  lines.push(`  ${DIM}╰${"─".repeat(W)}╯${RESET}`);
  if (opts?.claimLine) lines.push(`  ${opts.claimLine}`);
  lines.push("");

  // First run: a fresh agent legitimately scores low because there is little
  // observed evidence yet. Say so plainly instead of alarming a new user.
  if (opts?.firstRun) {
    lines.push(`  ${GREEN}${BOLD}First run — a low score here is completely normal.${RESET}`);
    lines.push(`  ${DIM}AMC hasn't watched your agent do real work yet, so there is little${RESET}`);
    lines.push(`  ${DIM}to score. Nothing is inflated: every grade below is only what AMC${RESET}`);
    lines.push(`  ${DIM}can show right now. Connect your agent and let it run — the score${RESET}`);
    lines.push(`  ${DIM}climbs as real evidence builds up.${RESET}`);
    lines.push("");
  }

  // Module rows
  for (const mod of result.modules) {
    const nameLabel = `  ${mod.icon} ${BOLD}${WHITE}${mod.name}${RESET}`;
    const card = opts?.cards?.find(({ surface }) => surface === mod.name.toLowerCase());
    const gradeLabel = mod.skipped
      ? `${DIM}—   (${card ? "not graded yet" : mod.skipReason})${RESET}`
      : ungraded
        ? `${DIM}—   (not graded yet)${RESET}`
        : `${gradeColor(mod.grade)}${BOLD}${mod.grade}${RESET}`;

    const dotsFill = dots(`  ${mod.icon} ${mod.name} `, 32);
    lines.push(`  ${mod.icon} ${WHITE}${mod.name}${RESET} ${dotsFill} ${gradeLabel}`);
    if (card) { lines.push(fold(card.says, "    "), ""); continue; }
    lines.push(`    ${DIM}${mod.summary}${RESET}`);

    // Show issues (max 2 per module)
    for (const issue of mod.issues.slice(0, 2)) {
      const icon = !ungraded && (mod.grade === "F" || mod.grade.startsWith("D")) ? "🔴" : "🟡";
      lines.push(`    ${icon} ${issue}`);
    }
    if (mod.issues.length > 2) {
      lines.push(`    ${DIM}+${mod.issues.length - 2} more${RESET}`);
    }
    lines.push("");
  }

  // Overall grade
  lines.push(`  ${"─".repeat(W)}`);
  if (result.incomplete || result.overallGrade === null) {
    lines.push(`  ${BOLD}${result.incompleteReason ?? "Grade incomplete."}${RESET}${gradeDetails(result)}`);
  } else if (result.nothingToAssess) {
    // The same rule as bare amc's empty score: with nothing to assess there is no grade to show.
    lines.push(`  ${BOLD}${WHITE}Overall Grade:${RESET}  none yet${gradeDetails(result)}`);
    lines.push(`  ${DIM}AMC has not seen your agent do anything yet, so there is nothing to grade.${RESET}`);
    lines.push(`  ${DIM}Let it watch your agent work (type amc menu and choose), then run this again.${RESET}`);
  } else {
    const overallColor = gradeColor(result.overallGrade);
    lines.push(`  ${BOLD}${WHITE}Overall Grade:${RESET}  ${overallColor}${BOLD}${result.overallGrade}${RESET}  ${DIM}(${result.overallScore}/100)${gradeDetails(result)}${RESET}`);
  }
  if (!opts?.cards) lines.push(`  ${BOLD}${WHITE}Surface coverage:${RESET} ${result.surfaceCoverage.evaluated}/${result.surfaceCoverage.total} evaluated${result.surfaceCoverage.pending.length > 0 ? `; ${result.surfaceCoverage.pending.length} pending` : ""}${result.surfaceCoverage.failed.length > 0 ? `; ${RED}${result.surfaceCoverage.failed.length} failed${RESET}` : ""}`);
  lines.push(`  ${"─".repeat(W)}`);
  lines.push("");

  // Top fixes. Before the first grade the next steps are the ones of the panel, for each tool that waits for the person.
  const fixes = !ungraded || !opts?.cards ? result.topFixes : opts.cards.flatMap(({ surface, state, steps }) => {
    const mod = result.modules.find(({ name }) => name.toLowerCase() === surface), step = steps.find(({ command }) => command !== undefined);
    return mod === undefined || state === "good" || step === undefined ? [] : [{ action: `${mod.name}: ${step.label}`, impact: "", command: `amc ${step.command}` }];
  }).slice(0, 3);
  if (fixes.length > 0) {
    lines.push(ungraded
      ? `  ${BOLD}${WHITE}Things to set up${RESET}${DIM}:${RESET}`
      : `  ${BOLD}${WHITE}Top fixes${RESET} ${DIM}(biggest grade impact):${RESET}`);
    for (let i = 0; i < fixes.length; i++) {
      const fix = fixes[i]!;
      lines.push(`  ${WHITE}${i + 1}.${RESET} ${fix.action}`);
      // The impact names a grade ("Score → F (+22.5 overall)"), which says nothing while there is nothing to grade.
      if (!ungraded) lines.push(`     ${DIM}${fix.impact}${RESET}`);
      if (fix.command) {
        lines.push(`     ${GREEN}${fix.command}${RESET}`);
      }
    }
    lines.push("");
  }

  // Footer — collapse the internal evidence file paths into one human line.
  // The full paths stay in the JSON result for machines and power users.
  const evidenceRecords = [
    result.lifecycleArtifactPath,
    result.episodeRecordPath,
    result.findingProofsPath,
    result.lifecycleReceiptsPath,
    result.observabilityPath,
  ].filter(Boolean).length;
  if (evidenceRecords > 0) {
    lines.push(`  ${DIM}Evidence:${RESET}   ${WHITE}${evidenceRecords} signed record${evidenceRecords > 1 ? "s" : ""} saved under .amc/${RESET} ${DIM}(full paths in the JSON report)${RESET}`);
  }

  if (opts?.firstRun) {
    lines.push("");
    lines.push(`  ${BOLD}${WHITE}What to do next${RESET}`);
    // Existing non-terminal startup transcripts are consumed by scripts.
    const interactive = process.stdin.isTTY && process.stdout.isTTY && !process.argv.includes("--json");
    lines.push(interactive
      ? `  ${GREEN}1.${RESET} Open the link AMC printed. For a first account, type amc account.`
      : `  ${GREEN}1.${RESET} Open the address above and sign in (first time: amc user init --username <you>).`);
    lines.push(interactive
      ? `  ${GREEN}2.${RESET} See what AMC has recorded: ${WHITE}amc connect --status${RESET}`
      : `  ${GREEN}2.${RESET} Let AMC watch your agent work: ${WHITE}amc connect --status${RESET}`);
    lines.push(`  ${GREEN}3.${RESET} Re-run the score anytime: ${WHITE}amc run${RESET}`);
  } else {
    lines.push(`  ${DIM}CI gate:${RESET}    ${WHITE}amc run --score-only --fail-below regression${RESET}`);
    lines.push(`  ${DIM}Badge:${RESET}      ${WHITE}amc badge${RESET}`);
    lines.push(`  ${DIM}Improve:${RESET}    ${WHITE}amc mechanic plan create${RESET}`);
  }
  lines.push("");

  // Escapes only where chalk would colour: a terminal, without NO_COLOR or --no-color (the CLI sets chalk.level 0 for those).
  return chalk.level > 0 ? lines.join("\n") : stripVTControlCharacters(lines.join("\n"));
}

/* ── CI-friendly output (GitHub Actions annotations) ────────── */

export function renderCIAnnotations(result: UnifiedRunResult): string {
  const lines: string[] = [];

  for (const mod of result.modules) {
    if (mod.skipped || result.incomplete || result.nothingToAssess) continue;
    for (const issue of mod.issues) {
      if (mod.grade === "F" || mod.grade.startsWith("D")) {
        lines.push(`::error title=AMC ${mod.name}::${issue}`);
      } else if (mod.grade.startsWith("C")) {
        lines.push(`::warning title=AMC ${mod.name}::${issue}`);
      }
    }
  }

  if (result.surfaceCoverage.failed.length > 0) {
    lines.push(`::error title=AMC Failed Surfaces::${result.surfaceCoverage.failed.join(", ")}`);
  }
  lines.push(`::notice title=AMC Surface Coverage::${result.surfaceCoverage.evaluated}/${result.surfaceCoverage.total} evaluated; ${result.surfaceCoverage.pending.length} pending`);
  const grade = result.incomplete ? result.incompleteReason ?? "Grade incomplete."
    : result.nothingToAssess ? "none yet (AMC has not seen this agent do anything, so there is nothing to grade)"
    : `${result.overallGrade} (${result.overallScore}/100)`;
  lines.push(`::notice title=AMC Overall Grade::${grade}${gradeDetails(result)}`);
  const ceiling = result.referenceCeiling;
  if (ceiling) lines.push(referenceCeilingLine(ceiling, true));
  return lines.join("\n");
}

/** Keep JSON output parseable, including when a CI gate is not met. */
export function checkUnifiedGrade(result: UnifiedRunResult, threshold: string, json: boolean) {
  const minimum = Object.hasOwn(GRADE_MINIMUM, threshold) ? GRADE_MINIMUM[threshold as LetterGrade] : undefined;
  const met = !result.incomplete && minimum !== undefined && result.overallScore !== null &&
    (result.nothingToAssess ? minimum === 0 : result.overallScore >= minimum);
  const message = minimum === undefined ? "Unknown minimum grade."
    : result.incomplete || result.overallScore === null ? `Grade incomplete. The minimum ${threshold} is not met.`
    : result.nothingToAssess ? (met ? `Nothing to grade yet. --fail-below ${threshold} sets no minimum`
        : `There is nothing to grade yet, so --fail-below ${threshold} is not met`)
    : `Grade ${result.overallGrade} ${met ? "meets" : "is below"} --fail-below ${threshold}`;
  if (!json) console.log(`\n  ${met ? "✓" : "✗"} ${message}\n`);
  if (!met) process.exitCode = 1;
}
